import { NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { blocks, channels, comments, connections, users } from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isValidUuid,
  parseJsonBody,
  slugifyTitle,
} from "@/lib/api-helpers";
import {
  inspectArenaTarget,
  remotePreviewToBlockSummary,
} from "@/lib/arena-bridge";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import {
  canMutateOwnedResource,
  canViewChannel,
  computeBlockOwnershipAndCapabilities,
  getOptionalSession,
  requireWriteActor,
  visibleChannelSql,
} from "@/lib/auth";
import {
  detectArenaRemoteCollaboratorCanAdd,
  getChannelCollaboratorAccess,
  upsertChannelCollaborator,
} from "@/lib/channel-collaborators";
import { computeCanonicalBlockConnectionCount } from "@/lib/count-utils";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  deleteDemoChannel,
  ensureDemoStoreLoaded,
  getDemoChannelDetail,
  lookupDemoLocalImports,
  repairDemoBlocks,
  updateDemoChannel,
} from "@/lib/demo-store";
import { triggerBackgroundBlockRepairOnce } from "@/lib/block-repair";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import {
  chunkItems,
  reclaimMediaPathsWithDbRecheck,
} from "@/lib/media-reclaim";
import {
  cancelQueuedSyncChannelJobs,
  enqueueReclaimMedia,
  scheduleDebouncedUserPush,
} from "@/lib/queue";
import { BLOCK_SUMMARY_COLUMNS } from "@/lib/serializers";
import { mapArenaPositionToLocalPosition } from "@/lib/sync-dedupe";
import { writeThroughUpdateChannelToArena } from "@/lib/sync-engine";
import type {
  ChannelApiSortField,
  ChannelDetail,
  ChannelSummary,
  ConnectionWithBlock,
  LinkedChannelSummary,
  SortDirection,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseChannelSort(raw: string | null): ChannelApiSortField {
  if (
    raw === "manual" ||
    raw === "newest" ||
    raw === "oldest" ||
    raw === "title" ||
    raw === "type" ||
    raw === "origin" ||
    raw === "connections"
  ) {
    return raw;
  }
  return "manual";
}

function parseChannelSortDir(
  raw: string | null,
  sort: ChannelApiSortField
): SortDirection {
  if (raw === "asc" || raw === "desc") {
    return raw;
  }
  if (sort === "newest" || sort === "connections") {
    return "desc";
  }
  return "asc";
}

const updateChannelSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  descriptionMd: z.string().max(10_000).nullable().optional(),
  visibility: z.enum(["open", "closed", "private"]).optional(),
  slug: z.string().trim().min(1).max(80).optional(),
  bridgeSyncMode: z.enum(["none", "pull_mirror", "bidirectional"]).optional(),
  protectFromPrune: z.boolean().optional(),
});

type FoundLocalChannelRow = {
  channel: typeof channels.$inferSelect;
  ownerUsername: string;
  ownerFullName: string | null;
};

async function findChannelBySlugOrId(
  slugOrId: string,
  ownerHint?: string | null
): Promise<FoundLocalChannelRow | null> {
  const trimmed = slugOrId.trim();
  if (!trimmed) return null;

  if (isValidUuid(trimmed)) {
    const [row] = await db
      .select({
        channel: channels,
        ownerUsername: users.username,
        ownerFullName: users.fullName,
      })
      .from(channels)
      .innerJoin(users, eq(channels.ownerId, users.id))
      .where(eq(channels.id, trimmed))
      .limit(1);
    return row ?? null;
  }

  const lower = trimmed.toLowerCase();
  const rows = await db
    .select({
      channel: channels,
      ownerUsername: users.username,
      ownerFullName: users.fullName,
    })
    .from(channels)
    .innerJoin(users, eq(channels.ownerId, users.id))
    .where(
      or(
        eq(channels.slug, trimmed),
        sql`lower(${channels.slug}) = ${lower}`,
        sql`lower(${channels.arenaSlug}) = ${lower}`
      )
    )
    .limit(10);

  if (rows.length === 0) return null;
  if (rows.length === 1) return rows[0];

  const lowerOwner = ownerHint?.trim().toLowerCase() || null;
  const scoreRow = (row: FoundLocalChannelRow): number => {
    let score = 0;
    if (lowerOwner && row.ownerUsername.toLowerCase() === lowerOwner) {
      score += 20;
    }
    if (row.channel.slug === trimmed) score += 10;
    else if (row.channel.slug.toLowerCase() === lower) score += 8;
    else if (row.channel.arenaSlug?.toLowerCase() === lower) score += 5;
    return score;
  };

  rows.sort((a, b) => scoreRow(b) - scoreRow(a));
  return rows[0] ?? null;
}

async function findVisibleChannelByArenaId(
  arenaChannelId: number,
  viewerId: string | null
): Promise<FoundLocalChannelRow | null> {
  const [row] = await db
    .select({
      channel: channels,
      ownerUsername: users.username,
      ownerFullName: users.fullName,
    })
    .from(channels)
    .innerJoin(users, eq(channels.ownerId, users.id))
    .where(
      and(
        eq(channels.arenaChannelId, arenaChannelId),
        visibleChannelSql(viewerId)
      )
    )
    .limit(1);
  return row ?? null;
}

const REMOTE_CHANNEL_TIMEOUT_MS = 6_000;

type RemoteFallbackOutcome =
  | { kind: "response"; response: NextResponse }
  | { kind: "local_pg"; found: FoundLocalChannelRow }
  | { kind: "local_demo"; detail: ChannelDetail }
  | null;

async function resolveRemoteArenaChannelFallback(params: {
  slug: string;
  ownerHint: string | null;
  page: number;
  per: number | null;
  actorUserId: string | null;
  refresh?: boolean;
  demoMode?: boolean;
  sort?: ChannelApiSortField;
  dir?: SortDirection;
}): Promise<RemoteFallbackOutcome> {
  const cleanedSlug = params.slug.trim();
  if (!cleanedSlug || isValidUuid(cleanedSlug)) {
    return null;
  }

  const effectivePer = params.per ?? 48;
  const cleanedOwner = params.ownerHint?.trim() || null;
  const target = cleanedOwner ? `${cleanedOwner}/${cleanedSlug}` : cleanedSlug;

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const inspected = await Promise.race([
      inspectArenaTarget(target, {
        page: params.page,
        per: effectivePer,
        actorUserId: params.actorUserId,
        refresh: Boolean(params.refresh),
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), REMOTE_CHANNEL_TIMEOUT_MS);
      }),
    ]);

    if (!inspected || inspected.kind !== "channel" || !inspected.channel) {
      return null;
    }

    const remoteCh = inspected.channel;

    // If this remote Are.na channel is already mirrored locally (even under a
    // different/deduplicated local slug), serve the local mirrored channel instead
    // so mirrored channels never fall back to an unmirrored arena_remote header.
    if (typeof remoteCh.arenaChannelId === "number" && remoteCh.arenaChannelId > 0) {
      if (params.demoMode) {
        const lookup = await lookupDemoLocalImports({
          arenaChannelIds: [remoteCh.arenaChannelId],
        });
        const localImport = lookup.channelsByArenaId.get(remoteCh.arenaChannelId);
        if (localImport?.imported) {
          const demoDetail = await getDemoChannelDetail(
            localImport.localChannelId,
            params.sort ?? "manual",
            params.dir
          );
          if (demoDetail) {
            return { kind: "local_demo", detail: demoDetail };
          }
        }
      } else {
        const localRow = await findVisibleChannelByArenaId(
          remoteCh.arenaChannelId,
          params.actorUserId
        );
        if (localRow) {
          return { kind: "local_pg", found: localRow };
        }
      }
    }

    const nowIso = new Date().toISOString();
    const channelId = `arena-ch-${remoteCh.arenaChannelId}`;

    const connectionsList: ConnectionWithBlock[] = inspected.blocks.map(
      (preview, idx) => {
        const block = remotePreviewToBlockSummary(preview);
        const connectedIso = preview.connectedAt || preview.updatedAt || nowIso;
        return {
          connectionId: `arena-conn-${remoteCh.arenaChannelId}-${preview.arenaBlockId}`,
          channelId,
          blockId: block.id,
          position: mapArenaPositionToLocalPosition(
            preview.position,
            (params.page - 1) * effectivePer + idx + 1
          ),
          isPinned: preview.pinned,
          syncState: "synced",
          localVerifiedSha256: null,
          onlinePrunedAt: null,
          protectFromPrune: false,
          localAddedAt: connectedIso,
          connectedAt: connectedIso,
          block,
        };
      }
    );

    const totalConnections = Math.max(
      remoteCh.blockCount,
      inspected.meta?.totalCount ?? 0,
      connectionsList.length
    );

    const hasAuthenticatedViewer = Boolean(
      params.actorUserId || inspected.writeEnabled
    );
    const remoteCanAdd =
      hasAuthenticatedViewer &&
      (remoteCh.canAddBlocks === true ||
        detectArenaRemoteCollaboratorCanAdd({
          visibility: remoteCh.visibility,
          can: remoteCh.can,
        }));

    const detail: ChannelDetail = {
      id: channelId,
      source: "arena_remote",
      arenaUrl: remoteCh.arenaUrl,
      hasMoreRemotePages: Boolean(inspected.meta?.hasMorePages),
      ownerId: `arena-user-${remoteCh.ownerArenaUserId ?? remoteCh.ownerSlug}`,
      ownerUsername: remoteCh.ownerSlug || cleanedOwner || "arena",
      ownerFullName: remoteCh.ownerName || remoteCh.ownerSlug || "Are.na",
      isOwnChannel: false,
      isCollaborator: remoteCanAdd,
      canAddBlocks: remoteCanAdd,
      slug: remoteCh.slug,
      title: remoteCh.title,
      descriptionMd: remoteCh.descriptionMd,
      visibility: remoteCh.visibility,
      arenaChannelId: remoteCh.arenaChannelId,
      arenaSlug: remoteCh.slug,
      bridgeSyncMode: "none",
      protectFromPrune: false,
      lastSyncedAt: null,
      createdAt: remoteCh.createdAt || remoteCh.updatedAt || nowIso,
      updatedAt: remoteCh.updatedAt || nowIso,
      blockCount: totalConnections,
      connections: connectionsList,
    };

    return {
      kind: "response",
      response: NextResponse.json({
        channel: detail,
        totalConnections,
        page: params.page,
        per: effectivePer,
      }),
    };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await context.params;
    const { searchParams } = new URL(request.url);
    const rawPage = searchParams.get("page");
    const rawPer = searchParams.get("per");
    const sort = parseChannelSort(searchParams.get("sort"));
    const dir = parseChannelSortDir(searchParams.get("dir"), sort);
    const isPaginated = rawPage !== null || rawPer !== null;
    const page = isPaginated
      ? Math.max(1, Number.parseInt(rawPage ?? "1", 10) || 1)
      : 1;
    const per = isPaginated
      ? Math.min(200, Math.max(1, Number.parseInt(rawPer ?? "48", 10) || 48))
      : null;

    const ownerHint = searchParams.get("owner");
    const refreshParam = searchParams.get("refresh");
    const refresh = refreshParam === "1" || refreshParam === "true";

    if (isDemoModeEnabled()) {
      await repairDemoBlocks().catch(() => undefined);
      let detail = await getDemoChannelDetail(slug, sort, dir, ownerHint);
      if (!detail) {
        const remoteFallback = await resolveRemoteArenaChannelFallback({
          slug,
          ownerHint,
          page,
          per,
          actorUserId: null,
          refresh,
          demoMode: true,
          sort,
          dir,
        });
        if (remoteFallback?.kind === "response") {
          return remoteFallback.response;
        }
        if (remoteFallback?.kind === "local_demo") {
          detail = remoteFallback.detail;
        } else {
          return NextResponse.json(
            { error: "Channel not found." },
            { status: 404 }
          );
        }
      }
      if (isPaginated && per !== null) {
        const totalConnections = detail.connections.length;
        const start = (page - 1) * per;
        return NextResponse.json({
          channel: {
            ...detail,
            connections: detail.connections.slice(start, start + per),
          },
          totalConnections,
          page,
          per,
        });
      }
      return NextResponse.json({ channel: detail });
    }

    await ensureDbAndOwner();
    triggerBackgroundBlockRepairOnce();
    const [session, initialFound] = await Promise.all([
      getOptionalSession(request),
      findChannelBySlugOrId(slug, ownerHint),
    ]);
    const viewerId = session?.user.id ?? null;
    let found = initialFound;

    if (!found) {
      const remoteFallback = await resolveRemoteArenaChannelFallback({
        slug,
        ownerHint,
        page,
        per,
        actorUserId: viewerId,
        refresh,
        demoMode: false,
      });
      if (remoteFallback?.kind === "response") {
        return remoteFallback.response;
      }
      if (remoteFallback?.kind === "local_pg") {
        found = remoteFallback.found;
      } else {
        return NextResponse.json(
          { error: "Channel not found." },
          { status: 404 }
        );
      }
    }

    const isOwner = viewerId !== null && found.channel.ownerId === viewerId;
    let collabAccess =
      !isOwner && viewerId
        ? await getChannelCollaboratorAccess(found.channel.id, viewerId)
        : { isCollaborator: false, canAddBlocks: false };

    // On-demand live Are.na self-heal for already-mirrored private collaborator channels
    if (
      !isOwner &&
      !collabAccess.isCollaborator &&
      viewerId &&
      found.channel.visibility === "private" &&
      typeof found.channel.arenaChannelId === "number"
    ) {
      try {
        const liveClient = await createArenaV3ClientForUser(viewerId, {
          mode: "interactive",
          maxRetries: 0,
          timeoutMs: 4_000,
        });
        if (liveClient) {
          const remoteCh = await liveClient.channels.get(
            found.channel.arenaChannelId
          );
          if (remoteCh && remoteCh.id === found.channel.arenaChannelId) {
            const canAdd = detectArenaRemoteCollaboratorCanAdd(
              remoteCh as unknown as Parameters<
                typeof detectArenaRemoteCollaboratorCanAdd
              >[0],
              { fromUserProfileContents: true }
            );
            await upsertChannelCollaborator({
              channelId: found.channel.id,
              userId: viewerId,
              canAddBlocks: canAdd,
              source: "arena_self_heal",
            });
            invalidateMediaAuthCache();
            collabAccess = { isCollaborator: true, canAddBlocks: canAdd };
          }
        }
      } catch {
        // Fail closed: keep channel hidden if Are.na rejects access or times out
      }
    }

    if (
      !canViewChannel(
        { ...found.channel, isCollaborator: collabAccess.isCollaborator },
        viewerId
      )
    ) {
      return NextResponse.json(
        { error: "Channel not found." },
        { status: 404 }
      );
    }

    const blockTitleLowerExpr = sql`lower(coalesce(${blocks.title}, ''))`;
    const blockConnCountExpr = sql<number>`GREATEST(
      (SELECT count(*)::int FROM connections c2 WHERE c2.block_id = ${blocks.id} AND c2.channel_id IN (SELECT id FROM channels WHERE ${visibleChannelSql(viewerId)})),
      CASE WHEN jsonb_typeof(${blocks.arenaSnapshotJson}->'remoteConnections') = 'array' THEN jsonb_array_length(${blocks.arenaSnapshotJson}->'remoteConnections') ELSE 0 END
    )`;

    const orderByClauses = (() => {
      switch (sort) {
        case "newest":
          return dir === "asc"
            ? [asc(connections.connectedAt), asc(connections.id)]
            : [desc(connections.connectedAt), desc(connections.id)];
        case "oldest":
          return dir === "desc"
            ? [desc(connections.connectedAt), desc(connections.id)]
            : [asc(connections.connectedAt), asc(connections.id)];
        case "title":
          return [
            dir === "desc"
              ? desc(blockTitleLowerExpr)
              : asc(blockTitleLowerExpr),
            desc(connections.connectedAt),
            asc(connections.id),
          ];
        case "type":
          return [
            dir === "desc" ? desc(blocks.type) : asc(blocks.type),
            desc(connections.connectedAt),
            asc(connections.id),
          ];
        case "origin":
          return [
            dir === "desc" ? desc(blocks.origin) : asc(blocks.origin),
            desc(connections.connectedAt),
            asc(connections.id),
          ];
        case "connections":
          return [
            dir === "asc" ? asc(blockConnCountExpr) : desc(blockConnCountExpr),
            desc(connections.connectedAt),
            asc(connections.id),
          ];
        case "manual":
        default:
          return [
            desc(connections.isPinned),
            asc(connections.position),
            desc(connections.connectedAt),
            asc(connections.id),
          ];
      }
    })();

    const baseConnQuery = db
      .select({
        connectionId: connections.id,
        channelId: connections.channelId,
        blockId: connections.blockId,
        position: connections.position,
        isPinned: connections.isPinned,
        syncState: connections.syncState,
        onlinePrunedAt: connections.onlinePrunedAt,
        protectFromPrune: connections.protectFromPrune,
        localAddedAt: connections.localAddedAt,
        connectedAt: connections.connectedAt,
        block: BLOCK_SUMMARY_COLUMNS,
        authorUsername: users.username,
        authorFullName: users.fullName,
      })
      .from(connections)
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .innerJoin(users, eq(blocks.authorId, users.id))
      .where(eq(connections.channelId, found.channel.id))
      .orderBy(...orderByClauses);

    const [connRows, totalCountRow] = await Promise.all([
      isPaginated && per !== null
        ? baseConnQuery.limit(per).offset((page - 1) * per)
        : baseConnQuery,
      isPaginated
        ? db
            .select({ count: sql<number>`count(*)::int` })
            .from(connections)
            .where(eq(connections.channelId, found.channel.id))
        : Promise.resolve(null),
    ]);

    const totalConnections = totalCountRow
      ? Number(totalCountRow[0]?.count ?? connRows.length)
      : connRows.length;

    const blockIds = Array.from(new Set(connRows.map((r) => r.block.id)));
    const linkedChannelIds = Array.from(
      new Set(
        connRows
          .map((r) => r.block.linkedChannelId)
          .filter((id): id is string => Boolean(id))
      )
    );

    const blockIdChunks = chunkItems(blockIds, 1000);
    const linkedChannelIdChunks = chunkItems(linkedChannelIds, 1000);

    const runBoundedChunks = async <T, R>(
      chunks: readonly T[],
      concurrency: number,
      worker: (chunk: T) => Promise<R>
    ): Promise<R[]> => {
      if (chunks.length === 0) return [];
      const results = new Array<R>(chunks.length);
      let cursor = 0;
      const limit = Math.min(concurrency, chunks.length);
      await Promise.all(
        Array.from({ length: limit }, async () => {
          while (cursor < chunks.length) {
            const index = cursor++;
            results[index] = await worker(chunks[index]);
          }
        })
      );
      return results;
    };

    const CHUNK_DB_CONCURRENCY = 3;

    const [
      connCountChunks,
      remoteConnCountChunks,
      commentCountChunks,
      linkedChunks,
      linkedCountChunks,
    ] = await Promise.all([
      runBoundedChunks(blockIdChunks, CHUNK_DB_CONCURRENCY, (chunk) =>
        db
          .select({
            blockId: connections.blockId,
            count: sql<number>`count(*)::int`,
          })
          .from(connections)
          .innerJoin(channels, eq(connections.channelId, channels.id))
          .where(
            and(
              inArray(connections.blockId, chunk),
              visibleChannelSql(viewerId)
            )
          )
          .groupBy(connections.blockId)
      ),
      runBoundedChunks(blockIdChunks, CHUNK_DB_CONCURRENCY, (chunk) =>
        db
          .select({
            blockId: blocks.id,
            remoteCount: sql<number>`CASE WHEN jsonb_typeof(${blocks.arenaSnapshotJson}->'remoteConnections') = 'array' THEN jsonb_array_length(${blocks.arenaSnapshotJson}->'remoteConnections') ELSE 0 END`,
          })
          .from(blocks)
          .where(inArray(blocks.id, chunk))
      ),
      runBoundedChunks(blockIdChunks, CHUNK_DB_CONCURRENCY, (chunk) =>
        db
          .select({
            blockId: comments.blockId,
            count: sql<number>`count(*)::int`,
          })
          .from(comments)
          .where(inArray(comments.blockId, chunk))
          .groupBy(comments.blockId)
      ),
      runBoundedChunks(linkedChannelIdChunks, CHUNK_DB_CONCURRENCY, (chunk) =>
        db
          .select({
            id: channels.id,
            slug: channels.slug,
            title: channels.title,
            visibility: channels.visibility,
            ownerUsername: users.username,
          })
          .from(channels)
          .innerJoin(users, eq(channels.ownerId, users.id))
          .where(
            and(
              inArray(channels.id, chunk),
              visibleChannelSql(viewerId)
            )
          )
      ),
      runBoundedChunks(linkedChannelIdChunks, CHUNK_DB_CONCURRENCY, (chunk) =>
        db
          .select({
            channelId: connections.channelId,
            count: sql<number>`count(*)::int`,
          })
          .from(connections)
          .where(inArray(connections.channelId, chunk))
          .groupBy(connections.channelId)
      ),
    ]);

    const connCountRows = connCountChunks.flat();
    const remoteConnCountRows = remoteConnCountChunks.flat();
    const commentCountRows = commentCountChunks.flat();
    const linkedRows = linkedChunks.flat();
    const linkedCountRows = linkedCountChunks.flat();

    const localConnCountMap = new Map<string, number>();
    for (const r of connCountRows) {
      localConnCountMap.set(r.blockId, Number(r.count ?? 0));
    }
    const remoteConnCountMap = new Map<string, number>();
    for (const r of remoteConnCountRows) {
      remoteConnCountMap.set(r.blockId, Number(r.remoteCount ?? 0));
    }
    const connCountMap = new Map<string, number>();
    for (const blockId of blockIds) {
      connCountMap.set(
        blockId,
        computeCanonicalBlockConnectionCount({
          localVisibleCount: localConnCountMap.get(blockId) ?? 0,
          remoteConnectionCount: remoteConnCountMap.get(blockId) ?? 0,
        })
      );
    }
    const commentCountMap = new Map<string, number>();
    for (const r of commentCountRows) {
      commentCountMap.set(r.blockId, Number(r.count ?? 0));
    }
    const linkedCountMap = new Map<string, number>();
    for (const r of linkedCountRows) {
      linkedCountMap.set(r.channelId, Number(r.count ?? 0));
    }

    const linkedMap = new Map<string, LinkedChannelSummary>();
    for (const lr of linkedRows) {
      linkedMap.set(lr.id, {
        id: lr.id,
        slug: lr.slug,
        title: lr.title,
        visibility: lr.visibility,
        ownerUsername: lr.ownerUsername,
        blockCount: linkedCountMap.get(lr.id) ?? 0,
      });
    }

    const hydratedConnections: ConnectionWithBlock[] = connRows.map((row) => {
      const caps = computeBlockOwnershipAndCapabilities({
        authorId: row.block.authorId,
        origin: row.block.origin,
        arenaBlockId: row.block.arenaBlockId,
        blockType: row.block.type,
        viewerId,
      });
      return {
        connectionId: row.connectionId,
        channelId: row.channelId,
        blockId: row.blockId,
        position: row.position,
        isPinned: row.isPinned,
        syncState: row.syncState,
        onlinePrunedAt: row.onlinePrunedAt
          ? row.onlinePrunedAt.toISOString()
          : null,
        protectFromPrune: row.protectFromPrune,
        localAddedAt: row.localAddedAt.toISOString(),
        connectedAt: row.connectedAt.toISOString(),
        block: {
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
          mimeType: row.block.mimeType,
          fileSizeBytes: row.block.fileSizeBytes,
          width: row.block.width,
          height: row.block.height,
          linkedChannelId: row.block.linkedChannelId,
          linkedChannel: row.block.linkedChannelId
            ? (linkedMap.get(row.block.linkedChannelId) ?? null)
            : null,
          arenaBlockId: row.block.arenaBlockId,
          arenaSourceUrl: row.block.arenaSourceUrl,
          syncState: row.block.syncState,
          localVerifiedSha256: row.block.localVerifiedSha256,
          onlinePrunedAt: row.block.onlinePrunedAt
            ? row.block.onlinePrunedAt.toISOString()
            : null,
          protectFromPrune: row.block.protectFromPrune,
          localAddedAt: row.block.localAddedAt.toISOString(),
          createdAt: row.block.createdAt.toISOString(),
          updatedAt: row.block.updatedAt.toISOString(),
          connectionCount: connCountMap.get(row.block.id) ?? 0,
          commentCount: commentCountMap.get(row.block.id) ?? 0,
          ownership: caps.ownership,
          canEdit: caps.canEdit,
          canDelete: caps.canDelete,
          canShield: caps.canShield,
          canPushToArena: caps.canPushToArena,
        },
      };
    });

    const detail: ChannelDetail = {
      id: found.channel.id,
      ownerId: found.channel.ownerId,
      ownerUsername: found.ownerUsername,
      ownerFullName: found.ownerFullName,
      isOwnChannel: isOwner,
      isCollaborator: !isOwner && collabAccess.isCollaborator,
      canAddBlocks: isOwner || collabAccess.canAddBlocks,
      slug: found.channel.slug,
      title: found.channel.title,
      descriptionMd: found.channel.descriptionMd,
      visibility: found.channel.visibility,
      arenaChannelId: found.channel.arenaChannelId,
      arenaSlug: found.channel.arenaSlug,
      bridgeSyncMode: found.channel.bridgeSyncMode,
      protectFromPrune: found.channel.protectFromPrune,
      lastSyncedAt: found.channel.lastSyncedAt
        ? found.channel.lastSyncedAt.toISOString()
        : null,
      localAddedAt: found.channel.localAddedAt.toISOString(),
      createdAt: found.channel.createdAt.toISOString(),
      updatedAt: found.channel.updatedAt.toISOString(),
      blockCount: totalConnections,
      connections: hydratedConnections,
    };

    if (isPaginated && per !== null) {
      return NextResponse.json({
        channel: detail,
        totalConnections,
        page,
        per,
      });
    }

    return NextResponse.json({ channel: detail });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await context.params;

    if (isDemoModeEnabled()) {
      const store = await ensureDemoStoreLoaded();
      const existingDemo = store.channels.find(
        (c) => c.slug === slug || c.id === slug
      );
      if (!existingDemo) {
        return NextResponse.json(
          { error: "Channel not found." },
          { status: 404 }
        );
      }
      if (existingDemo.ownerId !== store.user.id) {
        return NextResponse.json(
          { error: "Only the channel owner can edit this channel." },
          { status: 403 }
        );
      }
      const bodyResult = await parseJsonBody(request);
      if (!bodyResult.ok) return bodyResult.response;
      const parsed = updateChannelSchema.safeParse(bodyResult.data);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid update payload." },
          { status: 400 }
        );
      }
      const updated = await updateDemoChannel(slug, {
        title: parsed.data.title,
        descriptionMd: parsed.data.descriptionMd,
        visibility: parsed.data.visibility,
      });
      if (!updated) {
        return NextResponse.json(
          { error: "Channel not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ channel: updated });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const found = await findChannelBySlugOrId(slug);

    if (!found) {
      return NextResponse.json(
        { error: "Channel not found." },
        { status: 404 }
      );
    }

    if (!canMutateOwnedResource(found.channel.ownerId, writeAuth.actor)) {
      return NextResponse.json(
        { error: "Only the channel owner can edit this channel." },
        { status: 403 }
      );
    }

    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = updateChannelSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid update payload." },
        { status: 400 }
      );
    }

    const updates: Partial<typeof channels.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (parsed.data.title !== undefined) {
      updates.title = parsed.data.title;
    }
    if (parsed.data.descriptionMd !== undefined) {
      updates.descriptionMd = parsed.data.descriptionMd?.trim() || null;
    }
    if (parsed.data.visibility !== undefined) {
      updates.visibility = parsed.data.visibility;
    }
    if (parsed.data.slug !== undefined) {
      updates.slug = slugifyTitle(parsed.data.slug);
    }
    if (parsed.data.bridgeSyncMode !== undefined) {
      updates.bridgeSyncMode = parsed.data.bridgeSyncMode;
    }
    if (parsed.data.protectFromPrune !== undefined) {
      updates.protectFromPrune = parsed.data.protectFromPrune;
    }

    const [updated] = await db
      .update(channels)
      .set(updates)
      .where(eq(channels.id, found.channel.id))
      .returning();

    if (
      parsed.data.visibility !== undefined &&
      parsed.data.visibility !== found.channel.visibility
    ) {
      invalidateMediaAuthCache();
    }

    let arenaSync;
    const hasMetadataEdit =
      parsed.data.title !== undefined ||
      parsed.data.descriptionMd !== undefined ||
      parsed.data.visibility !== undefined;

    if (updated.bridgeSyncMode === "bidirectional") {
      const writeThrough = await writeThroughUpdateChannelToArena({
        userId: updated.ownerId,
        channel: {
          id: updated.id,
          title: updated.title,
          descriptionMd: updated.descriptionMd,
          visibility: updated.visibility,
          bridgeSyncMode: updated.bridgeSyncMode,
          arenaChannelId: updated.arenaChannelId,
        },
      });
      arenaSync = writeThrough.feedback;
      if (writeThrough.needsQueue) {
        void scheduleDebouncedUserPush(updated.ownerId);
      }
    } else if (hasMetadataEdit) {
      arenaSync = {
        status: "local_only" as const,
        action: "updated" as const,
        channelTitle: updated.title,
        reason: "Channel is set to local-only or pull mirror.",
      };
    }

    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(connections)
      .where(eq(connections.channelId, updated.id));

    const summary: ChannelSummary = {
      id: updated.id,
      ownerId: updated.ownerId,
      ownerUsername: found.ownerUsername,
      ownerFullName: found.ownerFullName,
      slug: updated.slug,
      title: updated.title,
      descriptionMd: updated.descriptionMd,
      visibility: updated.visibility,
      arenaChannelId: updated.arenaChannelId,
      arenaSlug: updated.arenaSlug,
      bridgeSyncMode: updated.bridgeSyncMode,
      protectFromPrune: updated.protectFromPrune,
      lastSyncedAt: updated.lastSyncedAt
        ? updated.lastSyncedAt.toISOString()
        : null,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
      blockCount: Number(count ?? 0),
    };

    return NextResponse.json({
      channel: summary,
      ...(arenaSync ? { arenaSync } : {}),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await context.params;

    if (isDemoModeEnabled()) {
      const store = await ensureDemoStoreLoaded();
      const existingDemo = store.channels.find(
        (c) => c.slug === slug || c.id === slug
      );
      if (!existingDemo) {
        return NextResponse.json(
          { error: "Channel not found." },
          { status: 404 }
        );
      }
      if (existingDemo.ownerId !== store.user.id) {
        return NextResponse.json(
          { error: "Only the channel owner can delete this channel." },
          { status: 403 }
        );
      }
      const deleted = await deleteDemoChannel(slug);
      if (!deleted) {
        return NextResponse.json(
          { error: "Channel not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ deleted: true, slug });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const found = await findChannelBySlugOrId(slug);

    if (!found) {
      return NextResponse.json(
        { error: "Channel not found." },
        { status: 404 }
      );
    }

    if (!canMutateOwnedResource(found.channel.ownerId, writeAuth.actor)) {
      return NextResponse.json(
        { error: "Only the channel owner can delete this channel." },
        { status: 403 }
      );
    }

    const linkedMediaRows = await db
      .select({
        localFilePath: blocks.localFilePath,
        thumbFilePath: blocks.thumbFilePath,
      })
      .from(connections)
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .where(eq(connections.channelId, found.channel.id));

    const candidatePaths = Array.from(
      new Set(
        linkedMediaRows
          .flatMap((row) => [row.localFilePath, row.thumbFilePath])
          .filter((p): p is string => Boolean(p))
      )
    );

    await db.delete(channels).where(eq(channels.id, found.channel.id));
    invalidateMediaAuthCache();

    await cancelQueuedSyncChannelJobs([
      found.channel.slug,
      found.channel.arenaSlug,
      found.channel.arenaChannelId,
    ]).catch(() => 0);

    if (candidatePaths.length > 0) {
      const queued = await enqueueReclaimMedia({
        candidatePaths,
        reason: "channel-delete",
      });
      if (!queued) {
        setImmediate(() => {
          void reclaimMediaPathsWithDbRecheck(candidatePaths).catch(() => {});
        });
      }
    }

    return NextResponse.json({ deleted: true, slug: found.channel.slug });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
