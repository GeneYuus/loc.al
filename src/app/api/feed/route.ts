import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { blocks, channels, connections, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { extractRemoteChannelsFromSnapshot } from "@/lib/arena-bridge-parser";
import { getOptionalSession, visibleChannelSql } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { getDemoFeed } from "@/lib/demo-store";
import {
  groupFeedEntries,
  type RawFeedConnectionRow,
} from "@/lib/feed-grouping";
import type {
  BlockSummary,
  FeedResponse,
  LinkedChannelSummary,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const rawLimit = Number(searchParams.get("limit") ?? 24);
    const maxGroups = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.floor(rawLimit), 1), 50)
      : 24;

    if (isDemoModeEnabled()) {
      const demoPayload = await getDemoFeed(maxGroups);
      return NextResponse.json(demoPayload);
    }

    const owner = await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;

    const actorUsers = alias(users, "actor_users");
    const channelOwnerUsers = alias(users, "channel_owner_users");
    const blockAuthorUsers = alias(users, "block_author_users");

    const rows = await db
      .select({
        connectionId: connections.id,
        connectedAt: connections.connectedAt,
        actorUsername: actorUsers.username,
        actorFullName: actorUsers.fullName,
        channelId: channels.id,
        channelSlug: channels.slug,
        channelTitle: channels.title,
        channelVisibility: channels.visibility,
        channelOwnerId: channels.ownerId,
        channelOwnerUsername: channelOwnerUsers.username,
        channelArenaId: channels.arenaChannelId,
        channelBlockCount: sql<number>`coalesce((select count(*)::int from connections c2 where c2.channel_id = ${channels.id}), 0)`,
        block: blocks,
        blockAuthorUsername: blockAuthorUsers.username,
        blockAuthorFullName: blockAuthorUsers.fullName,
        blockConnectionCount: sql<number>`coalesce((select count(*)::int from connections c3 where c3.block_id = ${blocks.id}), 0)`,
        blockCommentCount: sql<number>`coalesce((select count(*)::int from comments cm where cm.block_id = ${blocks.id}), 0)`,
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .innerJoin(actorUsers, eq(connections.connectedById, actorUsers.id))
      .innerJoin(channelOwnerUsers, eq(channels.ownerId, channelOwnerUsers.id))
      .innerJoin(blockAuthorUsers, eq(blocks.authorId, blockAuthorUsers.id))
      .where(visibleChannelSql(viewerId))
      .orderBy(desc(connections.connectedAt))
      .limit(Math.min(maxGroups * 6, 180));

    const linkedIds = Array.from(
      new Set(
        rows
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
          blockCount: sql<number>`coalesce((select count(*)::int from connections c4 where c4.channel_id = ${channels.id}), 0)`,
        })
        .from(channels)
        .innerJoin(users, eq(channels.ownerId, users.id))
        .where(and(inArray(channels.id, linkedIds), visibleChannelSql(viewerId)));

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

    const normalized: RawFeedConnectionRow[] = rows.map((row) => {
      const blockSummary: BlockSummary = {
        id: row.block.id,
        authorId: row.block.authorId,
        authorUsername: row.blockAuthorUsername,
        authorFullName: row.blockAuthorFullName,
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
        localAddedAt: row.block.localAddedAt.toISOString(),
        createdAt: row.block.createdAt.toISOString(),
        updatedAt: row.block.updatedAt.toISOString(),
        connectionCount: Number(row.blockConnectionCount ?? 0),
        commentCount: Number(row.blockCommentCount ?? 0),
      };

      return {
        connectionId: row.connectionId,
        connectedAt: row.connectedAt.toISOString(),
        actorUsername: row.actorUsername,
        actorFullName: row.actorFullName,
        channelId: row.channelId,
        channelSlug: row.channelSlug,
        channelTitle: row.channelTitle,
        channelVisibility: row.channelVisibility,
        channelOwnerUsername: row.channelOwnerUsername,
        channelBlockCount: Number(row.channelBlockCount ?? 0),
        channelArenaId: row.channelArenaId,
        channelIsOwn: viewerId ? row.channelOwnerId === viewerId : false,
        block: blockSummary,
      };
    });

    const groups = groupFeedEntries(normalized, maxGroups);

    const payload: FeedResponse = {
      groups,
      owner: {
        id: owner.id,
        username: owner.username,
        fullName: owner.fullName,
        avatarPath: owner.avatarPath,
        isLocalOwner: owner.isLocalOwner,
      },
      totalConnections: rows.length,
    };

    return NextResponse.json(payload);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
