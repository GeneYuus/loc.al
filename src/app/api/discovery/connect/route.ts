import { promises as fs } from "node:fs";
import { and, eq, inArray, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { blocks, channels, connections } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { mirrorAndUpsertArenaBlock } from "@/lib/arena-bridge-core";
import { canConnectToChannel, requireWriteActor } from "@/lib/auth";
import { getCollaboratorAccessMapForChannels } from "@/lib/channel-collaborators";
import {
  getDiscoveryItemById,
  isEphemeralDiscoveryThumbPath,
  resolveEphemeralCachePath,
} from "@/lib/cache-budget";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { promoteDemoDiscoveryItem } from "@/lib/demo-store";
import { scheduleDebouncedUserPush } from "@/lib/queue";
import { ssrfSafeFetch } from "@/lib/scraper";
import { storeMediaBuffer } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PROMOTE_MEDIA_BYTES = 16 * 1024 * 1024;

/**
 * Promotes an ephemeral `discovery_items` card permanently into one or more local
 * vault channels, mirroring its media into permanent `/data/media/sha256/` storage
 * so it is immune from discovery cache GC forever.
 */
export async function POST(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const body = (await request.json().catch(() => null)) as {
        discoveryItemId?: string;
        blockId?: string;
        channelIds?: string[];
      } | null;

      const discoveryItemId =
        typeof body?.discoveryItemId === "string"
          ? body.discoveryItemId.trim()
          : "";
      const blockId =
        typeof body?.blockId === "string" ? body.blockId.trim() : "";
      const uniqueChannelIds = Array.from(
        new Set(
          Array.isArray(body?.channelIds)
            ? body.channelIds.filter(
                (id): id is string =>
                  typeof id === "string" && id.trim().length > 0
              )
            : []
        )
      );

      if ((!discoveryItemId && !blockId) || uniqueChannelIds.length === 0) {
        return NextResponse.json(
          {
            error:
              "discoveryItemId (or blockId) and at least one target channelId are required.",
          },
          { status: 400 }
        );
      }

      const promoted = await promoteDemoDiscoveryItem({
        discoveryItemId: discoveryItemId || undefined,
        blockId: blockId || undefined,
        channelIds: uniqueChannelIds,
      });

      return NextResponse.json({
        blockId: promoted.blockId,
        connectedChannelIds: promoted.connectedChannelIds,
        mirroredFromArena: false,
      });
    }

    await ensureDbAndOwner();
    const auth = await requireWriteActor(request);
    if (!auth.ok) return auth.response;
    const actor = auth.actor;

    const body = (await request.json().catch(() => null)) as {
      discoveryItemId?: string;
      channelIds?: string[];
    } | null;

    const discoveryItemId =
      typeof body?.discoveryItemId === "string"
        ? body.discoveryItemId.trim()
        : "";
    const rawChannelIds = Array.isArray(body?.channelIds)
      ? body.channelIds.filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0
        )
      : [];
    const uniqueChannelIds = Array.from(new Set(rawChannelIds));

    if (!discoveryItemId || uniqueChannelIds.length === 0) {
      return NextResponse.json(
        { error: "discoveryItemId and at least one target channelId are required." },
        { status: 400 }
      );
    }

    const item = await getDiscoveryItemById(discoveryItemId);
    if (!item) {
      return NextResponse.json(
        { error: "Discovery item no longer exists in the ephemeral cache." },
        { status: 404 }
      );
    }

    // Verify permissions on all requested target channels
    const targetChannels = await db
      .select()
      .from(channels)
      .where(inArray(channels.id, uniqueChannelIds));

    const collabMap = await getCollaboratorAccessMapForChannels(
      targetChannels.map((ch) => ch.id),
      actor.id
    );
    const permittedChannels = targetChannels.filter((ch) => {
      const collab = collabMap.get(ch.id);
      return canConnectToChannel(
        {
          ...ch,
          isCollaborator: Boolean(collab?.isCollaborator),
          canAddBlocks: Boolean(collab?.canAddBlocks),
        },
        actor
      );
    });
    if (permittedChannels.length === 0) {
      return NextResponse.json(
        { error: "No permitted target channels found." },
        { status: 403 }
      );
    }
    const permittedIds = permittedChannels.map((ch) => ch.id);

    const bidirectionalOwnerIds = new Set<string>();
    const bidirectionalChannelIds = new Set<string>();
    for (const ch of permittedChannels) {
      if (ch.bridgeSyncMode === "bidirectional") {
        bidirectionalChannelIds.add(ch.id);
        bidirectionalOwnerIds.add(ch.ownerId);
      }
    }

    // Path A: Are.na item -> full mirror via mirrorAndUpsertArenaBlock (with offline fallback)
    if (typeof item.arenaBlockId === "number") {
      try {
        const mirrored = await mirrorAndUpsertArenaBlock(item.arenaBlockId, {
          localChannelIds: permittedIds,
          includeRemoteConnections: false,
          actorUserId: actor.id,
        });
        if (bidirectionalChannelIds.size > 0) {
          const bidirIds = Array.from(bidirectionalChannelIds);
          await db
            .update(connections)
            .set({ syncState: "pending_push" })
            .where(
              and(
                eq(connections.blockId, mirrored.localBlockId),
                inArray(connections.channelId, bidirIds),
                sql`${connections.arenaConnectionId} is null`
              )
            );
          for (const ownerId of bidirectionalOwnerIds) {
            void scheduleDebouncedUserPush(ownerId);
          }
        }
        return NextResponse.json({
          blockId: mirrored.localBlockId,
          connectedChannelIds: permittedIds,
          mirroredFromArena: true,
        });
      } catch {
        // Offline / rate-limited fallback: promote directly from cached ephemeral thumbnail & metadata
      }
    }

    // Path B: Promote ephemeral item (Miniflux RSS, offline Are.na fallback, or local folder)
    // into permanent `/data/media/sha256` + `blocks` + `connections`.
    let localFilePath: string | null = null;
    let thumbFilePath: string | null = null;
    let blurDataUrl: string | null = item.blurDataUrl ?? null;
    let mimeType: string | null = null;
    let fileSizeBytes: number | null = null;
    let width: number | null = null;
    let height: number | null = null;
    let verifiedSha256: string | null = null;

    // Try downloading original remote image first, else copy ephemeral cached WebP permanently
    let imageBuffer: Buffer | null = null;
    if (item.remoteThumbUrl && /^https?:\/\//i.test(item.remoteThumbUrl)) {
      try {
        const res = await ssrfSafeFetch(item.remoteThumbUrl, {
          accept: "image/*,*/*;q=0.8",
          maxBytes: MAX_PROMOTE_MEDIA_BYTES,
          timeoutMs: 10_000,
        });
        if (res.status >= 200 && res.status < 300 && res.body.length > 0) {
          imageBuffer = res.body;
        }
      } catch {
        imageBuffer = null;
      }
    }

    if (!imageBuffer && isEphemeralDiscoveryThumbPath(item.thumbPath)) {
      try {
        const absThumb = resolveEphemeralCachePath(item.thumbPath!);
        imageBuffer = await fs.readFile(absThumb);
      } catch {
        imageBuffer = null;
      }
    }

    if (imageBuffer) {
      try {
        const stored = await storeMediaBuffer(imageBuffer);
        localFilePath = stored.localFilePath;
        thumbFilePath = stored.thumbFilePath;
        blurDataUrl = stored.blurDataUrl ?? blurDataUrl;
        mimeType = stored.mimeType;
        fileSizeBytes = stored.fileSizeBytes;
        width = stored.width;
        height = stored.height;
        verifiedSha256 = stored.sha256;
      } catch {
        // Keep block metadata even if binary isn't a supported media format
      }
    }

    let blockId: string;

    // Reuse existing permanent block if this Are.na block was already vaulted
    if (typeof item.arenaBlockId === "number") {
      const [existingBlock] = await db
        .select({ id: blocks.id })
        .from(blocks)
        .where(eq(blocks.arenaBlockId, item.arenaBlockId))
        .limit(1);

      if (existingBlock) {
        blockId = existingBlock.id;
      } else {
        const [inserted] = await db
          .insert(blocks)
          .values({
            authorId: actor.id,
            type: item.type === "Channel" ? "Link" : item.type,
            origin: "arena_bridged",
            title: item.title,
            descriptionMd: item.descriptionMd,
            contentMd: item.contentMd,
            sourceUrl: item.sourceUrl,
            localFilePath,
            thumbFilePath,
            blurDataUrl,
            mimeType,
            fileSizeBytes,
            width,
            height,
            arenaBlockId: item.arenaBlockId,
            arenaSourceUrl: item.sourceUrl,
            localVerifiedSha256: verifiedSha256,
            syncState: "local_only",
          })
          .returning({ id: blocks.id });
        blockId = inserted.id;
      }
    } else {
      const [inserted] = await db
        .insert(blocks)
        .values({
          authorId: actor.id,
          type:
            item.type === "Channel"
              ? "Link"
              : localFilePath && item.type === "Image"
                ? "Image"
                : item.sourceUrl
                  ? "Link"
                  : item.type,
          origin: "local",
          title: item.title,
          descriptionMd: item.descriptionMd,
          contentMd: item.contentMd,
          sourceUrl: item.sourceUrl,
          localFilePath,
          thumbFilePath,
          blurDataUrl,
          mimeType,
          fileSizeBytes,
          width,
          height,
          localVerifiedSha256: verifiedSha256,
          syncState: "local_only",
        })
        .returning({ id: blocks.id });
      blockId = inserted.id;
    }

    const now = new Date();
    let anyBidirectionalCreated = false;
    for (const chId of permittedIds) {
      const isBidirectional = bidirectionalChannelIds.has(chId);
      const [existingConn] = await db
        .select({ id: connections.id })
        .from(connections)
        .where(
          and(eq(connections.channelId, chId), eq(connections.blockId, blockId))
        )
        .limit(1);

      if (!existingConn) {
        const [minPosRow] = await db
          .select({
            minPos: sql<number | null>`min(${connections.position})`,
          })
          .from(connections)
          .where(eq(connections.channelId, chId));
        const nextPos =
          minPosRow?.minPos !== null && minPosRow?.minPos !== undefined
            ? Number(minPosRow.minPos) - 1000
            : 0;

        await db.insert(connections).values({
          channelId: chId,
          blockId,
          connectedById: actor.id,
          position: nextPos,
          connectedAt: now,
          syncState: isBidirectional ? "pending_push" : "local_only",
        });
        if (isBidirectional) {
          anyBidirectionalCreated = true;
        }
      }

      await db
        .update(channels)
        .set({ updatedAt: now })
        .where(eq(channels.id, chId));
    }

    if (anyBidirectionalCreated) {
      await db
        .update(blocks)
        .set({ syncState: "pending_push", updatedAt: now })
        .where(
          and(eq(blocks.id, blockId), eq(blocks.syncState, "local_only"))
        );
      for (const ownerId of bidirectionalOwnerIds) {
        void scheduleDebouncedUserPush(ownerId);
      }
    }

    return NextResponse.json({
      blockId,
      connectedChannelIds: permittedIds,
      mirroredFromArena: false,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
