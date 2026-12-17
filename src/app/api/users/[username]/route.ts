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
import { inspectArenaTarget } from "@/lib/arena-bridge";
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
  ProfileResponse,
  ProfileSortMode,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REMOTE_PROFILE_TIMEOUT_MS = 8_000;

function parseSort(raw: string | null): ProfileSortMode {
  if (raw === "alpha" || raw === "connections" || raw === "updated") {
    return raw;
  }
  return "updated";
}

function sortChannels(
  items: ChannelSummary[],
  sort: ProfileSortMode
): ChannelSummary[] {
  const copy = [...items];
  if (sort === "alpha") {
    copy.sort((a, b) => a.title.localeCompare(b.title));
  } else if (sort === "connections") {
    copy.sort(
      (a, b) =>
        b.blockCount - a.blockCount || b.updatedAt.localeCompare(a.updatedAt)
    );
  } else {
    copy.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  return copy;
}

async function resolveRemoteArenaUserFallback(params: {
  cleanedUsername: string;
  sort: ProfileSortMode;
  visibility: string | null;
  origin: string | null;
  actorUserId: string | null;
}): Promise<NextResponse> {
  const { cleanedUsername, sort, visibility, origin, actorUserId } = params;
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
        page: 1,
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

    const payload: ProfileResponse = {
      source: "arena_remote",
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
      channels: sortedChannels,
      blocks: [],
      collectedBlocks: [],
      counts: {
        channels: sortedChannels.length,
        blocks: 0,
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

    if (isDemoModeEnabled()) {
      const demoProfile = await getDemoProfile(cleanedUsername, sort);
      if (!demoProfile) {
        return resolveRemoteArenaUserFallback({
          cleanedUsername,
          sort,
          visibility,
          origin,
          actorUserId: null,
        });
      }
      const channelsFiltered = demoProfile.channels.filter((ch) => {
        if (
          (visibility === "open" ||
            visibility === "closed" ||
            visibility === "private") &&
          ch.visibility !== visibility
        ) {
          return false;
        }
        if (origin === "local" && ch.arenaChannelId !== null) return false;
        if (origin === "arena_bridged" && ch.arenaChannelId === null) {
          return false;
        }
        return true;
      });
      const filterBlocksByOrigin = (items: BlockSummary[]) => {
        if (origin === "local" || origin === "arena_bridged") {
          return items.filter((b) => b.origin === origin);
        }
        return items;
      };
      const blocksFiltered = filterBlocksByOrigin(demoProfile.blocks);
      const collectedFiltered = filterBlocksByOrigin(
        demoProfile.collectedBlocks ?? []
      );
      return NextResponse.json({
        source: "local",
        ...demoProfile,
        channels: channelsFiltered,
        blocks: blocksFiltered,
        collectedBlocks: collectedFiltered,
        counts: {
          channels: channelsFiltered.length,
          blocks: blocksFiltered.length,
          collectedBlocks: collectedFiltered.length,
        },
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

    const channelOrder =
      sort === "alpha"
        ? [asc(sql`lower(${channels.title})`), desc(channels.updatedAt)]
        : [desc(channels.updatedAt), desc(channels.createdAt)];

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
        ? [asc(sql`lower(coalesce(${blocks.title}, ''))`), desc(blocks.createdAt)]
        : [desc(blocks.updatedAt), desc(blocks.createdAt)];

    // 3. Collected Blocks conditions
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

    // Stage 1: Fetch channels, authored blocks, and collected blocks in parallel
    const [channelRows, blockRows, collectedRows] = await Promise.all([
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
        .limit(96),
      db
        .select({
          block: BLOCK_SUMMARY_COLUMNS,
          authorUsername: users.username,
          authorFullName: users.fullName,
          connectedAt: connections.connectedAt,
        })
        .from(connections)
        .innerJoin(channels, eq(connections.channelId, channels.id))
        .innerJoin(blocks, eq(connections.blockId, blocks.id))
        .innerJoin(users, eq(blocks.authorId, users.id))
        .where(and(...collectedConditions))
        .orderBy(desc(connections.connectedAt))
        .limit(180),
    ]);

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

    const dedupedCollectedRows: typeof collectedRows = [];
    const seenCollectedIds = new Set<string>();
    for (const row of collectedRows) {
      if (seenCollectedIds.has(row.block.id)) continue;
      seenCollectedIds.add(row.block.id);
      dedupedCollectedRows.push(row);
      if (dedupedCollectedRows.length >= 96) break;
    }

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

    let hydratedChannels: ChannelSummary[] = channelRows.map((ch) => ({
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

    if (sort === "connections") {
      hydratedChannels = sortChannels(hydratedChannels, "connections");
    }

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

    if (sort === "connections") {
      hydratedBlocks.sort(
        (a, b) =>
          (b.connectionCount ?? 0) - (a.connectionCount ?? 0) ||
          b.createdAt.localeCompare(a.createdAt)
      );
    }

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

    const payload: ProfileResponse = {
      source: "local",
      user: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        avatarPath: user.avatarPath,
        isLocalOwner: user.isLocalOwner,
        createdAt: user.createdAt.toISOString(),
      },
      channels: hydratedChannels,
      blocks: hydratedBlocks,
      collectedBlocks: hydratedCollectedBlocks,
      counts: {
        channels: hydratedChannels.length,
        blocks: hydratedBlocks.length,
        collectedBlocks: hydratedCollectedBlocks.length,
      },
    };

    return NextResponse.json(payload);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
