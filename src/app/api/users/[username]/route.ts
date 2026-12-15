import { NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { blocks, channels, connections, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { extractRemoteChannelsFromSnapshot } from "@/lib/arena-bridge-parser";
import {
  computeBlockOwnershipAndCapabilities,
  getOptionalSession,
  visibleBlockSql,
  visibleChannelSql,
} from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { getDemoProfile } from "@/lib/demo-store";
import type {
  BlockSummary,
  ChannelSummary,
  LinkedChannelSummary,
  ProfileResponse,
  ProfileSortMode,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseSort(raw: string | null): ProfileSortMode {
  if (raw === "alpha" || raw === "connections" || raw === "updated") {
    return raw;
  }
  return "updated";
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ username: string }> }
) {
  try {
    const { username } = await context.params;
    const cleanedUsername = username.trim().toLowerCase();
    const { searchParams } = new URL(request.url);
    const sort = parseSort(searchParams.get("sort"));
    const visibility = searchParams.get("visibility");
    const origin = searchParams.get("origin");

    if (isDemoModeEnabled()) {
      const demoProfile = await getDemoProfile(cleanedUsername, sort);
      if (!demoProfile) {
        return NextResponse.json({ error: "User not found." }, { status: 404 });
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

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;

    const [user] = await db
      .select()
      .from(users)
      .where(sql`lower(${users.username}) = ${cleanedUsername}`)
      .limit(1);

    if (!user) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    // 1. User's Channels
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

    const blockCountExpr = sql<number>`coalesce((select count(*)::int from connections c where c.channel_id = ${channels.id}), 0)`;

    const channelOrder =
      sort === "alpha"
        ? [asc(sql`lower(${channels.title})`), desc(channels.updatedAt)]
        : sort === "connections"
          ? [desc(blockCountExpr), desc(channels.updatedAt)]
          : [desc(channels.updatedAt), desc(channels.createdAt)];

    const channelRows = await db
      .select({
        channel: channels,
        blockCount: blockCountExpr,
      })
      .from(channels)
      .where(and(...channelConditions))
      .orderBy(...channelOrder);

    const previewsByChannel = new Map<string, BlockSummary[]>();
    if (channelRows.length > 0) {
      const channelIds = channelRows.map((r) => r.channel.id);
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
          asc(connections.position),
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
          createdAt: pr.block.createdAt.toISOString(),
          updatedAt: pr.block.updatedAt.toISOString(),
        });
        previewsByChannel.set(pr.channelId, list);
      }
    }

    const hydratedChannels: ChannelSummary[] = channelRows.map((row) => ({
      id: row.channel.id,
      ownerId: row.channel.ownerId,
      ownerUsername: user.username,
      ownerFullName: user.fullName,
      isOwnChannel: viewerId !== null && row.channel.ownerId === viewerId,
      slug: row.channel.slug,
      title: row.channel.title,
      descriptionMd: row.channel.descriptionMd,
      visibility: row.channel.visibility,
      arenaChannelId: row.channel.arenaChannelId,
      arenaSlug: row.channel.arenaSlug,
      bridgeSyncMode: row.channel.bridgeSyncMode,
      lastSyncedAt: row.channel.lastSyncedAt
        ? row.channel.lastSyncedAt.toISOString()
        : null,
      createdAt: row.channel.createdAt.toISOString(),
      updatedAt: row.channel.updatedAt.toISOString(),
      blockCount: Number(row.blockCount ?? 0),
      previewBlocks: previewsByChannel.get(row.channel.id) ?? [],
    }));

    // 2. User's Authored Blocks (strictly blocks authored by user.id, excluding Channel link blocks)
    const blockConditions: SQL[] = [
      eq(blocks.authorId, user.id),
      ne(blocks.type, "Channel"),
      visibleBlockSql(viewerId),
    ];
    if (origin === "local" || origin === "arena_bridged") {
      blockConditions.push(eq(blocks.origin, origin));
    }

    const connCountExpr = sql<number>`coalesce((select count(*)::int from connections c2 where c2.block_id = ${blocks.id}), 0)`;
    const blockOrder =
      sort === "alpha"
        ? [asc(sql`lower(coalesce(${blocks.title}, ''))`), desc(blocks.createdAt)]
        : sort === "connections"
          ? [desc(connCountExpr), desc(blocks.createdAt)]
          : [desc(blocks.updatedAt), desc(blocks.createdAt)];

    const blockRows = await db
      .select({
        block: blocks,
        connectionCount: connCountExpr,
        commentCount: sql<number>`coalesce((select count(*)::int from comments cm where cm.block_id = ${blocks.id}), 0)`,
      })
      .from(blocks)
      .where(and(...blockConditions))
      .orderBy(...blockOrder)
      .limit(96);

    const linkedIds = Array.from(
      new Set(
        blockRows
          .map((r) => r.block.linkedChannelId)
          .filter((id): id is string => Boolean(id))
      )
    );
    const linkedMap = new Map<string, LinkedChannelSummary>();
    if (linkedIds.length > 0) {
      const linkedRows = await db
        .select({
          id: channels.id,
          slug: channels.slug,
          title: channels.title,
          visibility: channels.visibility,
          ownerUsername: users.username,
          blockCount: sql<number>`coalesce((select count(*)::int from connections c3 where c3.channel_id = ${channels.id}), 0)`,
        })
        .from(channels)
        .innerJoin(users, eq(channels.ownerId, users.id))
        .where(
          and(inArray(channels.id, linkedIds), visibleChannelSql(viewerId))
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
        remoteChannels: extractRemoteChannelsFromSnapshot(
          row.block.arenaSnapshotJson
        ),
        createdAt: row.block.createdAt.toISOString(),
        updatedAt: row.block.updatedAt.toISOString(),
        connectionCount: Number(row.connectionCount ?? 0),
        commentCount: Number(row.commentCount ?? 0),
        ownership: caps.ownership,
        canEdit: caps.canEdit,
        canDelete: caps.canDelete,
        canShield: caps.canShield,
        canPushToArena: caps.canPushToArena,
      };
    });

    // 3. Collected Blocks (distinct visible blocks authored by OTHER users connected into user.id's visible channels)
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

    const collectedRows = await db
      .select({
        block: blocks,
        authorUsername: users.username,
        authorFullName: users.fullName,
        connectedAt: connections.connectedAt,
        connectionCount: connCountExpr,
        commentCount: sql<number>`coalesce((select count(*)::int from comments cm where cm.block_id = ${blocks.id}), 0)`,
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .innerJoin(users, eq(blocks.authorId, users.id))
      .where(and(...collectedConditions))
      .orderBy(desc(connections.connectedAt))
      .limit(180);

    const seenCollectedIds = new Set<string>();
    const hydratedCollectedBlocks: BlockSummary[] = [];
    for (const row of collectedRows) {
      if (seenCollectedIds.has(row.block.id)) continue;
      seenCollectedIds.add(row.block.id);
      const caps = computeBlockOwnershipAndCapabilities({
        authorId: row.block.authorId,
        origin: row.block.origin,
        arenaBlockId: row.block.arenaBlockId,
        blockType: row.block.type,
        viewerId,
      });
      hydratedCollectedBlocks.push({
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
        remoteChannels: extractRemoteChannelsFromSnapshot(
          row.block.arenaSnapshotJson
        ),
        createdAt: row.block.createdAt.toISOString(),
        updatedAt: row.block.updatedAt.toISOString(),
        connectionCount: Number(row.connectionCount ?? 0),
        commentCount: Number(row.commentCount ?? 0),
        ownership: caps.ownership,
        canEdit: caps.canEdit,
        canDelete: caps.canDelete,
        canShield: caps.canShield,
        canPushToArena: caps.canPushToArena,
      });
      if (hydratedCollectedBlocks.length >= 96) break;
    }

    const payload: ProfileResponse = {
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
