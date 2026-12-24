import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { blocks, channels, comments, connections, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import {
  getOptionalSession,
  visibleBlockSql,
  visibleChannelSql,
} from "@/lib/auth";
import { computeCanonicalBlockConnectionCount } from "@/lib/count-utils";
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
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TRIGRAM_NEGATIVE_TTL_MS = 60_000;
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

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const { q, type, origin, limit } = parseSearchParams(searchParams);

    if (isDemoModeEnabled()) {
      const demoResults = await searchDemoVault({
        query: q,
        type,
        origin,
        limit,
      });
      return NextResponse.json(demoResults);
    }

    await ensureDbAndOwner();
    const [session, trigramEnabled] = await Promise.all([
      getOptionalSession(request),
      hasPgTrgmExtension(),
    ]);
    const viewerId = session?.user.id ?? null;
    const likePattern = q ? buildContainsLikePattern(q) : "";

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

    // 2. Prepare Blocks query (search_tsv GIN + raw-column pg_trgm % / ILIKE so gin_trgm_ops engages)
    const blockConditions: SQL[] = [visibleBlockSql(viewerId)];

    if (type !== "All") {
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

    const blockPromise = db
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
      .limit(limit);

    const blockTotalPromise = db
      .select({ count: sql<number>`count(*)::int` })
      .from(blocks)
      .where(blockWhere);

    // 3. Prepare Comments query (joined to parent block so Type, Origin & visibility filters apply)
    const commentConditions: SQL[] = [visibleBlockSql(viewerId)];

    if (type !== "All") {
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

    const commentPromise = db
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
      .limit(limit);

    const commentTotalPromise = db
      .select({ count: sql<number>`count(*)::int` })
      .from(comments)
      .innerJoin(blocks, eq(comments.blockId, blocks.id))
      .where(commentWhere);

    // Execute all primary search queries and true total counts concurrently
    const [
      channelRows,
      blockRows,
      commentRows,
      channelTotalRows,
      blockTotalRows,
      commentTotalRows,
    ] = await Promise.all([
      channelPromise,
      blockPromise,
      commentPromise,
      channelTotalPromise,
      blockTotalPromise,
      commentTotalPromise,
    ]);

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
      channelCountRows,
      blockConnCountRows,
      blockRemoteConnCountRows,
      blockCommentCountRows,
      linkedRows,
    ] = await Promise.all([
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
      channels: matchedChannels,
      blocks: matchedBlocks,
      comments: matchedComments,
      counts: {
        channels: totalChannels,
        blocks: totalBlocks,
        comments: totalComments,
        total: totalChannels + totalBlocks + totalComments,
      },
    };

    return NextResponse.json(payload);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
