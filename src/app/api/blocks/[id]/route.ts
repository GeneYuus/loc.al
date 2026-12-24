import { NextRequest, NextResponse } from "next/server";
import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  blocks,
  channels,
  comments,
  connections,
  discoveryItems,
  users,
} from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isSafeHttpUrl,
  isValidUuid,
  parseJsonBody,
} from "@/lib/api-helpers";
import {
  hydrateAndPersistRemoteBlockConnections,
  inspectArenaTarget,
} from "@/lib/arena-bridge";
import {
  extractFallbackMediaUrlsFromSnapshot,
  extractRemoteChannelsFromSnapshot,
} from "@/lib/arena-bridge-parser";
import {
  canMutateOwnedResource,
  canViewChannel,
  computeBlockOwnershipAndCapabilities,
  getOptionalSession,
  requireWriteActor,
} from "@/lib/auth";
import { getCollaboratorAccessMapForChannels } from "@/lib/channel-collaborators";
import {
  computeCanonicalBlockConnectionCount,
  dedupeRemoteChannelsWithLocal,
} from "@/lib/count-utils";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  deleteDemoBlock,
  ensureDemoStoreLoaded,
  getDemoBlockDetail,
  updateDemoBlock,
} from "@/lib/demo-store";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import { reclaimMediaPathsWithDbRecheck } from "@/lib/media-reclaim";
import { parseArenaBlockPermalinkId } from "@/lib/pagination";
import { scheduleDebouncedUserPush } from "@/lib/queue";
import {
  isBlockInBidirectionalChannel,
  writeThroughUpdateBlockToArena,
} from "@/lib/sync-engine";
import type {
  BlockConnectionBacklink,
  BlockDetail,
  CommentWithAuthor,
  LinkedChannelSummary,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const updateBlockSchema = z.object({
  title: z.string().trim().max(240).nullable().optional(),
  descriptionMd: z.string().max(10_000).nullable().optional(),
  contentMd: z.string().max(100_000).nullable().optional(),
  altText: z.string().trim().max(1000).nullable().optional(),
  sourceUrl: z.string().trim().max(2048).nullable().optional(),
  protectFromPrune: z.boolean().optional(),
});

async function loadBlockDetail(
  blockId: string,
  viewerId: string | null
): Promise<BlockDetail | null> {
  const [row] = await db
    .select({
      block: blocks,
      authorUsername: users.username,
      authorFullName: users.fullName,
    })
    .from(blocks)
    .innerJoin(users, eq(blocks.authorId, users.id))
    .where(eq(blocks.id, blockId))
    .limit(1);

  if (!row) return null;

  const [linkedRowList, allBacklinkRows, commentRows] = await Promise.all([
    row.block.linkedChannelId
      ? db
          .select({
            id: channels.id,
            ownerId: channels.ownerId,
            slug: channels.slug,
            title: channels.title,
            visibility: channels.visibility,
            ownerUsername: users.username,
          })
          .from(channels)
          .innerJoin(users, eq(channels.ownerId, users.id))
          .where(eq(channels.id, row.block.linkedChannelId))
          .limit(1)
      : Promise.resolve([]),
    db
      .select({
        connectionId: connections.id,
        channelId: channels.id,
        channelOwnerId: channels.ownerId,
        slug: channels.slug,
        title: channels.title,
        visibility: channels.visibility,
        ownerUsername: users.username,
        position: connections.position,
        isPinned: connections.isPinned,
        connectedAt: connections.connectedAt,
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .innerJoin(users, eq(channels.ownerId, users.id))
      .where(eq(connections.blockId, blockId))
      .orderBy(desc(connections.connectedAt)),
    db
      .select({
        id: comments.id,
        blockId: comments.blockId,
        authorId: comments.authorId,
        authorUsername: users.username,
        authorFullName: users.fullName,
        bodyMd: comments.bodyMd,
        createdAt: comments.createdAt,
      })
      .from(comments)
      .innerJoin(users, eq(comments.authorId, users.id))
      .where(eq(comments.blockId, blockId))
      .orderBy(asc(comments.createdAt)),
  ]);

  const lr = linkedRowList[0] ?? null;
  const checkCollabIds = [
    ...allBacklinkRows.map((b) => b.channelId),
    ...(lr ? [lr.id] : []),
  ];
  const collabMap = await getCollaboratorAccessMapForChannels(
    checkCollabIds,
    viewerId
  );

  const visibleBacklinkRows = allBacklinkRows.filter((b) =>
    canViewChannel(
      {
        visibility: b.visibility,
        ownerId: b.channelOwnerId,
        isCollaborator: Boolean(collabMap.get(b.channelId)?.isCollaborator),
      },
      viewerId
    )
  );

  // If the block is connected exclusively to other users' private channels, hide it completely
  if (
    allBacklinkRows.length > 0 &&
    visibleBacklinkRows.length === 0 &&
    row.block.authorId !== viewerId
  ) {
    return null;
  }

  const visibleLinked =
    lr &&
    canViewChannel(
      {
        ...lr,
        isCollaborator: Boolean(collabMap.get(lr.id)?.isCollaborator),
      },
      viewerId
    )
      ? lr
      : null;
  const countChannelIds = Array.from(
    new Set([
      ...(visibleLinked ? [visibleLinked.id] : []),
      ...visibleBacklinkRows.map((b) => b.channelId),
    ])
  );
  const channelCountMap = new Map<string, number>();
  if (countChannelIds.length > 0) {
    const countRows = await db
      .select({
        channelId: connections.channelId,
        count: sql<number>`count(*)::int`,
      })
      .from(connections)
      .where(inArray(connections.channelId, countChannelIds))
      .groupBy(connections.channelId);
    for (const cr of countRows) {
      channelCountMap.set(cr.channelId, Number(cr.count ?? 0));
    }
  }

  const linkedChannel: LinkedChannelSummary | null = visibleLinked
    ? {
        id: visibleLinked.id,
        slug: visibleLinked.slug,
        title: visibleLinked.title,
        visibility: visibleLinked.visibility,
        ownerUsername: visibleLinked.ownerUsername,
        blockCount: channelCountMap.get(visibleLinked.id) ?? 0,
      }
    : null;

  const backlinks: BlockConnectionBacklink[] = visibleBacklinkRows.map((b) => ({
    connectionId: b.connectionId,
    channelId: b.channelId,
    slug: b.slug,
    title: b.title,
    visibility: b.visibility,
    ownerUsername: b.ownerUsername,
    position: b.position,
    isPinned: b.isPinned,
    connectedAt: b.connectedAt.toISOString(),
    blockCount: channelCountMap.get(b.channelId) ?? 0,
  }));

  const hydratedComments: CommentWithAuthor[] = commentRows.map((c) => ({
    id: c.id,
    blockId: c.blockId,
    authorId: c.authorId,
    authorUsername: c.authorUsername,
    authorFullName: c.authorFullName,
    bodyMd: c.bodyMd,
    createdAt: c.createdAt.toISOString(),
  }));

  const caps = computeBlockOwnershipAndCapabilities({
    authorId: row.block.authorId,
    origin: row.block.origin,
    arenaBlockId: row.block.arenaBlockId,
    blockType: row.block.type,
    viewerId,
  });

  const snapshotObj =
    row.block.arenaSnapshotJson &&
    typeof row.block.arenaSnapshotJson === "object"
      ? (row.block.arenaSnapshotJson as Record<string, unknown>)
      : null;
  let remoteChannels = extractRemoteChannelsFromSnapshot(snapshotObj);
  if (
    remoteChannels.length === 0 &&
    typeof row.block.arenaBlockId === "number"
  ) {
    const lastHydratedRaw =
      typeof snapshotObj?.remoteConnectionsHydratedAt === "string"
        ? Date.parse(snapshotObj.remoteConnectionsHydratedAt)
        : Number.NaN;
    const isFreshEmpty =
      Number.isFinite(lastHydratedRaw) &&
      Date.now() - lastHydratedRaw < 15 * 60 * 1000;
    if (!isFreshEmpty) {
      remoteChannels = await hydrateAndPersistRemoteBlockConnections({
        arenaBlockId: row.block.arenaBlockId,
        localBlockId: row.block.id,
        existingSnapshot: snapshotObj,
        actorUserId: viewerId,
      });
    }
  }

  return {
    id: row.block.id,
    authorId: row.block.authorId,
    authorUsername: row.authorUsername,
    authorFullName: row.authorFullName,
    type: row.block.type,
    origin: row.block.origin,
    title: row.block.title,
    descriptionMd: row.block.descriptionMd,
    contentMd: row.block.contentMd,
    sourceUrl: row.block.sourceUrl,
    embedHtml: row.block.embedHtml,
    altText: row.block.altText,
    localFilePath: row.block.localFilePath,
    thumbFilePath: row.block.thumbFilePath,
    blurDataUrl: row.block.blurDataUrl,
    fallbackMediaUrls: extractFallbackMediaUrlsFromSnapshot(
      row.block.arenaSnapshotJson
    ),
    mimeType: row.block.mimeType,
    fileSizeBytes: row.block.fileSizeBytes,
    width: row.block.width,
    height: row.block.height,
    linkedChannelId: row.block.linkedChannelId,
    linkedChannel,
    arenaBlockId: row.block.arenaBlockId,
    arenaSourceUrl: row.block.arenaSourceUrl,
    remoteChannels,
    syncState: row.block.syncState,
    localVerifiedSha256: row.block.localVerifiedSha256,
    onlinePrunedAt: row.block.onlinePrunedAt
      ? row.block.onlinePrunedAt.toISOString()
      : null,
    protectFromPrune: row.block.protectFromPrune,
    localAddedAt: row.block.localAddedAt.toISOString(),
    createdAt: row.block.createdAt.toISOString(),
    updatedAt: row.block.updatedAt.toISOString(),
    connectionCount: computeCanonicalBlockConnectionCount({
      localVisibleCount: backlinks.length,
      localChannels: backlinks,
      remoteChannels,
    }),
    commentCount: hydratedComments.length,
    ownership: caps.ownership,
    canEdit: caps.canEdit,
    canDelete: caps.canDelete,
    canShield: caps.canShield,
    canPushToArena: caps.canPushToArena,
    connections: backlinks,
    comments: hydratedComments,
  };
}

async function loadArenaPermalinkFallback(
  arenaBlockId: number,
  actorUserId: string | null
): Promise<BlockDetail | null> {
  try {
    const inspected = await inspectArenaTarget(String(arenaBlockId), {
      page: 1,
      per: 1,
      actorUserId,
    });
    const remote = inspected.blocks.find((b) => b.arenaBlockId === arenaBlockId) ?? inspected.blocks[0];
    if (!remote) return null;
    const authorHandle = (remote.authorSlug || remote.authorName || "arena")
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "arena";
    return {
      id: `arena-${remote.arenaBlockId}`,
      authorId: `arena-remote-${authorHandle}`,
      authorUsername: authorHandle,
      authorFullName: remote.authorName || authorHandle,
      type: remote.type,
      origin: "arena_bridged",
      title: remote.title,
      descriptionMd: remote.descriptionMd,
      contentMd: remote.contentMd,
      sourceUrl: remote.sourceUrl,
      embedHtml: remote.embedHtml,
      altText: null,
      localFilePath:
        remote.type === "Attachment" && remote.attachmentUrl
          ? remote.attachmentUrl
          : remote.previewImageUrl || remote.thumbnailUrl,
      thumbFilePath: remote.thumbnailUrl || remote.previewImageUrl,
      fallbackMediaUrls: Array.from(
        new Set(
          [remote.previewImageUrl, remote.thumbnailUrl].filter(
            (u): u is string => typeof u === "string" && /^https?:\/\//i.test(u)
          )
        )
      ),
      mimeType:
        remote.type === "Attachment"
          ? remote.attachmentContentType || remote.imageContentType || null
          : remote.imageContentType || remote.attachmentContentType || null,
      fileSizeBytes: remote.attachmentFileSize,
      width: null,
      height: null,
      linkedChannelId: null,
      linkedChannel: null,
      arenaBlockId: remote.arenaBlockId,
      arenaSourceUrl: remote.arenaUrl || `https://www.are.na/block/${remote.arenaBlockId}`,
      remoteChannels: dedupeRemoteChannelsWithLocal(
        [],
        inspected.remoteConnections ?? []
      ),
      syncState: "synced",
      localVerifiedSha256: null,
      onlinePrunedAt: null,
      protectFromPrune: false,
      createdAt: remote.updatedAt || new Date().toISOString(),
      updatedAt: remote.updatedAt || new Date().toISOString(),
      connectionCount: dedupeRemoteChannelsWithLocal(
        [],
        inspected.remoteConnections ?? []
      ).length,
      commentCount: 0,
      ownership: "external_arena",
      canEdit: false,
      canDelete: false,
      canShield: false,
      canPushToArena: false,
      connections: [],
      comments: [],
    };
  } catch {
    return null;
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const arenaPermalinkId = parseArenaBlockPermalinkId(id);

    if (!isValidUuid(id) && arenaPermalinkId === null) {
      return NextResponse.json({ error: "Invalid block ID." }, { status: 400 });
    }

    if (isDemoModeEnabled()) {
      const detail = await getDemoBlockDetail(id);
      if (detail) {
        return NextResponse.json({ block: detail });
      }
      if (arenaPermalinkId !== null) {
        const remoteDetail = await loadArenaPermalinkFallback(arenaPermalinkId, null);
        if (remoteDetail) {
          return NextResponse.json({ block: remoteDetail });
        }
      }
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;

    if (arenaPermalinkId !== null) {
      const [localMatch] = await db
        .select({ id: blocks.id })
        .from(blocks)
        .where(eq(blocks.arenaBlockId, arenaPermalinkId))
        .limit(1);

      if (localMatch) {
        const detail = await loadBlockDetail(localMatch.id, viewerId);
        if (detail) {
          return NextResponse.json({ block: detail });
        }
      }

      const [cached] = await db
        .select()
        .from(discoveryItems)
        .where(eq(discoveryItems.arenaBlockId, arenaPermalinkId))
        .limit(1);

      if (cached) {
        const meta =
          cached.metadataJson && typeof cached.metadataJson === "object"
            ? (cached.metadataJson as Record<string, unknown>)
            : null;
        const cachedAssetPath =
          typeof meta?.cachedAssetPath === "string" ? meta.cachedAssetPath : null;
        const attachmentUrl =
          typeof meta?.attachmentUrl === "string" ? meta.attachmentUrl : null;
        const originalImageUrl =
          typeof meta?.originalImageUrl === "string"
            ? meta.originalImageUrl
            : cached.remoteThumbUrl;
        const embedHtml =
          typeof meta?.embedHtml === "string" ? meta.embedHtml : null;
        const mimeType =
          (typeof meta?.cachedAssetMimeType === "string" && meta.cachedAssetMimeType) ||
          (typeof meta?.attachmentContentType === "string" && meta.attachmentContentType) ||
          (typeof meta?.imageContentType === "string" && meta.imageContentType) ||
          null;
        const metaFallbacks = Array.isArray(meta?.fallbackMediaUrls)
          ? meta.fallbackMediaUrls.filter(
              (u): u is string => typeof u === "string" && /^https?:\/\//i.test(u)
            )
          : [];
        const fallbackMediaUrls = Array.from(
          new Set(
            [...metaFallbacks, originalImageUrl, cached.remoteThumbUrl].filter(
              (u): u is string => typeof u === "string" && /^https?:\/\//i.test(u)
            )
          )
        );
        const authorHandle = (cached.authorSlug || cached.authorName || "arena")
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "-")
          .replace(/^-+|-+$/g, "") || "arena";
        let cachedRemoteChannels = extractRemoteChannelsFromSnapshot(meta);
        if (cachedRemoteChannels.length === 0) {
          cachedRemoteChannels = await hydrateAndPersistRemoteBlockConnections({
            arenaBlockId: arenaPermalinkId,
            actorUserId: viewerId,
          });
        }
        const cachedDetail: BlockDetail = {
          id: `arena-${arenaPermalinkId}`,
          authorId: `arena-remote-${authorHandle}`,
          authorUsername: authorHandle,
          authorFullName: cached.authorName || authorHandle,
          type: cached.type,
          origin: "arena_bridged",
          title: cached.title,
          descriptionMd: cached.descriptionMd,
          contentMd: cached.contentMd,
          sourceUrl: cached.sourceUrl,
          embedHtml,
          altText: null,
          localFilePath:
            cachedAssetPath ||
            (cached.type === "Attachment" ? attachmentUrl : null) ||
            cached.thumbPath ||
            originalImageUrl ||
            cached.remoteThumbUrl,
          thumbFilePath: cached.thumbPath || cached.remoteThumbUrl,
          fallbackMediaUrls,
          mimeType,
          fileSizeBytes:
            (typeof meta?.attachmentFileSize === "number"
              ? meta.attachmentFileSize
              : null) ||
            cached.thumbBytes ||
            null,
          width: null,
          height: null,
          linkedChannelId: null,
          linkedChannel: null,
          arenaBlockId: arenaPermalinkId,
          arenaSourceUrl: `https://www.are.na/block/${arenaPermalinkId}`,
          remoteChannels: cachedRemoteChannels,
          syncState: "synced",
          localVerifiedSha256: null,
          onlinePrunedAt: null,
          protectFromPrune: false,
          createdAt: cached.publishedAt.toISOString(),
          updatedAt: cached.publishedAt.toISOString(),
          connectionCount: Math.max(
            cached.connectionsCount,
            cachedRemoteChannels.length
          ),
          commentCount: 0,
          ownership: "external_arena",
          canEdit: false,
          canDelete: false,
          canShield: false,
          canPushToArena: false,
          connections: [],
          comments: [],
        };
        return NextResponse.json({ block: cachedDetail });
      }

      const remoteDetail = await loadArenaPermalinkFallback(
        arenaPermalinkId,
        viewerId
      );
      if (remoteDetail) {
        return NextResponse.json({ block: remoteDetail });
      }

      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    const detail = await loadBlockDetail(id, viewerId);
    if (!detail) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    return NextResponse.json({ block: detail });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ error: "Invalid block ID." }, { status: 400 });
    }

    if (isDemoModeEnabled()) {
      const store = await ensureDemoStoreLoaded();
      const existingDemo = store.blocks.find((b) => b.id === id);
      if (!existingDemo) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      if (existingDemo.authorId !== store.user.id) {
        return NextResponse.json(
          { error: "Only the block author can edit this block." },
          { status: 403 }
        );
      }

      const bodyResult = await parseJsonBody(request);
      if (!bodyResult.ok) return bodyResult.response;
      const parsed = updateBlockSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid block update." },
          { status: 400 }
        );
      }
      if (
        parsed.data.sourceUrl !== undefined &&
        parsed.data.sourceUrl !== null &&
        parsed.data.sourceUrl !== "" &&
        !isSafeHttpUrl(parsed.data.sourceUrl)
      ) {
        return NextResponse.json(
          { error: "Source URL must use http:// or https://." },
          { status: 400 }
        );
      }
      const detail = await updateDemoBlock(id, {
        title: parsed.data.title,
        descriptionMd: parsed.data.descriptionMd,
        contentMd: parsed.data.contentMd,
        altText: parsed.data.altText,
        sourceUrl: parsed.data.sourceUrl,
      });
      if (!detail) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      return NextResponse.json({ block: detail });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const [existing] = await db
      .select({
        id: blocks.id,
        authorId: blocks.authorId,
        syncState: blocks.syncState,
        onlinePrunedAt: blocks.onlinePrunedAt,
      })
      .from(blocks)
      .where(eq(blocks.id, id))
      .limit(1);

    if (!existing) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    if (!canMutateOwnedResource(existing.authorId, writeAuth.actor)) {
      return NextResponse.json(
        { error: "Only the block author can edit this block." },
        { status: 403 }
      );
    }

    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = updateBlockSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid block update." },
        { status: 400 }
      );
    }

    if (
      parsed.data.sourceUrl !== undefined &&
      parsed.data.sourceUrl !== null &&
      parsed.data.sourceUrl !== "" &&
      !isSafeHttpUrl(parsed.data.sourceUrl)
    ) {
      return NextResponse.json(
        { error: "Source URL must use http:// or https://." },
        { status: 400 }
      );
    }

    const updates: Partial<typeof blocks.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (parsed.data.title !== undefined) {
      updates.title = parsed.data.title?.trim() || null;
    }
    if (parsed.data.descriptionMd !== undefined) {
      updates.descriptionMd = parsed.data.descriptionMd?.trim() || null;
    }
    if (parsed.data.contentMd !== undefined) {
      updates.contentMd = parsed.data.contentMd;
    }
    if (parsed.data.altText !== undefined) {
      updates.altText = parsed.data.altText?.trim() || null;
    }
    if (parsed.data.sourceUrl !== undefined) {
      updates.sourceUrl = parsed.data.sourceUrl?.trim() || null;
    }
    if (parsed.data.protectFromPrune !== undefined) {
      updates.protectFromPrune = parsed.data.protectFromPrune;
    }

    const inBidirectional = await isBlockInBidirectionalChannel(
      id,
      writeAuth.actor.id
    );
    const hasContentEdit =
      parsed.data.title !== undefined ||
      parsed.data.descriptionMd !== undefined ||
      parsed.data.contentMd !== undefined ||
      parsed.data.altText !== undefined ||
      parsed.data.sourceUrl !== undefined;

    if (
      inBidirectional &&
      hasContentEdit &&
      existing.syncState !== "archived_local_only" &&
      existing.syncState !== "conflict" &&
      !existing.onlinePrunedAt
    ) {
      updates.syncState = "pending_push";
    }

    const [updated] = await db
      .update(blocks)
      .set(updates)
      .where(eq(blocks.id, id))
      .returning({
        id: blocks.id,
        type: blocks.type,
        arenaBlockId: blocks.arenaBlockId,
        title: blocks.title,
        descriptionMd: blocks.descriptionMd,
        contentMd: blocks.contentMd,
        altText: blocks.altText,
        arenaSnapshotJson: blocks.arenaSnapshotJson,
      });

    if (!updated) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    let arenaSync;
    if (hasContentEdit) {
      if (updates.syncState === "pending_push") {
        const writeThrough = await writeThroughUpdateBlockToArena({
          userId: writeAuth.actor.id,
          block: updated,
          inBidirectional: true,
        });
        arenaSync = writeThrough.feedback;
        if (writeThrough.needsQueue) {
          void scheduleDebouncedUserPush(writeAuth.actor.id);
        }
      } else {
        arenaSync = {
          status: "local_only" as const,
          action: "updated" as const,
          reason: "Block is not in a bidirectional Are.na channel.",
        };
      }
    }

    const detail = await loadBlockDetail(id, writeAuth.actor.id);
    return NextResponse.json({
      block: detail,
      ...(arenaSync ? { arenaSync } : {}),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    if (!isValidUuid(id)) {
      return NextResponse.json({ error: "Invalid block ID." }, { status: 400 });
    }

    if (isDemoModeEnabled()) {
      const store = await ensureDemoStoreLoaded();
      const existingDemo = store.blocks.find((b) => b.id === id);
      if (!existingDemo) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      if (existingDemo.authorId !== store.user.id) {
        return NextResponse.json(
          { error: "Only the block author can delete this block." },
          { status: 403 }
        );
      }
      const deleted = await deleteDemoBlock(id);
      if (!deleted) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      return NextResponse.json({ deleted: true, id });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const [existing] = await db
      .select({
        id: blocks.id,
        authorId: blocks.authorId,
        localFilePath: blocks.localFilePath,
        thumbFilePath: blocks.thumbFilePath,
      })
      .from(blocks)
      .where(eq(blocks.id, id))
      .limit(1);

    if (!existing) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    if (!canMutateOwnedResource(existing.authorId, writeAuth.actor)) {
      return NextResponse.json(
        { error: "Only the block author can delete this block." },
        { status: 403 }
      );
    }

    const [deleted] = await db
      .delete(blocks)
      .where(eq(blocks.id, id))
      .returning({ id: blocks.id });

    if (!deleted) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    const mediaPaths = [existing.localFilePath, existing.thumbFilePath].filter(
      (p): p is string => Boolean(p && p.trim())
    );
    for (const mediaPath of mediaPaths) {
      invalidateMediaAuthCache(mediaPath);
    }
    if (mediaPaths.length > 0) {
      try {
        await reclaimMediaPathsWithDbRecheck(mediaPaths);
      } catch (reclaimErr) {
        console.warn(
          `[blocks-delete] Inline media cleanup warning for block ${deleted.id}:`,
          reclaimErr instanceof Error ? reclaimErr.message : String(reclaimErr)
        );
      }
    }

    return NextResponse.json({ deleted: true, id: deleted.id });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
