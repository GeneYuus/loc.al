import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  arenaCredentials,
  blocks,
  channels,
  connections,
  mirroredGroupChannels,
  mirroredGroups,
  syncRuns,
  userPreferences,
  users,
} from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import {
  createArenaV3ClientForUser,
  getArenaUserAgent,
} from "@/lib/arena-v3-client";
import { getOptionalSession } from "@/lib/auth";
import {
  computeNextScheduledRunAt,
  DEFAULT_PRUNE_INTERVAL_MINUTES,
  DEFAULT_SYNC_INTERVAL_MINUTES,
} from "@/lib/autopilot";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { getDemoSyncRuns } from "@/lib/demo-arena-sync";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  ensureDemoStoreLoaded,
  getDemoSyncStatsAndChannels,
} from "@/lib/demo-store";
import {
  extractPendingRemoteConflict,
  READ_ONLY_PUSH_SKIP_NOTICE,
} from "@/lib/sync-engine";
import type {
  ArchivedConnectionItem,
  AutopilotScheduleSummary,
  ChannelSummary,
  MirroredGroupSummary,
  SyncConflictItem,
  SyncRunSummary,
  SyncStatusResponse,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const credential = getDemoArenaConnectionSummary();
      const [
        store,
        { stats, channels: demoChannels, followedChannels, mirroredGroups: demoMirroredGroups },
        client,
      ] = await Promise.all([
        ensureDemoStoreLoaded(),
        getDemoSyncStatsAndChannels(),
        createArenaV3ClientForUser(null),
      ]);
      const rateLimit = await client.getRateLimitTelemetry();
      const demoRuns = getDemoSyncRuns();
      const latestRunAt = demoRuns[0]?.finishedAt ?? demoRuns[0]?.startedAt ?? null;
      const syncIntervalMinutes =
        store.preferences.syncIntervalMinutes ?? DEFAULT_SYNC_INTERVAL_MINUTES;
      const pruneIntervalMinutes =
        store.preferences.pruneIntervalMinutes ?? DEFAULT_PRUNE_INTERVAL_MINUTES;
      const connected = Boolean(credential?.connected);
      const writeEnabled = credential?.scope === "write";
      const autoPruneEnabled = Boolean(store.preferences.autoPruneEnabled);

      const autopilot: AutopilotScheduleSummary = {
        syncIntervalMinutes,
        pruneIntervalMinutes,
        autoSyncNewChannels: Boolean(store.preferences.autoSyncNewChannels),
        autoPruneEnabled,
        writeScopeReady: connected && writeEnabled,
        lastAutoSyncAt: latestRunAt,
        nextAutoSyncAt: connected
          ? computeNextScheduledRunAt(syncIntervalMinutes, latestRunAt)
          : null,
        lastAutoPruneAt: null,
        nextAutoPruneAt:
          connected && writeEnabled && autoPruneEnabled
            ? computeNextScheduledRunAt(pruneIntervalMinutes, null)
            : null,
      };

      const response: SyncStatusResponse = {
        connected,
        credential,
        writeEnabled,
        readOnlyNotice:
          credential?.connected && credential.scope === "read"
            ? READ_ONLY_PUSH_SKIP_NOTICE
            : null,
        userAgent: getArenaUserAgent(),
        rateLimit,
        stats,
        channels: demoChannels,
        followedChannels,
        mirroredGroups: demoMirroredGroups,
        runs: demoRuns,
        conflicts: [],
        archivedConnections: [],
        autopilot,
      };
      return NextResponse.json(response);
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to view your Are.na sync dashboard." },
        { status: 401 }
      );
    }

    const userId = session.user.id;

    // Run all independent reads concurrently in a single parallel batch
    const [
      credRows,
      rateLimit,
      userChannels,
      followedChannelRows,
      blockCountRows,
      recentRunRows,
      conflictRows,
      archivedConnRows,
      prefRows,
      mirroredGroupRows,
    ] = await Promise.all([
      db
        .select({
          arenaUserId: arenaCredentials.arenaUserId,
          arenaUsername: arenaCredentials.arenaUsername,
          arenaTier: arenaCredentials.arenaTier,
          scope: arenaCredentials.scope,
          authMethod: arenaCredentials.authMethod,
          connectedAt: arenaCredentials.connectedAt,
          lastVerifiedAt: arenaCredentials.lastVerifiedAt,
        })
        .from(arenaCredentials)
        .where(eq(arenaCredentials.userId, userId))
        .limit(1),
      createArenaV3ClientForUser(userId).then((client) =>
        client.getRateLimitTelemetry()
      ),
      db
        .select({
          id: channels.id,
          ownerId: channels.ownerId,
          slug: channels.slug,
          title: channels.title,
          descriptionMd: channels.descriptionMd,
          visibility: channels.visibility,
          arenaChannelId: channels.arenaChannelId,
          arenaSlug: channels.arenaSlug,
          bridgeSyncMode: channels.bridgeSyncMode,
          protectFromPrune: channels.protectFromPrune,
          lastSyncedAt: channels.lastSyncedAt,
          createdAt: channels.createdAt,
          updatedAt: channels.updatedAt,
        })
        .from(channels)
        .where(eq(channels.ownerId, userId))
        .orderBy(desc(channels.updatedAt)),
      db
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
          protectFromPrune: channels.protectFromPrune,
          lastSyncedAt: channels.lastSyncedAt,
          createdAt: channels.createdAt,
          updatedAt: channels.updatedAt,
        })
        .from(channels)
        .innerJoin(users, eq(channels.ownerId, users.id))
        .where(
          and(ne(channels.ownerId, userId), isNotNull(channels.arenaChannelId))
        )
        .orderBy(desc(channels.updatedAt))
        .limit(40),
      db
        .select({
          synced: sql<number>`count(*) filter (where ${blocks.authorId} = ${userId} and ${blocks.syncState} = 'synced' and ${blocks.type} <> 'Channel')::int`,
          archived: sql<number>`count(*) filter (where ${blocks.authorId} = ${userId} and ${blocks.syncState} = 'archived_local_only' and ${blocks.type} <> 'Channel')::int`,
          pending: sql<number>`count(*) filter (where ${blocks.authorId} = ${userId} and ${blocks.syncState} = 'pending_push' and ${blocks.type} <> 'Channel')::int`,
          conflict: sql<number>`count(*) filter (where ${blocks.authorId} = ${userId} and ${blocks.syncState} = 'conflict' and ${blocks.type} <> 'Channel')::int`,
          verified: sql<number>`count(*) filter (where ${blocks.authorId} = ${userId} and ${blocks.localVerifiedSha256} is not null)::int`,
          externalSynced: sql<number>`count(*) filter (where ${blocks.authorId} <> ${userId} and ${blocks.type} <> 'Channel' and ${blocks.origin} = 'arena_bridged')::int`,
        })
        .from(blocks),
      db
        .select()
        .from(syncRuns)
        .where(eq(syncRuns.userId, userId))
        .orderBy(desc(syncRuns.startedAt))
        .limit(20),
      db
        .select({
          id: blocks.id,
          type: blocks.type,
          title: blocks.title,
          descriptionMd: blocks.descriptionMd,
          contentMd: blocks.contentMd,
          arenaBlockId: blocks.arenaBlockId,
          arenaSourceUrl: blocks.arenaSourceUrl,
          arenaSnapshotJson: blocks.arenaSnapshotJson,
          updatedAt: blocks.updatedAt,
        })
        .from(blocks)
        .where(
          and(eq(blocks.authorId, userId), eq(blocks.syncState, "conflict"))
        )
        .orderBy(desc(blocks.updatedAt))
        .limit(50),
      db
        .select({
          connectionId: connections.id,
          channelId: channels.id,
          channelSlug: channels.slug,
          channelTitle: channels.title,
          channelBridgeSyncMode: channels.bridgeSyncMode,
          blockId: blocks.id,
          blockType: blocks.type,
          blockTitle: blocks.title,
          arenaBlockId: blocks.arenaBlockId,
          localFilePath: blocks.localFilePath,
          thumbFilePath: blocks.thumbFilePath,
          localVerifiedSha256: blocks.localVerifiedSha256,
          onlinePrunedAt: connections.onlinePrunedAt,
          protectFromPrune: connections.protectFromPrune,
          connectedAt: connections.connectedAt,
        })
        .from(connections)
        .innerJoin(channels, eq(connections.channelId, channels.id))
        .innerJoin(blocks, eq(connections.blockId, blocks.id))
        .where(
          and(
            eq(channels.ownerId, userId),
            eq(connections.syncState, "archived_local_only")
          )
        )
        .orderBy(desc(connections.onlinePrunedAt), desc(connections.connectedAt))
        .limit(100),
      db
        .select({
          syncIntervalMinutes: userPreferences.syncIntervalMinutes,
          pruneIntervalMinutes: userPreferences.pruneIntervalMinutes,
          autoSyncNewChannels: userPreferences.autoSyncNewChannels,
          autoPruneEnabled: userPreferences.autoPruneEnabled,
          lastAutoSyncAt: userPreferences.lastAutoSyncAt,
          lastAutoPruneAt: userPreferences.lastAutoPruneAt,
        })
        .from(userPreferences)
        .where(eq(userPreferences.userId, userId))
        .limit(1),
      db
        .select()
        .from(mirroredGroups)
        .where(eq(mirroredGroups.userId, userId))
        .orderBy(desc(mirroredGroups.updatedAt))
        .limit(50),
    ]);

    const cred = credRows[0];
    const blockCounts = blockCountRows[0];
    const prefRow = prefRows[0];

    // Single grouped connections query replaces 4 correlated COUNT(*) subqueries
    const allChannelIds = Array.from(
      new Set([
        ...userChannels.map((c) => c.id),
        ...followedChannelRows.map((c) => c.id),
      ])
    );

    const channelStatsMap = new Map<
      string,
      { blockCount: number; archivedCount: number; pendingPushCount: number }
    >();

    if (allChannelIds.length > 0) {
      const groupedStats = await db
        .select({
          channelId: connections.channelId,
          blockCount: sql<number>`count(*)::int`,
          archivedCount: sql<number>`count(*) filter (where ${connections.syncState} = 'archived_local_only')::int`,
          pendingPushCount: sql<number>`count(*) filter (where ${connections.syncState} = 'pending_push')::int`,
        })
        .from(connections)
        .where(inArray(connections.channelId, allChannelIds))
        .groupBy(connections.channelId);

      for (const row of groupedStats) {
        channelStatsMap.set(row.channelId, {
          blockCount: Number(row.blockCount ?? 0),
          archivedCount: Number(row.archivedCount ?? 0),
          pendingPushCount: Number(row.pendingPushCount ?? 0),
        });
      }
    }

    const mirroredGroupCountMap = new Map<string, number>();
    if (mirroredGroupRows.length > 0) {
      const groupIds = mirroredGroupRows.map((g) => g.id);
      const groupCounts = await db
        .select({
          mirroredGroupId: mirroredGroupChannels.mirroredGroupId,
          count: sql<number>`count(*)::int`,
        })
        .from(mirroredGroupChannels)
        .where(inArray(mirroredGroupChannels.mirroredGroupId, groupIds))
        .groupBy(mirroredGroupChannels.mirroredGroupId);
      for (const row of groupCounts) {
        mirroredGroupCountMap.set(row.mirroredGroupId, Number(row.count ?? 0));
      }
    }

    const mirroredGroupSummaries: MirroredGroupSummary[] = mirroredGroupRows.map(
      (row) => {
        const mirroredChannelCount = mirroredGroupCountMap.get(row.id) ?? 0;
        return {
          id: row.id,
          arenaGroupId: row.arenaGroupId,
          slug: row.slug,
          name: row.name,
          descriptionMd: row.descriptionMd,
          avatarPath: row.avatarPath,
          ownerSlug: row.ownerSlug,
          ownerName: row.ownerName,
          memberCount: row.memberCount,
          channelCount: Math.max(row.channelCount, mirroredChannelCount),
          mirroredChannelCount,
          bridgeSyncMode: row.bridgeSyncMode,
          lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        };
      }
    );

    const runs: SyncRunSummary[] = recentRunRows.map((row) => ({
      id: row.id,
      userId: row.userId,
      direction: row.direction,
      status: row.status,
      channelsSynced: row.channelsSynced,
      blocksPulled: row.blocksPulled,
      blocksPushed: row.blocksPushed,
      mediaArchived: row.mediaArchived,
      errorSummary: row.errorSummary,
      startedAt: row.startedAt.toISOString(),
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    }));

    const conflicts: SyncConflictItem[] = conflictRows.map((row) => {
      const remote = extractPendingRemoteConflict(row.arenaSnapshotJson);
      return {
        blockId: row.id,
        arenaBlockId: row.arenaBlockId,
        arenaSourceUrl: row.arenaSourceUrl,
        type: row.type,
        local: {
          title: row.title,
          descriptionMd: row.descriptionMd,
          contentMd: row.contentMd,
          updatedAt: row.updatedAt.toISOString(),
        },
        remote: remote ?? {
          title: null,
          descriptionMd: null,
          contentMd: null,
          remoteUpdatedAt: null,
          detectedAt: row.updatedAt.toISOString(),
        },
      };
    });

    const archivedConnections: ArchivedConnectionItem[] = archivedConnRows.map(
      (row) => ({
        connectionId: row.connectionId,
        channelId: row.channelId,
        channelSlug: row.channelSlug,
        channelTitle: row.channelTitle,
        channelBridgeSyncMode: row.channelBridgeSyncMode,
        ownerUsername: session.user.username,
        blockId: row.blockId,
        blockTitle: row.blockTitle,
        blockType: row.blockType,
        arenaBlockId: row.arenaBlockId,
        localFilePath: row.localFilePath,
        thumbFilePath: row.thumbFilePath,
        localVerifiedSha256: row.localVerifiedSha256,
        onlinePrunedAt: row.onlinePrunedAt
          ? row.onlinePrunedAt.toISOString()
          : null,
        protectFromPrune: row.protectFromPrune,
        connectedAt: row.connectedAt.toISOString(),
      })
    );

    const channelSummaries: ChannelSummary[] = userChannels.map((c) => {
      const stats = channelStatsMap.get(c.id);
      return {
        id: c.id,
        ownerId: c.ownerId,
        ownerUsername: session.user.username,
        ownerFullName: session.user.fullName,
        isOwnChannel: true,
        slug: c.slug,
        title: c.title,
        descriptionMd: c.descriptionMd,
        visibility: c.visibility,
        arenaChannelId: c.arenaChannelId,
        arenaSlug: c.arenaSlug,
        bridgeSyncMode: c.bridgeSyncMode,
        protectFromPrune: c.protectFromPrune,
        lastSyncedAt: c.lastSyncedAt ? c.lastSyncedAt.toISOString() : null,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
        blockCount: stats?.blockCount ?? 0,
        archivedCount: stats?.archivedCount ?? 0,
        pendingPushCount: stats?.pendingPushCount ?? 0,
      };
    });

    const archivedConnectionCount = channelSummaries.reduce(
      (sum, ch) => sum + (ch.archivedCount ?? 0),
      0
    );

    const followedChannelSummaries: ChannelSummary[] = followedChannelRows.map(
      (c) => ({
        id: c.id,
        ownerId: c.ownerId,
        ownerUsername: c.ownerUsername,
        ownerFullName: c.ownerFullName,
        isOwnChannel: false,
        slug: c.slug,
        title: c.title,
        descriptionMd: c.descriptionMd,
        visibility: c.visibility,
        arenaChannelId: c.arenaChannelId,
        arenaSlug: c.arenaSlug,
        bridgeSyncMode: c.bridgeSyncMode,
        protectFromPrune: c.protectFromPrune,
        lastSyncedAt: c.lastSyncedAt ? c.lastSyncedAt.toISOString() : null,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
        blockCount: channelStatsMap.get(c.id)?.blockCount ?? 0,
        archivedCount: 0,
        pendingPushCount: 0,
      })
    );

    const ownedSyncedBlocks = Number(blockCounts?.synced ?? 0);
    const externalSyncedBlocks = Number(blockCounts?.externalSynced ?? 0);

    const syncIntervalMinutes =
      prefRow?.syncIntervalMinutes ?? DEFAULT_SYNC_INTERVAL_MINUTES;
    const pruneIntervalMinutes =
      prefRow?.pruneIntervalMinutes ?? DEFAULT_PRUNE_INTERVAL_MINUTES;
    const autoPruneEnabled = Boolean(prefRow?.autoPruneEnabled ?? false);
    const lastAutoSyncAt = prefRow?.lastAutoSyncAt
      ? prefRow.lastAutoSyncAt.toISOString()
      : runs[0]?.finishedAt ?? null;
    const lastAutoPruneAt = prefRow?.lastAutoPruneAt
      ? prefRow.lastAutoPruneAt.toISOString()
      : null;
    const connected = Boolean(cred);
    const writeEnabled = cred?.scope === "write";

    const autopilot: AutopilotScheduleSummary = {
      syncIntervalMinutes,
      pruneIntervalMinutes,
      autoSyncNewChannels: Boolean(prefRow?.autoSyncNewChannels ?? false),
      autoPruneEnabled,
      writeScopeReady: connected && writeEnabled,
      lastAutoSyncAt,
      nextAutoSyncAt: connected
        ? computeNextScheduledRunAt(syncIntervalMinutes, lastAutoSyncAt)
        : null,
      lastAutoPruneAt,
      nextAutoPruneAt:
        connected && writeEnabled && autoPruneEnabled
          ? computeNextScheduledRunAt(pruneIntervalMinutes, lastAutoPruneAt)
          : null,
    };

    const response: SyncStatusResponse = {
      connected,
      credential: cred
        ? {
            connected: true,
            authMethod: cred.authMethod,
            scope: cred.scope,
            arenaUserId: cred.arenaUserId,
            arenaUsername: cred.arenaUsername,
            arenaTier: cred.arenaTier,
            connectedAt: cred.connectedAt.toISOString(),
            lastVerifiedAt: cred.lastVerifiedAt
              ? cred.lastVerifiedAt.toISOString()
              : null,
          }
        : null,
      writeEnabled,
      readOnlyNotice:
        cred && cred.scope === "read" ? READ_ONLY_PUSH_SKIP_NOTICE : null,
      userAgent: getArenaUserAgent(),
      rateLimit,
      stats: {
        totalChannels: channelSummaries.length,
        pullMirrorChannels: channelSummaries.filter(
          (c) => c.bridgeSyncMode === "pull_mirror"
        ).length,
        bidirectionalChannels: channelSummaries.filter(
          (c) => c.bridgeSyncMode === "bidirectional"
        ).length,
        syncedBlocks: ownedSyncedBlocks + externalSyncedBlocks,
        ownedSyncedBlocks,
        externalSyncedBlocks,
        followedNetworkChannels: followedChannelSummaries.length,
        pendingPushCount: Number(blockCounts?.pending ?? 0),
        archivedLocalOnlyCount: Math.max(
          Number(blockCounts?.archived ?? 0),
          archivedConnectionCount
        ),
        conflictCount: Number(blockCounts?.conflict ?? 0),
        verifiedMediaCount: Number(blockCounts?.verified ?? 0),
      },
      channels: channelSummaries,
      followedChannels: followedChannelSummaries,
      mirroredGroups: mirroredGroupSummaries,
      runs,
      conflicts,
      archivedConnections,
      autopilot,
    };

    return NextResponse.json(response);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
