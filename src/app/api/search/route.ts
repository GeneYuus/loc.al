import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { blocks, channels, comments, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { extractRemoteChannelsFromSnapshot } from "@/lib/arena-bridge-parser";
import {
  getOptionalSession,
  visibleBlockSql,
  visibleChannelSql,
} from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { searchDemoVault } from "@/lib/demo-store";
import {
  buildContainsLikePattern,
  parseSearchParams,
} from "@/lib/search-query";
import type {
  BlockSummary,
  ChannelSummary,
  LinkedChannelSummary,
  SearchCommentResult,
  SearchResponse,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let cachedTrigramSupport: boolean | null = null;

async function hasPgTrgmExtension(): Promise<boolean> {
  if (cachedTrigramSupport !== null) {
    return cachedTrigramSupport;
  }
  try {
    const result = await db.execute<{ installed: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') AS installed`
    );
    const first = result.rows[0];
    cachedTrigramSupport = Boolean(first?.installed);
  } catch {
    cachedTrigramSupport = false;
  }
  return cachedTrigramSupport;
}

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const { q, type, origin, limit } = parseSearchParams(searchParams);

    if (isDemoModeEnabled()) {
      const demoResults = await searchDemoVault({ query: q, type, origin });
      return NextResponse.json(demoResults);
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;
    const trigramEnabled = await hasPgTrgmExtension();
    const likePattern = q ? buildContainsLikePattern(q) : "";

    // 1. Search Channels (when type is All or Channel)
    const shouldQueryChannels = type === "All" || type === "Channel";
    let matchedChannels: ChannelSummary[] = [];

    if (shouldQueryChannels) {
      const channelConditions: SQL[] = [visibleChannelSql(viewerId)];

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
          sql`coalesce(${channels.descriptionMd}, '') ILIKE ${likePattern} ESCAPE '\\'`,
        ];

        if (trigramEnabled) {
          channelMatchClauses.push(
            sql`similarity(${channels.title}, ${q}) >= 0.22`,
            sql`similarity(${channels.slug}, ${q}) >= 0.22`
          );
        }

        const combinedChannelMatch = or(...channelMatchClauses);
        if (combinedChannelMatch) {
          channelConditions.push(combinedChannelMatch);
        }
      }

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
        : sql<number>`0`;

      const channelRows = await db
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
          blockCount: sql<number>`coalesce((select count(*)::int from connections c where c.channel_id = ${channels.id}), 0)`,
          rank: channelRankSql,
        })
        .from(channels)
        .innerJoin(users, eq(channels.ownerId, users.id))
        .where(
          channelConditions.length > 0 ? and(...channelConditions) : undefined
        )
        .orderBy(desc(channelRankSql), desc(channels.updatedAt))
        .limit(limit);

      matchedChannels = channelRows.map((row) => ({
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
        blockCount: Number(row.blockCount ?? 0),
      }));
    }

    // 2. Search Blocks (search_tsv GIN + pg_trgm similarity + escaped ILIKE)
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
        sql`coalesce(${blocks.title}, '') ILIKE ${likePattern} ESCAPE '\\'`,
        sql`coalesce(${blocks.descriptionMd}, '') ILIKE ${likePattern} ESCAPE '\\'`,
        sql`coalesce(${blocks.contentMd}, '') ILIKE ${likePattern} ESCAPE '\\'`,
        sql`coalesce(${blocks.altText}, '') ILIKE ${likePattern} ESCAPE '\\'`,
        sql`coalesce(${blocks.sourceUrl}, '') ILIKE ${likePattern} ESCAPE '\\'`,
      ];

      if (trigramEnabled) {
        blockMatchClauses.push(
          sql`similarity(coalesce(${blocks.title}, ''), ${q}) >= 0.22`,
          sql`similarity(coalesce(${blocks.descriptionMd}, ''), ${q}) >= 0.22`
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
      : sql<number>`0`;

    const blockRows = await db
      .select({
        block: blocks,
        authorUsername: users.username,
        authorFullName: users.fullName,
        connectionCount: sql<number>`coalesce((select count(*)::int from connections c where c.block_id = ${blocks.id}), 0)`,
        commentCount: sql<number>`coalesce((select count(*)::int from comments cm where cm.block_id = ${blocks.id}), 0)`,
        rank: blockRankSql,
      })
      .from(blocks)
      .innerJoin(users, eq(blocks.authorId, users.id))
      .where(blockConditions.length > 0 ? and(...blockConditions) : undefined)
      .orderBy(desc(blockRankSql), desc(blocks.createdAt))
      .limit(limit);

    const linkedChannelIds = Array.from(
      new Set(
        blockRows
          .map((r) => r.block.linkedChannelId)
          .filter((id): id is string => Boolean(id))
      )
    );

    const linkedMap = new Map<string, LinkedChannelSummary>();
    if (linkedChannelIds.length > 0) {
      const linkedRows = await db
        .select({
          id: channels.id,
          slug: channels.slug,
          title: channels.title,
          visibility: channels.visibility,
          ownerUsername: users.username,
          blockCount: sql<number>`coalesce((select count(*)::int from connections c2 where c2.channel_id = ${channels.id}), 0)`,
        })
        .from(channels)
        .innerJoin(users, eq(channels.ownerId, users.id))
        .where(
          and(
            inArray(channels.id, linkedChannelIds),
            visibleChannelSql(viewerId)
          )
        );

      for (const lr of linkedRows) {
        linkedMap.set(lr.id, {
          id: lr.id,
          slug: lr.slug,
          title: lr.title,
          visibility: lr.visibility,
          ownerUsername: lr.ownerUsername,
          blockCount: Number(lr.blockCount ?? 0),
        });
      }
    }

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
      remoteChannels: extractRemoteChannelsFromSnapshot(
        row.block.arenaSnapshotJson
      ),
      createdAt: row.block.createdAt.toISOString(),
      updatedAt: row.block.updatedAt.toISOString(),
      connectionCount: Number(row.connectionCount ?? 0),
      commentCount: Number(row.commentCount ?? 0),
    }));

    // 3. Search Comments (joined to parent block so Type, Origin & visibility filters apply)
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
        commentMatchClauses.push(
          sql`similarity(${comments.bodyMd}, ${q}) >= 0.22`
        );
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
      : sql<number>`0`;

    const commentRows = await db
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
        rank: commentRankSql,
      })
      .from(comments)
      .innerJoin(blocks, eq(comments.blockId, blocks.id))
      .innerJoin(users, eq(comments.authorId, users.id))
      .where(
        commentConditions.length > 0 ? and(...commentConditions) : undefined
      )
      .orderBy(desc(commentRankSql), desc(comments.createdAt))
      .limit(limit);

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

    const payload: SearchResponse = {
      query: q,
      type,
      origin,
      trigramEnabled,
      channels: matchedChannels,
      blocks: matchedBlocks,
      comments: matchedComments,
      counts: {
        channels: matchedChannels.length,
        blocks: matchedBlocks.length,
        comments: matchedComments.length,
        total:
          matchedChannels.length +
          matchedBlocks.length +
          matchedComments.length,
      },
    };

    return NextResponse.json(payload);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
