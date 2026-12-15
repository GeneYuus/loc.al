import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  arenaCredentials,
  blocks,
  channels,
  connections,
  userPreferences,
  users,
} from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  slugifyTitle,
} from "@/lib/api-helpers";
import {
  getOptionalSession,
  requireWriteActor,
  resolveApiKeyActor,
  visibleChannelSql,
} from "@/lib/auth";
import {
  applyCorsHeaders,
  authorizeLocalApiRequest,
  localApiOptionsResponse,
  unauthorizedLocalApiResponse,
} from "@/lib/local-api-auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { createDemoChannel, listDemoChannels } from "@/lib/demo-store";
import { scheduleDebouncedUserPush } from "@/lib/queue";
import type { BlockSummary, ChannelSummary } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS(request: NextRequest) {
  return localApiOptionsResponse(request);
}

const createChannelSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(160),
  descriptionMd: z.string().max(10_000).optional().nullable(),
  visibility: z.enum(["open", "closed", "private"]).default("closed"),
  bridgeSyncMode: z.enum(["none", "pull_mirror", "bidirectional"]).optional(),
  protectFromPrune: z.boolean().optional(),
});

export async function GET(request: NextRequest) {
  const auth = authorizeLocalApiRequest(request);
  if (!auth.authorized) {
    return unauthorizedLocalApiResponse(auth);
  }
  try {
    const { searchParams } = new URL(request.url);
    const q = searchParams.get("q")?.trim() ?? "";
    const visibility = searchParams.get("visibility");
    const includePreviews = searchParams.get("includePreviews") === "true";

    if (isDemoModeEnabled()) {
      const demo = await listDemoChannels({ includePreviews });
      const filtered = demo.channels.filter((ch) => {
        if (
          (visibility === "open" ||
            visibility === "closed" ||
            visibility === "private") &&
          ch.visibility !== visibility
        ) {
          return false;
        }
        if (q) {
          const needle = q.toLowerCase();
          return (
            ch.title.toLowerCase().includes(needle) ||
            ch.slug.toLowerCase().includes(needle) ||
            (ch.descriptionMd?.toLowerCase().includes(needle) ?? false)
          );
        }
        return true;
      });
      return applyCorsHeaders(
        NextResponse.json({ channels: filtered, owner: demo.owner }),
        auth.corsHeaders
      );
    }

    const owner = await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const hasValidApiKey = Boolean(request.headers.get("x-local-api-key"));
    const viewerId = session
      ? session.user.id
      : hasValidApiKey
        ? (await resolveApiKeyActor()).id
        : null;

    const conditions = [visibleChannelSql(viewerId)];
    if (q) {
      const pattern = `%${q}%`;
      const searchClause = or(
        ilike(channels.title, pattern),
        ilike(channels.slug, pattern),
        ilike(channels.descriptionMd, pattern)
      );
      if (searchClause) {
        conditions.push(searchClause);
      }
    }
    if (
      visibility === "open" ||
      visibility === "closed" ||
      visibility === "private"
    ) {
      conditions.push(eq(channels.visibility, visibility));
    }

    const rows = await db
      .select({
        id: channels.id,
        ownerId: channels.ownerId,
        ownerUsername: users.username,
        ownerFullName: users.fullName,
        slug: channels.slug,
        title: channels.title,
        descriptionMd: channels.descriptionMd,
        visibility: channels.visibility,
        arenaChannelId: channels.arenaChannelId,
        arenaSlug: channels.arenaSlug,
        bridgeSyncMode: channels.bridgeSyncMode,
        protectFromPrune: channels.protectFromPrune,
        lastSyncedAt: channels.lastSyncedAt,
        localAddedAt: channels.localAddedAt,
        createdAt: channels.createdAt,
        updatedAt: channels.updatedAt,
        blockCount: sql<number>`coalesce((select count(*)::int from connections c where c.channel_id = ${channels.id}), 0)`,
      })
      .from(channels)
      .innerJoin(users, eq(channels.ownerId, users.id))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(channels.updatedAt), desc(channels.createdAt));

    const previewsByChannel = new Map<string, BlockSummary[]>();

    if (includePreviews && rows.length > 0) {
      const channelIds = rows.map((r) => r.id);
      const previewRows = await db
        .select({
          channelId: connections.channelId,
          block: blocks,
          authorUsername: users.username,
          authorFullName: users.fullName,
        })
        .from(connections)
        .innerJoin(blocks, eq(connections.blockId, blocks.id))
        .innerJoin(users, eq(blocks.authorId, users.id))
        .where(inArray(connections.channelId, channelIds))
        .orderBy(
          desc(connections.isPinned),
          connections.position,
          desc(connections.connectedAt)
        );

      for (const pr of previewRows) {
        const list = previewsByChannel.get(pr.channelId) ?? [];
        if (list.length >= 4) continue;
        list.push({
          id: pr.block.id,
          authorId: pr.block.authorId,
          authorUsername: pr.authorUsername,
          authorFullName: pr.authorFullName,
          type: pr.block.type,
          origin: pr.block.origin,
          title: pr.block.title,
          descriptionMd: pr.block.descriptionMd,
          contentMd: pr.block.contentMd,
          sourceUrl: pr.block.sourceUrl,
          embedHtml: pr.block.embedHtml,
          altText: pr.block.altText,
          localFilePath: pr.block.localFilePath,
          thumbFilePath: pr.block.thumbFilePath,
          mimeType: pr.block.mimeType,
          fileSizeBytes: pr.block.fileSizeBytes,
          width: pr.block.width,
          height: pr.block.height,
          linkedChannelId: pr.block.linkedChannelId,
          linkedChannel: null,
          arenaBlockId: pr.block.arenaBlockId,
          arenaSourceUrl: pr.block.arenaSourceUrl,
          localAddedAt: pr.block.localAddedAt.toISOString(),
          createdAt: pr.block.createdAt.toISOString(),
          updatedAt: pr.block.updatedAt.toISOString(),
        });
        previewsByChannel.set(pr.channelId, list);
      }
    }

    const result: ChannelSummary[] = rows.map((row) => ({
      id: row.id,
      ownerId: row.ownerId,
      ownerUsername: row.ownerUsername,
      ownerFullName: row.ownerFullName,
      slug: row.slug,
      title: row.title,
      descriptionMd: row.descriptionMd,
      visibility: row.visibility,
      arenaChannelId: row.arenaChannelId,
      arenaSlug: row.arenaSlug,
      bridgeSyncMode: row.bridgeSyncMode,
      protectFromPrune: row.protectFromPrune,
      lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
      localAddedAt: row.localAddedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      blockCount: Number(row.blockCount ?? 0),
      isOwnChannel: viewerId ? row.ownerId === viewerId : false,
      previewBlocks: includePreviews
        ? (previewsByChannel.get(row.id) ?? [])
        : undefined,
    }));

    return applyCorsHeaders(
      NextResponse.json({
        channels: result,
        owner: {
          id: owner.id,
          username: owner.username,
          fullName: owner.fullName,
          avatarPath: owner.avatarPath,
          isLocalOwner: owner.isLocalOwner,
        },
      }),
      auth.corsHeaders
    );
  } catch (error) {
    return applyCorsHeaders(apiErrorResponse(error), auth.corsHeaders);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const json = await request.json();
      const parsed = createChannelSchema.safeParse(json);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid channel payload." },
          { status: 400 }
        );
      }
      const created = await createDemoChannel({
        title: parsed.data.title,
        descriptionMd: parsed.data.descriptionMd,
        visibility: parsed.data.visibility,
      });
      return NextResponse.json({ channel: created }, { status: 201 });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }
    const { actor, corsHeaders } = writeAuth;

    const json = await request.json();
    const parsed = createChannelSchema.safeParse(json);

    if (!parsed.success) {
      return applyCorsHeaders(
        NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid channel payload." },
          { status: 400 }
        ),
        corsHeaders
      );
    }

    const baseSlug = slugifyTitle(parsed.data.title);
    let slug = baseSlug;

    for (let attempt = 0; attempt < 20; attempt++) {
      const existing = await db
        .select({ id: channels.id })
        .from(channels)
        .where(eq(channels.slug, slug))
        .limit(1);
      if (existing.length === 0) break;
      slug = `${baseSlug}-${attempt + 2}`;
    }

    let resolvedBridgeSyncMode = parsed.data.bridgeSyncMode;
    if (!resolvedBridgeSyncMode) {
      const [[prefs], [cred]] = await Promise.all([
        db
          .select({ autoSyncNewChannels: userPreferences.autoSyncNewChannels })
          .from(userPreferences)
          .where(eq(userPreferences.userId, actor.id))
          .limit(1),
        db
          .select({ scope: arenaCredentials.scope })
          .from(arenaCredentials)
          .where(eq(arenaCredentials.userId, actor.id))
          .limit(1),
      ]);
      if (prefs?.autoSyncNewChannels === true && cred?.scope === "write") {
        resolvedBridgeSyncMode = "bidirectional";
      }
    }

    const [created] = await db
      .insert(channels)
      .values({
        ownerId: actor.id,
        slug,
        title: parsed.data.title,
        descriptionMd: parsed.data.descriptionMd?.trim() || null,
        visibility: parsed.data.visibility,
        ...(resolvedBridgeSyncMode
          ? { bridgeSyncMode: resolvedBridgeSyncMode }
          : {}),
        ...(parsed.data.protectFromPrune !== undefined
          ? { protectFromPrune: parsed.data.protectFromPrune }
          : {}),
      })
      .returning();

    if (created.bridgeSyncMode === "bidirectional") {
      void scheduleDebouncedUserPush(actor.id);
    }

    const summary: ChannelSummary = {
      id: created.id,
      ownerId: created.ownerId,
      ownerUsername: actor.username,
      ownerFullName: actor.fullName,
      slug: created.slug,
      title: created.title,
      descriptionMd: created.descriptionMd,
      visibility: created.visibility,
      arenaChannelId: created.arenaChannelId,
      arenaSlug: created.arenaSlug,
      bridgeSyncMode: created.bridgeSyncMode,
      protectFromPrune: created.protectFromPrune,
      lastSyncedAt: created.lastSyncedAt
        ? created.lastSyncedAt.toISOString()
        : null,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
      blockCount: 0,
      isOwnChannel: true,
      previewBlocks: [],
    };

    return applyCorsHeaders(
      NextResponse.json({ channel: summary }, { status: 201 }),
      corsHeaders
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}
