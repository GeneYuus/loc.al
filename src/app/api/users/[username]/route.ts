import { NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from "drizzle-orm";
import { ArenaNotFoundError, ArenaRateLimitError } from "@aredotna/sdk";
import { db } from "@/db";
import {
  arenaCredentials,
  blocks,
  channels,
  comments,
  connections,
  users,
} from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import {
  hydrateRemoteChannelPreviews,
  inspectArenaTarget,
  inspectRemoteUserBlocks,
} from "@/lib/arena-bridge";
import { syncLocalUserWithArenaIdentity } from "@/lib/arena-identity";
import { buildArenaUserUrl } from "@/lib/arena-mirror";
import { extractArenaAvatarUrl, extractArenaBio } from "@/lib/arena-oauth";
import {
  listLocalArenaSocialGraph,
  syncArenaSocialGraph,
} from "@/lib/arena-social-sync";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import {
  computeBlockOwnershipAndCapabilities,
  getOptionalSession,
  visibleBlockSql,
  visibleChannelSql,
} from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { getDemoProfile } from "@/lib/demo-store";
import { BLOCK_SUMMARY_COLUMNS } from "@/lib/serializers";
import { normalizeUsernameParam } from "@/lib/url-utils";
import type {
  BlockSummary,
  ChannelSummary,
  LinkedChannelSummary,
  ProfileApiSortMode,
  ProfileResponse,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REMOTE_PROFILE_TIMEOUT_MS = 14_000;
const OWNER_ARENA_ENRICH_TIMEOUT_MS = 3_500;
const OWNER_SOCIAL_STALE_MS = 10 * 60 * 1000;
const DEFAULT_PROFILE_BLOCKS_PER = 48;
const MAX_PROFILE_BLOCKS_PER = 200;

const ownerSocialHydrationInFlight = new Map<
  string,
  Promise<{ followingCount: number; followersCount: number } | null>
>();

function parseSort(raw: string | null): ProfileApiSortMode {
  if (
    raw === "alpha" ||
    raw === "connections" ||
    raw === "updated" ||
    raw === "newest" ||
    raw === "oldest"
  ) {
    return raw;
  }
  return "updated";
}

function parsePositiveInt(
  raw: string | null,
  fallback: number,
  max?: number
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return max !== undefined ? Math.min(max, parsed) : parsed;
}

function sortChannels(
  items: ChannelSummary[],
  sort: ProfileApiSortMode
): ChannelSummary[] {
  const copy = [...items];
  if (sort === "alpha") {
    copy.sort(
      (a, b) =>
        a.title.localeCompare(b.title) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.id.localeCompare(b.id)
    );
  } else if (sort === "connections") {
    copy.sort(
      (a, b) =>
        b.blockCount - a.blockCount ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.id.localeCompare(b.id)
    );
  } else if (sort === "newest") {
    copy.sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.id.localeCompare(b.id)
    );
  } else if (sort === "oldest") {
    copy.sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) ||
        a.updatedAt.localeCompare(b.updatedAt) ||
        a.id.localeCompare(b.id)
    );
  } else {
    copy.sort(
      (a, b) =>
        b.updatedAt.localeCompare(a.updatedAt) ||
        b.createdAt.localeCompare(a.createdAt) ||
        a.id.localeCompare(b.id)
    );
  }
  return copy;
}

async function resolveRemoteArenaUserFallback(params: {
  cleanedUsername: string;
  sort: ProfileApiSortMode;
  visibility: string | null;
  origin: string | null;
  actorUserId: string | null;
  channelsPage: number;
  blocksPage: number;
  blocksPer: number;
  tab: string | null;
}): Promise<NextResponse> {
  const {
    cleanedUsername,
    sort,
    visibility,
    origin,
    actorUserId,
    channelsPage,
    blocksPage,
    blocksPer,
    tab,
  } = params;
  if (!cleanedUsername || cleanedUsername === "arena-external") {
    return NextResponse.json(
      { error: "User not found.", canInspectOnBridge: false },
      { status: 404 }
    );
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const inspected = await Promise.race([
      inspectArenaTarget(`@${cleanedUsername}`, {
        page: channelsPage,
        per: 36,
        actorUserId,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("REMOTE_PROFILE_TIMEOUT"));
        }, REMOTE_PROFILE_TIMEOUT_MS);
      }),
    ]);

    if (inspected.kind !== "user" || !inspected.user) {
      return NextResponse.json(
        { error: "User not found.", canInspectOnBridge: true },
        { status: 404 }
      );
    }

    const remoteUser = inspected.user;
    const nowIso = new Date().toISOString();

    const mappedChannels: ChannelSummary[] = inspected.channels
      .map((ch): ChannelSummary => ({
        id: `arena-ch-${ch.arenaChannelId}`,
        ownerId: `arena-user-${remoteUser.arenaUserId}`,
        ownerUsername: ch.ownerSlug || remoteUser.slug,
        ownerFullName: ch.ownerName || remoteUser.name,
        isOwnChannel: false,
        slug: ch.slug,
        title: ch.title,
        descriptionMd: ch.descriptionMd,
        visibility: ch.visibility,
        arenaChannelId: ch.arenaChannelId,
        arenaSlug: ch.slug,
        bridgeSyncMode: "none",
        lastSyncedAt: null,
        createdAt: ch.createdAt || ch.updatedAt || nowIso,
        updatedAt: ch.updatedAt || nowIso,
        blockCount: ch.blockCount,
        previewBlocks: [],
      }))
      .filter((ch) => {
        if (
          (visibility === "open" ||
            visibility === "closed" ||
            visibility === "private") &&
          ch.visibility !== visibility
        ) {
          return false;
        }
        if (origin === "local") return false;
        return true;
      });

    const sortedChannels = sortChannels(mappedChannels, sort);

    const [previewMap, remoteBlocksResult] = await Promise.all([
      tab !== "blocks"
        ? hydrateRemoteChannelPreviews(sortedChannels, {
            actorUserId,
            maxChannels: 12,
            perChannel: 3,
            concurrency: 4,
          }).catch(() => new Map<string, BlockSummary[]>())
        : Promise.resolve(new Map<string, BlockSummary[]>()),
      tab === "blocks" && origin !== "local"
        ? inspectRemoteUserBlocks(remoteUser.slug, {
            page: blocksPage,
            per: blocksPer,
            actorUserId,
          }).catch(() => ({
            blocks: [] as BlockSummary[],
            totalCount: 0,
            hasMorePages: false,
          }))
        : Promise.resolve({
            blocks: [] as BlockSummary[],
            totalCount: 0,
            hasMorePages: false,
          }),
    ]);

    const channelsWithPreviews = sortedChannels.map((ch) => {
      const previews = previewMap.get(ch.id);
      return previews && previews.length > 0 ? { ...ch, previewBlocks: previews } : ch;
    });

    const payload: ProfileResponse = {
      source: "arena_remote",
      channelsPage,
      channelsHasMore: Boolean(inspected.meta?.hasMorePages),
      remoteBlocksHasMore: remoteBlocksResult.hasMorePages,
      user: {
        id: `arena-user-${remoteUser.arenaUserId}`,
        username: remoteUser.slug,
        fullName: remoteUser.name || remoteUser.slug,
        avatarPath: null,
        avatarUrl: remoteUser.avatarUrl,
        bio: remoteUser.bioPlain || remoteUser.bioMd || null,
        arenaUrl: remoteUser.arenaUrl,
        followerCount: remoteUser.followerCount,
        followingCount: remoteUser.followingCount,
        isLocalOwner: false,
        createdAt: nowIso,
      },
      channels: channelsWithPreviews,
      blocks: remoteBlocksResult.blocks,
      collectedBlocks: [],
      blocksPage,
      blocksPer,
      counts: {
        channels: Math.max(remoteUser.channelCount, channelsWithPreviews.length),
        blocks: Math.max(remoteBlocksResult.totalCount, remoteBlocksResult.blocks.length),
        collectedBlocks: 0,
      },
    };

    return NextResponse.json(payload);
  } catch (err) {
    if (err instanceof ArenaRateLimitError) {
      const retryAfterMs =
        err.retryAfter instanceof Date
          ? err.retryAfter.getTime() - Date.now()
          : 30_000;
      const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
      return NextResponse.json(
        {
          error: "Are.na rate limit reached. Try again shortly or open in Bridge.",
          retryAfterSeconds,
          canInspectOnBridge: true,
        },
        {
          status: 429,
          headers: { "Retry-After": String(retryAfterSeconds) },
        }
      );
    }

    if (err instanceof ArenaNotFoundError) {
      return NextResponse.json(
        { error: "User not found.", canInspectOnBridge: true },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        error: "User not found locally and could not be reached on Are.na.",
        canInspectOnBridge: true,
      },
      { status: 404 }
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ username: string }> }
) {
  try {
    const { username } = await context.params;
    const cleanedUsername = normalizeUsernameParam(username);
    const { searchParams } = new URL(request.url);
    const sort = parseSort(searchParams.get("sort"));
    const visibility = searchParams.get("visibility");
    const origin = searchParams.get("origin");
    const tab = searchParams.get("tab");
    const channelsPage = parsePositiveInt(searchParams.get("channelsPage"), 1);
    const blocksPage = parsePositiveInt(searchParams.get("blocksPage"), 1);
    const blocksPer = parsePositiveInt(
      searchParams.get("blocksPer"),
      DEFAULT_PROFILE_BLOCKS_PER,
      MAX_PROFILE_BLOCKS_PER
    );

    if (isDemoModeEnabled()) {
      const demoProfile = await getDemoProfile(cleanedUsername, sort, {
        visibility,
        origin,
        blocksPage,
        blocksPer,
      });
      if (!demoProfile) {
        return resolveRemoteArenaUserFallback({
          cleanedUsername,
          sort,
          visibility,
          origin,
          actorUserId: null,
          channelsPage,
          blocksPage,
          blocksPer,
          tab,
        });
      }
      return NextResponse.json({
        source: "local",
        ...demoProfile,
      } satisfies ProfileResponse);
    }

    const [, session, userRows] = await Promise.all([
      ensureDbAndOwner(),
      getOptionalSession(request),
      db
        .select()
        .from(users)
        .where(sql`lower(${users.username}) = ${cleanedUsername}`)
        .limit(1),
    ]);
    const viewerId = session?.user.id ?? null;
    let user = userRows[0];

    if (!user && cleanedUsername) {
      const linkedRows = await db
        .select({ user: users })
        .from(arenaCredentials)
        .innerJoin(users, eq(arenaCredentials.userId, users.id))
        .where(sql`lower(${arenaCredentials.arenaUsername}) = ${cleanedUsername}`)
        .limit(1);
      user = linkedRows[0]?.user;
    }

    if (!user) {
      return resolveRemoteArenaUserFallback({
        cleanedUsername,
        sort,
        visibility,
        origin,
        actorUserId: viewerId,
        channelsPage,
        blocksPage,
        blocksPer,
        tab,
      });
    }

    // 1. User's Channels conditions
    const channelConditions: SQL[] = [
      eq(channels.ownerId, user.id),
      visibleChannelSql(viewerId),
    ];
    if (
      visibility === "open" ||
      visibility === "closed" ||
      visibility === "private"
    ) {
      channelConditions.push(eq(channels.visibility, visibility));
    }
    if (origin === "local") {
      channelConditions.push(isNull(channels.arenaChannelId));
    } else if (origin === "arena_bridged") {
      channelConditions.push(isNotNull(channels.arenaChannelId));
    }

    const channelConnCountSql = sql<number>`(SELECT count(*)::int FROM connections c2 WHERE c2.channel_id = ${channels.id})`;
    const blockConnCountSql = sql<number>`(SELECT count(*)::int FROM connections c2 WHERE c2.block_id = ${blocks.id})`;

    const channelOrder =
      sort === "alpha"
        ? [asc(sql`lower(${channels.title})`), desc(channels.updatedAt), asc(channels.id)]
        : sort === "connections"
          ? [desc(channelConnCountSql), desc(channels.updatedAt), asc(channels.id)]
          : sort === "newest"
            ? [desc(channels.createdAt), desc(channels.updatedAt), asc(channels.id)]
            : sort === "oldest"
              ? [asc(channels.createdAt), asc(channels.updatedAt), asc(channels.id)]
              : [desc(channels.updatedAt), desc(channels.createdAt), asc(channels.id)];

    // 2. User's Authored Blocks conditions
    const blockConditions: SQL[] = [
      eq(blocks.authorId, user.id),
      ne(blocks.type, "Channel"),
      visibleBlockSql(viewerId),
    ];
    if (origin === "local" || origin === "arena_bridged") {
      blockConditions.push(eq(blocks.origin, origin));
    }

    const blockOrder =
      sort === "alpha"
        ? [
            asc(sql`lower(coalesce(${blocks.title}, ${blocks.sourceUrl}, ''))`),
            desc(blocks.createdAt),
            asc(blocks.id),
          ]
        : sort === "connections"
          ? [desc(blockConnCountSql), desc(blocks.createdAt), asc(blocks.id)]
          : sort === "newest"
            ? [desc(blocks.createdAt), asc(blocks.id)]
            : sort === "oldest"
              ? [asc(blocks.createdAt), asc(blocks.id)]
              : [desc(blocks.updatedAt), desc(blocks.createdAt), asc(blocks.id)];

    // 3. Collected Blocks conditions (deduplicated in SQL before ORDER BY + LIMIT/OFFSET)
    const collectedConditions: SQL[] = [
      eq(channels.ownerId, user.id),
      visibleChannelSql(viewerId),
      ne(blocks.authorId, user.id),
      ne(blocks.type, "Channel"),
      visibleBlockSql(viewerId),
    ];
    if (origin === "local" || origin === "arena_bridged") {
      collectedConditions.push(eq(blocks.origin, origin));
    }

    const collectedSubquery = db
      .select({
        blockId: blocks.id,
        lastConnectedAt: sql<Date>`max(${connections.connectedAt})`.as(
          "last_connected_at"
        ),
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .where(and(...collectedConditions))
      .groupBy(blocks.id)
      .as("collected_dedup");

    const collectedOrder =
      sort === "alpha"
        ? [
            asc(sql`lower(coalesce(${blocks.title}, ${blocks.sourceUrl}, ''))`),
            desc(collectedSubquery.lastConnectedAt),
            asc(blocks.id),
          ]
        : sort === "connections"
          ? [
              desc(blockConnCountSql),
              desc(collectedSubquery.lastConnectedAt),
              asc(blocks.id),
            ]
          : sort === "newest"
            ? [
                desc(collectedSubquery.lastConnectedAt),
                desc(blocks.createdAt),
                asc(blocks.id),
              ]
            : sort === "oldest"
              ? [
                  asc(collectedSubquery.lastConnectedAt),
                  asc(blocks.createdAt),
                  asc(blocks.id),
                ]
              : [
                  desc(collectedSubquery.lastConnectedAt),
                  desc(blocks.updatedAt),
                  asc(blocks.id),
                ];

    const blocksOffset = (blocksPage - 1) * blocksPer;

    // Stage 1: Fetch channels, paginated authored blocks, paginated collected blocks, and true COUNT(*) totals in parallel
    const [
      channelRows,
      blockRows,
      dedupedCollectedRows,
      blockTotalRows,
      collectedTotalRows,
    ] = await Promise.all([
      db
        .select()
        .from(channels)
        .where(and(...channelConditions))
        .orderBy(...channelOrder),
      db
        .select({
          block: BLOCK_SUMMARY_COLUMNS,
        })
        .from(blocks)
        .where(and(...blockConditions))
        .orderBy(...blockOrder)
        .limit(blocksPer)
        .offset(blocksOffset),
      db
        .select({
          block: BLOCK_SUMMARY_COLUMNS,
          authorUsername: users.username,
          authorFullName: users.fullName,
          connectedAt: collectedSubquery.lastConnectedAt,
        })
        .from(collectedSubquery)
        .innerJoin(blocks, eq(collectedSubquery.blockId, blocks.id))
        .innerJoin(users, eq(blocks.authorId, users.id))
        .orderBy(...collectedOrder)
        .limit(blocksPer)
        .offset(blocksOffset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(blocks)
        .where(and(...blockConditions)),
      db
        .select({ count: sql<number>`count(distinct ${blocks.id})::int` })
        .from(connections)
        .innerJoin(channels, eq(connections.channelId, channels.id))
        .innerJoin(blocks, eq(connections.blockId, blocks.id))
        .where(and(...collectedConditions)),
    ]);

    const totalBlocks = Number(blockTotalRows[0]?.count ?? 0);
    const totalCollectedBlocks = Number(collectedTotalRows[0]?.count ?? 0);

    const channelIds = channelRows.map((ch) => ch.id);
    const linkedIds = Array.from(
      new Set(
        blockRows
          .map((r) => r.block.linkedChannelId)
          .filter((id): id is string => Boolean(id))
      )
    );
    const allChannelIdsForCounts = Array.from(
      new Set([...channelIds, ...linkedIds])
    );

    const allBlockIds = Array.from(
      new Set([
        ...blockRows.map((r) => r.block.id),
        ...dedupedCollectedRows.map((r) => r.block.id),
      ])
    );

    // Stage 2: Parallel batched GROUP BY counts, ROW_NUMBER()<=4 previews, and linked channels
    const [
      channelCountRows,
      previewResult,
      blockConnCountRows,
      blockCommentCountRows,
      linkedRows,
    ] = await Promise.all([
      allChannelIdsForCounts.length > 0
        ? db
            .select({
              channelId: connections.channelId,
              count: sql<number>`count(*)::int`,
            })
            .from(connections)
            .where(inArray(connections.channelId, allChannelIdsForCounts))
            .groupBy(connections.channelId)
        : Promise.resolve([]),
      channelIds.length > 0
        ? db.execute<{
            channel_id: string;
            id: string;
            author_id: string;
            author_username: string;
            author_full_name: string | null;
            type: BlockSummary["type"];
            origin: BlockSummary["origin"];
            title: string | null;
            thumb_file_path: string | null;
            local_file_path: string | null;
            source_url: string | null;
            content_md: string | null;
            created_at: Date | string;
            updated_at: Date | string;
          }>(sql`
            WITH ranked AS (
              SELECT
                c.channel_id,
                c.block_id,
                ROW_NUMBER() OVER (
                  PARTITION BY c.channel_id
                  ORDER BY c.is_pinned DESC, c.position ASC, c.connected_at DESC
                ) AS rn
              FROM connections c
              WHERE c.channel_id IN (${sql.join(
                channelIds.map((id) => sql`${id}::uuid`),
                sql`, `
              )})
            )
            SELECT
              r.channel_id,
              b.id,
              b.author_id,
              u.username AS author_username,
              u.full_name AS author_full_name,
              b.type,
              b.origin,
              b.title,
              b.thumb_file_path,
              b.local_file_path,
              b.source_url,
              left(b.content_md, 400) AS content_md,
              b.created_at,
              b.updated_at
            FROM ranked r
            INNER JOIN blocks b ON b.id = r.block_id
            INNER JOIN users u ON u.id = b.author_id
            WHERE r.rn <= 4
            ORDER BY r.channel_id, r.rn ASC
          `)
        : Promise.resolve(null),
      allBlockIds.length > 0
        ? db
            .select({
              blockId: connections.blockId,
              count: sql<number>`count(*)::int`,
            })
            .from(connections)
            .where(inArray(connections.blockId, allBlockIds))
            .groupBy(connections.blockId)
        : Promise.resolve([]),
      allBlockIds.length > 0
        ? db
            .select({
              blockId: comments.blockId,
              count: sql<number>`count(*)::int`,
            })
            .from(comments)
            .where(inArray(comments.blockId, allBlockIds))
            .groupBy(comments.blockId)
        : Promise.resolve([]),
      linkedIds.length > 0
        ? db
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
              and(inArray(channels.id, linkedIds), visibleChannelSql(viewerId))
            )
        : Promise.resolve([]),
    ]);

    const channelCountMap = new Map<string, number>();
    for (const r of channelCountRows) {
      channelCountMap.set(r.channelId, Number(r.count ?? 0));
    }
    const blockConnCountMap = new Map<string, number>();
    for (const r of blockConnCountRows) {
      blockConnCountMap.set(r.blockId, Number(r.count ?? 0));
    }
    const blockCommentCountMap = new Map<string, number>();
    for (const r of blockCommentCountRows) {
      blockCommentCountMap.set(r.blockId, Number(r.count ?? 0));
    }

    const previewsByChannel = new Map<string, BlockSummary[]>();
    if (previewResult) {
      for (const pr of previewResult.rows) {
        const list = previewsByChannel.get(pr.channel_id) ?? [];
        list.push({
          id: pr.id,
          authorId: pr.author_id,
          authorUsername: pr.author_username,
          authorFullName: pr.author_full_name,
          type: pr.type,
          origin: pr.origin,
          title: pr.title,
          descriptionMd: null,
          contentMd: pr.content_md,
          sourceUrl: pr.source_url,
          embedHtml: null,
          altText: null,
          localFilePath: pr.local_file_path,
          thumbFilePath: pr.thumb_file_path,
          mimeType: null,
          fileSizeBytes: null,
          width: null,
          height: null,
          linkedChannelId: null,
          linkedChannel: null,
          arenaBlockId: null,
          arenaSourceUrl: null,
          createdAt:
            pr.created_at instanceof Date
              ? pr.created_at.toISOString()
              : new Date(pr.created_at).toISOString(),
          updatedAt:
            pr.updated_at instanceof Date
              ? pr.updated_at.toISOString()
              : new Date(pr.updated_at).toISOString(),
        });
        previewsByChannel.set(pr.channel_id, list);
      }
    }

    const hydratedChannels: ChannelSummary[] = channelRows.map((ch) => ({
      id: ch.id,
      ownerId: ch.ownerId,
      ownerUsername: user.username,
      ownerFullName: user.fullName,
      isOwnChannel: viewerId !== null && ch.ownerId === viewerId,
      slug: ch.slug,
      title: ch.title,
      descriptionMd: ch.descriptionMd,
      visibility: ch.visibility,
      arenaChannelId: ch.arenaChannelId,
      arenaSlug: ch.arenaSlug,
      bridgeSyncMode: ch.bridgeSyncMode,
      lastSyncedAt: ch.lastSyncedAt ? ch.lastSyncedAt.toISOString() : null,
      createdAt: ch.createdAt.toISOString(),
      updatedAt: ch.updatedAt.toISOString(),
      blockCount: channelCountMap.get(ch.id) ?? 0,
      previewBlocks: previewsByChannel.get(ch.id) ?? [],
    }));

    const linkedMap = new Map<string, LinkedChannelSummary>();
    for (const lr of linkedRows) {
      linkedMap.set(lr.id, {
        id: lr.id,
        slug: lr.slug,
        title: lr.title,
        visibility: lr.visibility,
        ownerUsername: lr.ownerUsername,
        blockCount: channelCountMap.get(lr.id) ?? 0,
      });
    }

    const hydratedBlocks: BlockSummary[] = blockRows.map((row) => {
      const caps = computeBlockOwnershipAndCapabilities({
        authorId: row.block.authorId,
        origin: row.block.origin,
        arenaBlockId: row.block.arenaBlockId,
        blockType: row.block.type,
        viewerId,
      });
      return {
        id: row.block.id,
        authorId: row.block.authorId,
        authorUsername: user.username,
        authorFullName: user.fullName,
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
        createdAt: row.block.createdAt.toISOString(),
        updatedAt: row.block.updatedAt.toISOString(),
        connectionCount: blockConnCountMap.get(row.block.id) ?? 0,
        commentCount: blockCommentCountMap.get(row.block.id) ?? 0,
        ownership: caps.ownership,
        canEdit: caps.canEdit,
        canDelete: caps.canDelete,
        canShield: caps.canShield,
        canPushToArena: caps.canPushToArena,
      };
    });

    const hydratedCollectedBlocks: BlockSummary[] = dedupedCollectedRows.map(
      (row) => {
        const caps = computeBlockOwnershipAndCapabilities({
          authorId: row.block.authorId,
          origin: row.block.origin,
          arenaBlockId: row.block.arenaBlockId,
          blockType: row.block.type,
          viewerId,
        });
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
          mimeType: row.block.mimeType,
          fileSizeBytes: row.block.fileSizeBytes,
          width: row.block.width,
          height: row.block.height,
          linkedChannelId: row.block.linkedChannelId,
          linkedChannel: null,
          arenaBlockId: row.block.arenaBlockId,
          arenaSourceUrl: row.block.arenaSourceUrl,
          createdAt: row.block.createdAt.toISOString(),
          updatedAt: row.block.updatedAt.toISOString(),
          connectionCount: blockConnCountMap.get(row.block.id) ?? 0,
          commentCount: blockCommentCountMap.get(row.block.id) ?? 0,
          ownership: caps.ownership,
          canEdit: caps.canEdit,
          canDelete: caps.canDelete,
          canShield: caps.canShield,
          canPushToArena: caps.canPushToArena,
        };
      }
    );

    let finalChannels = hydratedChannels;
    let finalBlocks = hydratedBlocks;
    let finalChannelCount = hydratedChannels.length;
    let finalBlockCount = totalBlocks;
    let mergedArenaRemote = false;
    let channelsHasMore = false;
    let remoteBlocksHasMore = false;
    let ownerAvatarPath: string | null = user.avatarPath;
    let remoteBio: string | null = user.bio ?? null;
    let remoteAvatarUrl: string | null = null;
    let remoteArenaUrl: string | null = null;
    let remoteFollowerCount: number | undefined;
    let remoteFollowingCount: number | undefined;

    if (user.isLocalOwner) {
      const [localSocial, ownerCredRows] = await Promise.all([
        listLocalArenaSocialGraph({
          userId: user.id,
          relation: "following",
          page: 1,
          per: 1,
        }).catch(() => null),
        db
          .select({
            arenaUsername: arenaCredentials.arenaUsername,
            arenaUserId: arenaCredentials.arenaUserId,
          })
          .from(arenaCredentials)
          .where(eq(arenaCredentials.userId, user.id))
          .limit(1),
      ]);

      if (localSocial?.hasSnapshot) {
        remoteFollowingCount = localSocial.counts.following;
        remoteFollowerCount = localSocial.counts.followers;
      }

      const ownerCred = ownerCredRows[0] ?? null;
      if (ownerCred) {
        if (ownerCred.arenaUsername) {
          remoteArenaUrl = buildArenaUserUrl(ownerCred.arenaUsername);
        }

        const syncedAtMs = localSocial?.syncedAt
          ? Date.parse(localSocial.syncedAt)
          : Number.NaN;
        const snapshotStale =
          !localSocial?.hasSnapshot ||
          !Number.isFinite(syncedAtMs) ||
          Date.now() - syncedAtMs > OWNER_SOCIAL_STALE_MS;
        const needsOwnerRefresh =
          !localSocial?.hasSnapshot || !ownerAvatarPath || snapshotStale;

        if (needsOwnerRefresh) {
          let ownerTimer: ReturnType<typeof setTimeout> | null = null;
          try {
            const client = await createArenaV3ClientForUser(user.id, {
              mode: "interactive",
            });

            if (client.isAuthenticated) {
              const liveUser = await Promise.race([
                (ownerCred.arenaUsername
                  ? client.users.get(ownerCred.arenaUsername)
                  : client.me.get()
                ).catch(() => client.me.get()),
                new Promise<null>((resolve) => {
                  ownerTimer = setTimeout(
                    () => resolve(null),
                    OWNER_ARENA_ENRICH_TIMEOUT_MS
                  );
                }),
              ]);

              if (liveUser) {
                const liveCounts = (
                  liveUser as unknown as {
                    counts?: { following?: number; followers?: number };
                  }
                ).counts;
                if (typeof liveCounts?.following === "number") {
                  remoteFollowingCount = liveCounts.following;
                }
                if (typeof liveCounts?.followers === "number") {
                  remoteFollowerCount = liveCounts.followers;
                }

                const liveBio = extractArenaBio(
                  (liveUser as unknown as { bio?: unknown }).bio
                );
                if (liveBio) {
                  remoteBio = liveBio;
                }

                const liveAvatarUrl = extractArenaAvatarUrl(
                  (liveUser as unknown as { avatar?: unknown }).avatar
                );
                if (liveAvatarUrl) {
                  remoteAvatarUrl = liveAvatarUrl;
                }

                const liveSlug =
                  (liveUser as unknown as { slug?: string }).slug ||
                  ownerCred.arenaUsername ||
                  user.username;
                const liveName =
                  (liveUser as unknown as { name?: string }).name ??
                  user.fullName;
                const liveId =
                  (liveUser as unknown as { id?: number }).id ??
                  ownerCred.arenaUserId ??
                  user.arenaUserId;

                if (
                  (liveAvatarUrl && (!ownerAvatarPath || ownerAvatarPath.startsWith("http"))) ||
                  (liveBio && liveBio !== user.bio)
                ) {
                  const mirrored = await syncLocalUserWithArenaIdentity({
                    userId: user.id,
                    arenaUserId: liveId,
                    arenaUsername: liveSlug,
                    arenaFullName: liveName,
                    arenaAvatarUrl: liveAvatarUrl,
                    arenaBio: liveBio,
                  }).catch(() => null);
                  if (mirrored) {
                    ownerAvatarPath = mirrored.avatarPath;
                    if (mirrored.bio) {
                      remoteBio = mirrored.bio;
                    }
                  }
                }

                if (!localSocial?.hasSnapshot) {
                  let syncPromise = ownerSocialHydrationInFlight.get(user.id);
                  if (!syncPromise) {
                    syncPromise = syncArenaSocialGraph({
                      userId: user.id,
                      client,
                      targetRef: liveSlug,
                      targetArenaUsername: liveSlug,
                      maxPagesPerRelation: 6,
                    })
                      .then((res) => ({
                        followingCount: res.followingCount,
                        followersCount: res.followersCount,
                      }))
                      .catch(() => null)
                      .finally(() => {
                        ownerSocialHydrationInFlight.delete(user.id);
                      });
                    ownerSocialHydrationInFlight.set(user.id, syncPromise);
                  }

                  let socialTimer: ReturnType<typeof setTimeout> | null = null;
                  const hydratedCounts = await Promise.race([
                    syncPromise,
                    new Promise<null>((resolve) => {
                      socialTimer = setTimeout(
                        () => resolve(null),
                        OWNER_ARENA_ENRICH_TIMEOUT_MS
                      );
                    }),
                  ]);
                  if (socialTimer) clearTimeout(socialTimer);

                  if (hydratedCounts) {
                    if (remoteFollowingCount === undefined) {
                      remoteFollowingCount = hydratedCounts.followingCount;
                    }
                    if (remoteFollowerCount === undefined) {
                      remoteFollowerCount = hydratedCounts.followersCount;
                    }
                  }
                }
              }
            }
          } catch {
            // Keep local owner profile intact if Are.na is unreachable
          } finally {
            if (ownerTimer) clearTimeout(ownerTimer);
          }
        }
      }
    }

    // For non-owner synthetic/external profiles, enrich with live public Are.na channels & blocks
    // so users can browse the full Are.na profile in-app without leaving for /bridge.
    if (
      !user.isLocalOwner &&
      origin !== "local" &&
      user.username &&
      user.username !== "arena-external"
    ) {
      let mergeTimer: ReturnType<typeof setTimeout> | null = null;
      try {
        const remoteInspected = await Promise.race([
          inspectArenaTarget(`@${user.username}`, {
            page: channelsPage,
            per: 36,
            actorUserId: viewerId,
          }),
          new Promise<null>((resolve) => {
            mergeTimer = setTimeout(() => resolve(null), REMOTE_PROFILE_TIMEOUT_MS);
          }),
        ]);

        if (remoteInspected && remoteInspected.kind === "user" && remoteInspected.user) {
          mergedArenaRemote = true;
          channelsHasMore = Boolean(remoteInspected.meta?.hasMorePages);
          const remoteUser = remoteInspected.user;
          remoteBio = remoteUser.bioPlain || remoteUser.bioMd || null;
          remoteAvatarUrl = remoteUser.avatarUrl;
          remoteArenaUrl = remoteUser.arenaUrl;
          remoteFollowerCount = remoteUser.followerCount;
          remoteFollowingCount = remoteUser.followingCount;

          const existingArenaIds = new Set<number>(
            hydratedChannels
              .map((ch) => ch.arenaChannelId)
              .filter((id): id is number => typeof id === "number")
          );
          const existingSlugs = new Set<string>(
            hydratedChannels.map((ch) => ch.slug.toLowerCase())
          );
          const nowIso = new Date().toISOString();

          const extraRemoteChannels: ChannelSummary[] = remoteInspected.channels
            .filter(
              (ch) =>
                !existingArenaIds.has(ch.arenaChannelId) &&
                !existingSlugs.has(ch.slug.toLowerCase())
            )
            .map((ch): ChannelSummary => ({
              id: `arena-ch-${ch.arenaChannelId}`,
              ownerId: `arena-user-${remoteUser.arenaUserId}`,
              ownerUsername: ch.ownerSlug || remoteUser.slug,
              ownerFullName: ch.ownerName || remoteUser.name,
              isOwnChannel: false,
              slug: ch.slug,
              title: ch.title,
              descriptionMd: ch.descriptionMd,
              visibility: ch.visibility,
              arenaChannelId: ch.arenaChannelId,
              arenaSlug: ch.slug,
              bridgeSyncMode: "none",
              lastSyncedAt: null,
              createdAt: ch.createdAt || ch.updatedAt || nowIso,
              updatedAt: ch.updatedAt || nowIso,
              blockCount: ch.blockCount,
              previewBlocks: [],
            }))
            .filter((ch) => {
              if (
                (visibility === "open" ||
                  visibility === "closed" ||
                  visibility === "private") &&
                ch.visibility !== visibility
              ) {
                return false;
              }
              return true;
            });

          const [remotePreviewMap, remoteBlocksResult] = await Promise.all([
            tab !== "blocks" && extraRemoteChannels.length > 0
              ? hydrateRemoteChannelPreviews(extraRemoteChannels, {
                  actorUserId: viewerId,
                  maxChannels: 12,
                  perChannel: 3,
                  concurrency: 4,
                }).catch(() => new Map<string, BlockSummary[]>())
              : Promise.resolve(new Map<string, BlockSummary[]>()),
            tab === "blocks"
              ? inspectRemoteUserBlocks(remoteUser.slug, {
                  page: blocksPage,
                  per: blocksPer,
                  actorUserId: viewerId,
                }).catch(() => ({
                  blocks: [] as BlockSummary[],
                  totalCount: 0,
                  hasMorePages: false,
                }))
              : Promise.resolve({
                  blocks: [] as BlockSummary[],
                  totalCount: 0,
                  hasMorePages: false,
                }),
          ]);

          const hydratedExtraRemoteChannels = extraRemoteChannels.map((ch) => {
            const previews = remotePreviewMap.get(ch.id);
            return previews && previews.length > 0 ? { ...ch, previewBlocks: previews } : ch;
          });

          const baseChannels = channelsPage === 1 ? hydratedChannels : [];
          finalChannels = sortChannels(
            [...baseChannels, ...hydratedExtraRemoteChannels],
            sort
          );
          finalChannelCount = Math.max(
            remoteUser.channelCount,
            hydratedChannels.length + hydratedExtraRemoteChannels.length
          );

          if (tab === "blocks") {
            remoteBlocksHasMore = remoteBlocksResult.hasMorePages;
            const localArenaBlockIds = new Set<number>(
              hydratedBlocks
                .map((b) => b.arenaBlockId)
                .filter((id): id is number => typeof id === "number")
            );
            const dedupedRemoteBlocks = remoteBlocksResult.blocks.filter(
              (b) => typeof b.arenaBlockId !== "number" || !localArenaBlockIds.has(b.arenaBlockId)
            );
            finalBlocks =
              blocksPage === 1
                ? [...hydratedBlocks, ...dedupedRemoteBlocks]
                : dedupedRemoteBlocks;
            finalBlockCount = Math.max(
              totalBlocks,
              remoteBlocksResult.totalCount,
              hydratedBlocks.length + dedupedRemoteBlocks.length
            );
          }
        }
      } catch {
        // Keep local profile intact if Are.na is offline or rate-limited
      } finally {
        if (mergeTimer) clearTimeout(mergeTimer);
      }
    }

    const payload: ProfileResponse = {
      source: "local",
      ...(mergedArenaRemote ? { mergedArenaRemote: true } : {}),
      channelsPage,
      channelsHasMore,
      remoteBlocksHasMore,
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        avatarPath: ownerAvatarPath,
        ...(remoteAvatarUrl ? { avatarUrl: remoteAvatarUrl } : {}),
        ...(remoteBio ? { bio: remoteBio } : {}),
        ...(remoteArenaUrl ? { arenaUrl: remoteArenaUrl } : {}),
        ...(remoteFollowerCount !== undefined ? { followerCount: remoteFollowerCount } : {}),
        ...(remoteFollowingCount !== undefined ? { followingCount: remoteFollowingCount } : {}),
        isLocalOwner: user.isLocalOwner,
        createdAt: user.createdAt.toISOString(),
      },
      channels: finalChannels,
      blocks: finalBlocks,
      collectedBlocks: hydratedCollectedBlocks,
      counts: {
        channels: finalChannelCount,
        blocks: finalBlockCount,
        collectedBlocks: totalCollectedBlocks,
      },
      blocksPage,
      blocksPer,
    };

    return NextResponse.json(payload);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
