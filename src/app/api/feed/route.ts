import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { blocks, channels, comments, connections, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { getOptionalSession, visibleChannelSql } from "@/lib/auth";
import { computeCanonicalBlockConnectionCount } from "@/lib/count-utils";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { getDemoFeed } from "@/lib/demo-store";
import {
  groupFeedEntries,
  type RawFeedConnectionRow,
} from "@/lib/feed-grouping";
import { BLOCK_SUMMARY_COLUMNS } from "@/lib/serializers";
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

    const [owner, session] = await Promise.all([
      ensureDbAndOwner(),
      getOptionalSession(request),
    ]);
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
        block: BLOCK_SUMMARY_COLUMNS,
        blockAuthorUsername: blockAuthorUsers.username,
        blockAuthorFullName: blockAuthorUsers.fullName,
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
    const allChannelIds = Array.from(
      new Set([...rows.map((r) => r.channelId), ...linkedIds])
    );
    const blockIds = Array.from(new Set(rows.map((r) => r.block.id)));

    const [
      channelCountRows,
      blockConnCountRows,
      blockRemoteConnCountRows,
      commentCountRows,
      linkedRows,
    ] = await Promise.all([
      allChannelIds.length > 0
        ? db
            .select({
              channelId: connections.channelId,
              count: sql<number>`count(*)::int`,
            })
            .from(connections)
            .where(inArray(connections.channelId, allChannelIds))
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
    const localBlockConnCountMap = new Map<string, number>();
    for (const r of blockConnCountRows) {
      localBlockConnCountMap.set(r.blockId, Number(r.count ?? 0));
    }
    const remoteBlockConnCountMap = new Map<string, number>();
    for (const r of blockRemoteConnCountRows) {
      remoteBlockConnCountMap.set(r.blockId, Number(r.remoteCount ?? 0));
    }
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
    const commentCountMap = new Map<string, number>();
    for (const r of commentCountRows) {
      commentCountMap.set(r.blockId, Number(r.count ?? 0));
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
        localAddedAt: row.block.localAddedAt.toISOString(),
        createdAt: row.block.createdAt.toISOString(),
        updatedAt: row.block.updatedAt.toISOString(),
        connectionCount: blockConnCountMap.get(row.block.id) ?? 0,
        commentCount: commentCountMap.get(row.block.id) ?? 0,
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
        channelBlockCount: channelCountMap.get(row.channelId) ?? 0,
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

