import { NextRequest, NextResponse } from "next/server";
import type { User as ArenaUser } from "@aredotna/sdk";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { blocks, channels, comments, connections, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import {
  createArenaV3Client,
  createArenaV3ClientForUser,
} from "@/lib/arena-v3-client";
import {
  getOptionalSession,
  visibleBlockSql,
  visibleChannelSql,
} from "@/lib/auth";
import { computeCanonicalBlockConnectionCount } from "@/lib/count-utils";
import { getDemoArenaResolvedToken } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { searchDemoVault } from "@/lib/demo-store";
import {
  buildContainsLikePattern,
  parseSearchParams,
} from "@/lib/search-query";
import { BLOCK_SUMMARY_COLUMNS } from "@/lib/serializers";
import type {
  BlockSummary,
  ChannelSummary,
  LinkedChannelSummary,
  SearchCommentResult,
  SearchResponse,
  SearchUserResult,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TRIGRAM_NEGATIVE_TTL_MS = 60_000;
const REMOTE_USER_SEARCH_TIMEOUT_MS = 2_500;
let cachedTrigramSupport: { supported: boolean; checkedAt: number } | null = null;

async function hasPgTrgmExtension(): Promise<boolean> {
  if (cachedTrigramSupport !== null) {
    if (
      cachedTrigramSupport.supported ||
      Date.now() - cachedTrigramSupport.checkedAt < TRIGRAM_NEGATIVE_TTL_MS
    ) {
      return cachedTrigramSupport.supported;
    }
  }
  try {
    const result = await db.execute<{ installed: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') AS installed`
    );
    const installed = Boolean(result.rows[0]?.installed);
    cachedTrigramSupport = { supported: installed, checkedAt: Date.now() };
    return installed;
  } catch {
    cachedTrigramSupport = { supported: false, checkedAt: Date.now() };
    return false;
  }
}

function toRemoteSearchUser(user: ArenaUser): SearchUserResult | null {
  const slug = (user.slug || String(user.id || "")).trim();
  if (!slug) return null;
  const avatarUrl =
    typeof user.avatar === "string" && /^https?:\/\//i.test(user.avatar)
      ? user.avatar
      : null;
  const bio = user.bio?.plain?.trim() || user.bio?.markdown?.trim() || null;

  return {
    id: `arena-user:${user.id}`,
    username: slug,
    fullName: user.name?.trim() || null,
    avatarPath: null,
    avatarUrl,
    bio,
    source: "arena_remote",
    arenaUserId: typeof user.id === "number" ? user.id : null,
    channelCount:
      typeof user.counts?.channels === "number" ? user.counts.channels : null,
    blockCount: null,
    followerCount:
      typeof user.counts?.followers === "number" ? user.counts.followers : null,
  };
}

function deriveDirectUserSlugCandidate(rawQuery: string): string | null {
  const stripped = rawQuery.trim().replace(/^@+/, "");
  if (!stripped) return null;
  if (/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(stripped)) {
    return stripped.toLowerCase();
  }
  const slugified = stripped
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slugified.length >= 2 && slugified.length <= 64) {
    return slugified;
  }
  return null;
}

async function searchRemoteArenaUsers(params: {
  query: string;
  viewerId: string | null;
  limit: number;
  isDemo: boolean;
}): Promise<{ users: SearchUserResult[]; restricted: boolean }> {
  const normalizedQuery = params.query.trim().replace(/^@+/, "");
  if (!normalizedQuery) {
    return { users: [], restricted: false };
  }

  try {
    const client = params.isDemo
      ? createArenaV3Client({
          resolved: getDemoArenaResolvedToken(),
          mode: "interactive",
          maxRetries: 0,
          timeoutMs: REMOTE_USER_SEARCH_TIMEOUT_MS,
        })
      : await createArenaV3ClientForUser(params.viewerId, {
          mode: "interactive",
          maxRetries: 0,
          timeoutMs: REMOTE_USER_SEARCH_TIMEOUT_MS,
        });

    const per = Math.min(Math.max(params.limit, 6), 12);
    const searchRes = await client.search.querySafe({
      query: normalizedQuery,
      type: ["User"],
      per,
    });

    const remoteUsers: SearchUserResult[] = [];
    if (!searchRes.restricted) {
      for (const item of searchRes.data) {
        if (item.type === "User") {
          const normalized = toRemoteSearchUser(item);
          if (normalized) remoteUsers.push(normalized);
        }
      }
    }

    // Fallback: direct handle lookup resolves exact Are.na users even when full-text search is restricted (HTTP 403)
    if (searchRes.restricted || remoteUsers.length === 0) {
      const candidateSlug = deriveDirectUserSlugCandidate(normalizedQuery);
      if (candidateSlug) {
        try {
          const directUser = await client.users.get(candidateSlug);
          const normalized = toRemoteSearchUser(directUser);
          if (normalized) {
            remoteUsers.push(normalized);
          }
        } catch {
          // 404 or transient timeout -> ignore gracefully
        }
      }
    }

    return {
      users: remoteUsers,
      restricted: searchRes.restricted,
    };
  } catch {
    return { users: [], restricted: false };
  }
}

function mergeSearchUsers(
  localUsers: SearchUserResult[],
  remoteUsers: SearchUserResult[],
  limit: number
): SearchUserResult[] {
  const merged: SearchUserResult[] = [];
  const byUsername = new Map<string, number>();
  const byArenaId = new Map<number, number>();

  for (const user of localUsers) {
    const key = user.username.trim().toLowerCase();
    if (!key) continue;
    if (byUsername.has(key)) continue;
    const idx = merged.length;
    merged.push({ ...user });
    byUsername.set(key, idx);
    if (typeof user.arenaUserId === "number") {
      byArenaId.set(user.arenaUserId, idx);
    }
  }

  for (const remote of remoteUsers) {
    const key = remote.username.trim().toLowerCase();
    if (!key) continue;
    const existingIdx =
      (typeof remote.arenaUserId === "number"
        ? byArenaId.get(remote.arenaUserId)
        : undefined) ?? byUsername.get(key);

    if (existingIdx !== undefined) {
      const existing = merged[existingIdx];
      merged[existingIdx] = {
        ...existing,
        fullName: existing.fullName || remote.fullName,
        avatarUrl: existing.avatarUrl || remote.avatarUrl || null,
        bio: existing.bio || remote.bio || null,
        arenaUserId: existing.arenaUserId ?? remote.arenaUserId ?? null,
        channelCount: existing.channelCount ?? remote.channelCount ?? null,
        followerCount: existing.followerCount ?? remote.followerCount ?? null,
      };
      continue;
    }

    const idx = merged.length;
    merged.push(remote);
    byUsername.set(key, idx);
    if (typeof remote.arenaUserId === "number") {
      byArenaId.set(remote.arenaUserId, idx);
    }
  }

  return merged.slice(0, limit);
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const { q, type, origin, limit } = parseSearchParams(searchParams);

    const shouldQueryUsers = type === "All" || type === "User";
    const shouldQueryRemoteUsers =
      shouldQueryUsers && origin !== "local" && Boolean(q.trim());

    if (isDemoModeEnabled()) {
      const [demoResults, remoteResult] = await Promise.all([
        searchDemoVault({
          query: q,
          type,
          origin,
          limit,
        }),
        shouldQueryRemoteUsers
          ? searchRemoteArenaUsers({
              query: q,
              viewerId: null,
              limit,
              isDemo: true,
            })
          : Promise.resolve({ users: [], restricted: false }),
      ]);

      const mergedUsers = shouldQueryUsers
        ? mergeSearchUsers(demoResults.users, remoteResult.users, limit)
        : [];
      const totalUsers = Math.max(demoResults.counts.users, mergedUsers.length);

      return NextResponse.json({
        ...demoResults,
        users: mergedUsers,
        remoteUsersRestricted: remoteResult.restricted || undefined,
        counts: {
          ...demoResults.counts,
          users: totalUsers,
          total:
            totalUsers +
            demoResults.counts.channels +
            demoResults.counts.blocks +
            demoResults.counts.comments,
        },
      } satisfies SearchResponse);
    }

    await ensureDbAndOwner();
    const [session, trigramEnabled] = await Promise.all([
      getOptionalSession(request),
      hasPgTrgmExtension(),
    ]);
    const viewerId = session?.user.id ?? null;
    const likePattern = q ? buildContainsLikePattern(q) : "";

    // 0. Prepare Local Users query & Remote Are.na Users query (when type is All or User)
    const userQueryCore = q.replace(/^@+/, "").trim();
    const userLikePattern = userQueryCore
      ? buildContainsLikePattern(userQueryCore)
      : likePattern;

    const userConditions: SQL[] = [];
    if (shouldQueryUsers) {
      if (origin === "local") {
        userConditions.push(isNull(users.arenaUserId));
      } else if (origin === "arena_bridged") {
        userConditions.push(isNotNull(users.arenaUserId));
      }

      if (userQueryCore) {
        const userMatchClauses: SQL[] = [
          sql`${users.username} ILIKE ${userLikePattern} ESCAPE '\\'`,
          sql`${users.fullName} ILIKE ${userLikePattern} ESCAPE '\\'`,
          sql`${users.bio} ILIKE ${userLikePattern} ESCAPE '\\'`,
        ];

        if (trigramEnabled) {
          userMatchClauses.push(
            sql`${users.username} % ${userQueryCore}`,
            sql`coalesce(${users.fullName}, '') % ${userQueryCore}`
          );
        }

        const combinedUserMatch = or(...userMatchClauses);
        if (combinedUserMatch) {
          userConditions.push(combinedUserMatch);
        }
      }
    }

    const userWhere =
      userConditions.length > 0 ? and(...userConditions) : undefined;

    const userRankSql = userQueryCore
      ? trigramEnabled
        ? sql<number>`(
            CASE WHEN lower(${users.username}) = lower(${userQueryCore}) THEN 5.0
                 WHEN ${users.username} ILIKE ${`${userQueryCore.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_")}%`} ESCAPE '\\' THEN 2.0
                 ELSE 0.0 END +
            greatest(
              similarity(${users.username}, ${userQueryCore}),
              similarity(coalesce(${users.fullName}, ''), ${userQueryCore})
            )
          )`
        : sql<number>`(
            CASE WHEN lower(${users.username}) = lower(${userQueryCore}) THEN 3
                 WHEN ${users.username} ILIKE ${`${userQueryCore.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_")}%`} ESCAPE '\\' THEN 2
                 ELSE 1 END
          )`
      : null;

    const localUsersPromise = shouldQueryUsers
      ? db
          .select({
            id: users.id,
            username: users.username,
            fullName: users.fullName,
            avatarPath: users.avatarPath,
            bio: users.bio,
            arenaUserId: users.arenaUserId,
          })
          .from(users)
          .where(userWhere)
          .orderBy(
            ...(userRankSql
              ? [desc(userRankSql), desc(users.createdAt)]
              : [desc(users.createdAt)])
          )
          .limit(limit)
      : Promise.resolve([]);

    const localUsersTotalPromise = shouldQueryUsers
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(users)
          .where(userWhere)
      : Promise.resolve([{ count: 0 }]);

    const remoteUsersPromise = shouldQueryRemoteUsers
      ? searchRemoteArenaUsers({
          query: q,
          viewerId,
          limit,
          isDemo: false,
        })
      : Promise.resolve({ users: [], restricted: false });

    // 1. Prepare Channels query & true total count (when type is All or Channel)
    const shouldQueryChannels = type === "All" || type === "Channel";
    const channelConditions: SQL[] = [visibleChannelSql(viewerId)];
    if (shouldQueryChannels) {
      if (origin === "local") {
        channelConditions.push(isNull(channels.arenaChannelId));
      } else if (origin === "arena_bridged") {
        channelConditions.push(isNotNull(channels.arenaChannelId));
      }

      if (q) {
        const channelMatchClauses: SQL[] = [
          sql`(setweight(to_tsvector('english', coalesce(${channels.title}, '')), 'A') || setweight(to_tsvector('english', coalesce(${channels.descriptionMd}, '')), 'B')) @@ websearch_to_tsquery('english', ${q})`,
          sql`${channels.title} ILIKE ${likePattern} ESCAPE '\\'`,
          sql`${channels.slug} ILIKE ${likePattern} ESCAPE '\\'`,
          sql`${channels.descriptionMd} ILIKE ${likePattern} ESCAPE '\\'`,
        ];

        if (trigramEnabled) {
          channelMatchClauses.push(
            sql`${channels.title} % ${q}`,
            sql`${channels.slug} % ${q}`
          );
        }

        const combinedChannelMatch = or(...channelMatchClauses);
        if (combinedChannelMatch) {
          channelConditions.push(combinedChannelMatch);
        }
      }
    }

    const channelWhere =
      channelConditions.length > 0 ? and(...channelConditions) : undefined;

    const channelRankSql = q
      ? trigramEnabled
        ? sql<number>`(
            ts_rank_cd(
              setweight(to_tsvector('english', coalesce(${channels.title}, '')), 'A') ||
              setweight(to_tsvector('english', coalesce(${channels.descriptionMd}, '')), 'B'),
              websearch_to_tsquery('english', ${q})
            ) * 2.0 +
            greatest(similarity(${channels.title}, ${q}), similarity(${channels.slug}, ${q}))
          )`
        : sql<number>`ts_rank_cd(
            setweight(to_tsvector('english', coalesce(${channels.title}, '')), 'A') ||
            setweight(to_tsvector('english', coalesce(${channels.descriptionMd}, '')), 'B'),
            websearch_to_tsquery('english', ${q})
          )`
      : null;

    const channelPromise = shouldQueryChannels
      ? db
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
            lastSyncedAt: channels.lastSyncedAt,
            createdAt: channels.createdAt,
            updatedAt: channels.updatedAt,
          })
          .from(channels)
          .innerJoin(users, eq(channels.ownerId, users.id))
          .where(channelWhere)
          .orderBy(
            ...(channelRankSql
              ? [desc(channelRankSql), desc(channels.updatedAt)]
              : [desc(channels.updatedAt)])
          )
          .limit(limit)
      : Promise.resolve([]);

    const channelTotalPromise = shouldQueryChannels
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(channels)
          .where(channelWhere)
      : Promise.resolve([{ count: 0 }]);

    // 2. Prepare Blocks query (skipped when filtering specifically by User)
    const shouldQueryBlocks = type !== "User";
    const blockConditions: SQL[] = [visibleBlockSql(viewerId)];

    if (shouldQueryBlocks && type !== "All") {
      blockConditions.push(eq(blocks.type, type));
    }

    if (origin !== "All") {
      blockConditions.push(eq(blocks.origin, origin));
    }

    if (q) {
      const blockMatchClauses: SQL[] = [
        sql`${blocks.searchTsv} @@ websearch_to_tsquery('english', ${q})`,
        sql`${blocks.title} ILIKE ${likePattern} ESCAPE '\\'`,
        sql`${blocks.descriptionMd} ILIKE ${likePattern} ESCAPE '\\'`,
        sql`${blocks.contentMd} ILIKE ${likePattern} ESCAPE '\\'`,
        sql`${blocks.altText} ILIKE ${likePattern} ESCAPE '\\'`,
        sql`${blocks.sourceUrl} ILIKE ${likePattern} ESCAPE '\\'`,
      ];

      if (trigramEnabled) {
        blockMatchClauses.push(
          sql`${blocks.title} % ${q}`,
          sql`${blocks.descriptionMd} % ${q}`
        );
      }

      const combinedBlockMatch = or(...blockMatchClauses);
      if (combinedBlockMatch) {
        blockConditions.push(combinedBlockMatch);
      }
    }

    const blockRankSql = q
      ? trigramEnabled
        ? sql<number>`(
            ts_rank_cd(${blocks.searchTsv}, websearch_to_tsquery('english', ${q})) * 2.0 +
            similarity(coalesce(${blocks.title}, ''), ${q})
          )`
        : sql<number>`ts_rank_cd(${blocks.searchTsv}, websearch_to_tsquery('english', ${q}))`
      : null;

    const blockWhere =
      blockConditions.length > 0 ? and(...blockConditions) : undefined;

    const blockPromise = shouldQueryBlocks
      ? db
          .select({
            block: BLOCK_SUMMARY_COLUMNS,
            authorUsername: users.username,
            authorFullName: users.fullName,
          })
          .from(blocks)
          .innerJoin(users, eq(blocks.authorId, users.id))
          .where(blockWhere)
          .orderBy(
            ...(blockRankSql
              ? [desc(blockRankSql), desc(blocks.createdAt)]
              : [desc(blocks.createdAt)])
          )
          .limit(limit)
      : Promise.resolve([]);

    const blockTotalPromise = shouldQueryBlocks
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(blocks)
          .where(blockWhere)
      : Promise.resolve([{ count: 0 }]);

    // 3. Prepare Comments query (skipped when filtering specifically by User)
    const shouldQueryComments = type !== "User";
    const commentConditions: SQL[] = [visibleBlockSql(viewerId)];

    if (shouldQueryComments && type !== "All") {
      commentConditions.push(eq(blocks.type, type));
    }

    if (origin !== "All") {
      commentConditions.push(eq(blocks.origin, origin));
    }

    if (q) {
      const commentMatchClauses: SQL[] = [
        sql`to_tsvector('english', ${comments.bodyMd}) @@ websearch_to_tsquery('english', ${q})`,
        sql`${comments.bodyMd} ILIKE ${likePattern} ESCAPE '\\'`,
      ];

      if (trigramEnabled) {
        commentMatchClauses.push(sql`${comments.bodyMd} % ${q}`);
      }

      const combinedCommentMatch = or(...commentMatchClauses);
      if (combinedCommentMatch) {
        commentConditions.push(combinedCommentMatch);
      }
    }

    const commentRankSql = q
      ? trigramEnabled
        ? sql<number>`(
            ts_rank_cd(to_tsvector('english', ${comments.bodyMd}), websearch_to_tsquery('english', ${q})) * 2.0 +
            similarity(${comments.bodyMd}, ${q})
          )`
        : sql<number>`ts_rank_cd(to_tsvector('english', ${comments.bodyMd}), websearch_to_tsquery('english', ${q}))`
      : null;

    const commentWhere =
      commentConditions.length > 0 ? and(...commentConditions) : undefined;

    const commentPromise = shouldQueryComments
      ? db
          .select({
            id: comments.id,
            blockId: comments.blockId,
            blockTitle: blocks.title,
            blockType: blocks.type,
            blockOrigin: blocks.origin,
            authorId: comments.authorId,
            authorUsername: users.username,
            authorFullName: users.fullName,
            bodyMd: comments.bodyMd,
            createdAt: comments.createdAt,
          })
          .from(comments)
          .innerJoin(blocks, eq(comments.blockId, blocks.id))
          .innerJoin(users, eq(comments.authorId, users.id))
          .where(commentWhere)
          .orderBy(
            ...(commentRankSql
              ? [desc(commentRankSql), desc(comments.createdAt)]
              : [desc(comments.createdAt)])
          )
          .limit(limit)
      : Promise.resolve([]);

    const commentTotalPromise = shouldQueryComments
      ? db
          .select({ count: sql<number>`count(*)::int` })
          .from(comments)
          .innerJoin(blocks, eq(comments.blockId, blocks.id))
          .where(commentWhere)
      : Promise.resolve([{ count: 0 }]);

    // Execute all primary search queries and true total counts concurrently
    const [
      localUserRows,
      localUserTotalRows,
      remoteUserResult,
      channelRows,
      blockRows,
      commentRows,
      channelTotalRows,
      blockTotalRows,
      commentTotalRows,
    ] = await Promise.all([
      localUsersPromise,
      localUsersTotalPromise,
      remoteUsersPromise,
      channelPromise,
      blockPromise,
      commentPromise,
      channelTotalPromise,
      blockTotalPromise,
      commentTotalPromise,
    ]);

    const localUserIds = Array.from(new Set(localUserRows.map((u) => u.id)));
    const blockIds = Array.from(new Set(blockRows.map((r) => r.block.id)));
    const linkedChannelIds = Array.from(
      new Set(
        blockRows
          .map((r) => r.block.linkedChannelId)
          .filter((id): id is string => Boolean(id))
      )
    );
    const allChannelIdsForCount = Array.from(
      new Set([...channelRows.map((c) => c.id), ...linkedChannelIds])
    );

    const [
      userChannelCountRows,
      userBlockCountRows,
      channelCountRows,
      blockConnCountRows,
      blockRemoteConnCountRows,
      blockCommentCountRows,
      linkedRows,
    ] = await Promise.all([
      localUserIds.length > 0
        ? db
            .select({
              ownerId: channels.ownerId,
              count: sql<number>`count(*)::int`,
            })
            .from(channels)
            .where(
              and(
                inArray(channels.ownerId, localUserIds),
                visibleChannelSql(viewerId)
              )
            )
            .groupBy(channels.ownerId)
        : Promise.resolve([]),
      localUserIds.length > 0
        ? db
            .select({
              authorId: blocks.authorId,
              count: sql<number>`count(*)::int`,
            })
            .from(blocks)
            .where(
              and(
                inArray(blocks.authorId, localUserIds),
                visibleBlockSql(viewerId)
              )
            )
            .groupBy(blocks.authorId)
        : Promise.resolve([]),
      allChannelIdsForCount.length > 0
        ? db
            .select({
              channelId: connections.channelId,
              count: sql<number>`count(*)::int`,
            })
            .from(connections)
            .where(inArray(connections.channelId, allChannelIdsForCount))
            .groupBy(connections.channelId)
        : Promise.resolve([]),
      blockIds.length > 0
        ? db
            .select({
              blockId: connections.blockId,
              count: sql<number>`count(*)::int`,
            })
            .from(connections)
            .innerJoin(channels, eq(connections.channelId, channels.id))
            .where(
              and(
                inArray(connections.blockId, blockIds),
                visibleChannelSql(viewerId)
              )
            )
            .groupBy(connections.blockId)
        : Promise.resolve([]),
      blockIds.length > 0
        ? db
            .select({
              blockId: blocks.id,
              remoteCount: sql<number>`CASE WHEN jsonb_typeof(${blocks.arenaSnapshotJson}->'remoteConnections') = 'array' THEN jsonb_array_length(${blocks.arenaSnapshotJson}->'remoteConnections') ELSE 0 END`,
            })
            .from(blocks)
            .where(inArray(blocks.id, blockIds))
        : Promise.resolve([]),
      blockIds.length > 0
        ? db
            .select({
              blockId: comments.blockId,
              count: sql<number>`count(*)::int`,
            })
            .from(comments)
            .where(inArray(comments.blockId, blockIds))
            .groupBy(comments.blockId)
        : Promise.resolve([]),
      linkedChannelIds.length > 0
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
              and(
                inArray(channels.id, linkedChannelIds),
                visibleChannelSql(viewerId)
              )
            )
        : Promise.resolve([]),
    ]);

    const userChannelCountMap = new Map(
      userChannelCountRows.map((r) => [r.ownerId, Number(r.count ?? 0)])
    );
    const userBlockCountMap = new Map(
      userBlockCountRows.map((r) => [r.authorId, Number(r.count ?? 0)])
    );
    const channelCountMap = new Map(
      channelCountRows.map((r) => [r.channelId, Number(r.count ?? 0)])
    );
    const localBlockConnCountMap = new Map(
      blockConnCountRows.map((r) => [r.blockId, Number(r.count ?? 0)])
    );
    const remoteBlockConnCountMap = new Map(
      blockRemoteConnCountRows.map((r) => [r.blockId, Number(r.remoteCount ?? 0)])
    );
    const blockConnCountMap = new Map<string, number>();
    for (const blockId of blockIds) {
      blockConnCountMap.set(
        blockId,
        computeCanonicalBlockConnectionCount({
          localVisibleCount: localBlockConnCountMap.get(blockId) ?? 0,
          remoteConnectionCount: remoteBlockConnCountMap.get(blockId) ?? 0,
        })
      );
    }
    const blockCommentCountMap = new Map(
      blockCommentCountRows.map((r) => [r.blockId, Number(r.count ?? 0)])
    );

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

    const matchedLocalUsers: SearchUserResult[] = localUserRows.map((row) => ({
      id: row.id,
      username: row.username,
      fullName: row.fullName,
      avatarPath: row.avatarPath,
      avatarUrl: null,
      bio: row.bio,
      source: "local",
      arenaUserId: row.arenaUserId,
      channelCount: userChannelCountMap.get(row.id) ?? 0,
      blockCount: userBlockCountMap.get(row.id) ?? 0,
      followerCount: null,
    }));

    const matchedUsers = shouldQueryUsers
      ? mergeSearchUsers(matchedLocalUsers, remoteUserResult.users, limit)
      : [];

    const matchedChannels: ChannelSummary[] = channelRows.map((row) => ({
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
      lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      blockCount: channelCountMap.get(row.id) ?? 0,
    }));

    const matchedBlocks: BlockSummary[] = blockRows.map((row) => ({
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
      remoteChannels: [],
      createdAt: row.block.createdAt.toISOString(),
      updatedAt: row.block.updatedAt.toISOString(),
      connectionCount: blockConnCountMap.get(row.block.id) ?? 0,
      commentCount: blockCommentCountMap.get(row.block.id) ?? 0,
    }));

    const matchedComments: SearchCommentResult[] = commentRows.map((row) => ({
      id: row.id,
      blockId: row.blockId,
      blockTitle: row.blockTitle,
      blockType: row.blockType,
      blockOrigin: row.blockOrigin,
      authorId: row.authorId,
      authorUsername: row.authorUsername,
      authorFullName: row.authorFullName,
      bodyMd: row.bodyMd,
      createdAt: row.createdAt.toISOString(),
    }));

    const remoteOnlyUserCount = Math.max(
      0,
      matchedUsers.length - matchedLocalUsers.length
    );
    const totalUsers = shouldQueryUsers
      ? Math.max(
          Number(localUserTotalRows[0]?.count ?? 0) + remoteOnlyUserCount,
          matchedUsers.length
        )
      : 0;
    const totalChannels = Math.max(
      Number(channelTotalRows[0]?.count ?? 0),
      matchedChannels.length
    );
    const totalBlocks = Math.max(
      Number(blockTotalRows[0]?.count ?? 0),
      matchedBlocks.length
    );
    const totalComments = Math.max(
      Number(commentTotalRows[0]?.count ?? 0),
      matchedComments.length
    );

    const payload: SearchResponse = {
      query: q,
      type,
      origin,
      trigramEnabled,
      users: matchedUsers,
      remoteUsersRestricted: remoteUserResult.restricted || undefined,
      channels: matchedChannels,
      blocks: matchedBlocks,
      comments: matchedComments,
      counts: {
        users: totalUsers,
        channels: totalChannels,
        blocks: totalBlocks,
        comments: totalComments,
        total: totalUsers + totalChannels + totalBlocks + totalComments,
      },
    };

    return NextResponse.json(payload);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
