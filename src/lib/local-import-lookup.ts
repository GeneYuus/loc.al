import { and, count, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  blocks,
  channels,
  connections,
  mirroredGroupChannels,
  mirroredGroups,
  users,
} from "@/db/schema";
import { visibleBlockSql, visibleChannelSql } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { lookupDemoLocalImports } from "@/lib/demo-store";
import type {
  ArenaGroupSummary,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
  BridgeSyncMode,
  LocalBlockImportStatus,
  LocalChannelImportStatus,
  LocalGroupImportStatus,
} from "@/lib/types";

export function rankBridgeSyncMode(mode?: BridgeSyncMode | null): number {
  if (mode === "bidirectional") return 2;
  if (mode === "pull_mirror") return 1;
  return 0;
}

export function shouldPreferChannelImportCandidate(
  existing: LocalChannelImportStatus | undefined,
  candidate: { bridgeSyncMode?: BridgeSyncMode | null; importedBlockCount: number }
): boolean {
  if (!existing) return true;
  const candidateRank = rankBridgeSyncMode(candidate.bridgeSyncMode);
  const existingRank = rankBridgeSyncMode(existing.bridgeSyncMode);
  if (candidateRank !== existingRank) {
    return candidateRank > existingRank;
  }
  return candidate.importedBlockCount > existing.importedBlockCount;
}

/**
 * Annotates remote Are.na channels, blocks, and groups with viewer-scoped
 * `localImport` metadata using indexed batch queries (PostgreSQL) or an
 * in-memory lookup (demo store). Never leaks private channels/blocks belonging
 * to other users.
 */
export async function annotateRemoteLocalImports(params: {
  viewerUserId: string | null;
  channel?: BridgeRemoteChannelPreview | null;
  channels?: BridgeRemoteChannelPreview[];
  blocks?: BridgeRemoteBlockPreview[];
  group?: ArenaGroupSummary | null;
  groups?: ArenaGroupSummary[];
}): Promise<void> {
  const channelIdSet = new Set<number>();
  if (params.channel?.arenaChannelId) {
    channelIdSet.add(params.channel.arenaChannelId);
  }
  for (const ch of params.channels ?? []) {
    if (ch.arenaChannelId) channelIdSet.add(ch.arenaChannelId);
  }

  const blockIdSet = new Set<number>();
  for (const blk of params.blocks ?? []) {
    if (blk.arenaBlockId) blockIdSet.add(blk.arenaBlockId);
  }

  const groupIdSet = new Set<number>();
  if (params.group?.id) {
    groupIdSet.add(params.group.id);
  }
  for (const grp of params.groups ?? []) {
    if (grp.id) groupIdSet.add(grp.id);
  }

  const arenaChannelIds = Array.from(channelIdSet);
  const arenaBlockIds = Array.from(blockIdSet);
  const arenaGroupIds = Array.from(groupIdSet);

  if (
    arenaChannelIds.length === 0 &&
    arenaBlockIds.length === 0 &&
    arenaGroupIds.length === 0
  ) {
    return;
  }

  let channelsByArenaId = new Map<number, LocalChannelImportStatus>();
  let blocksByArenaId = new Map<number, LocalBlockImportStatus>();
  let groupsByArenaId = new Map<number, LocalGroupImportStatus>();

  if (isDemoModeEnabled()) {
    const res = await lookupDemoLocalImports({
      arenaChannelIds,
      arenaBlockIds,
      arenaGroupIds,
    });
    channelsByArenaId = res.channelsByArenaId;
    blocksByArenaId = res.blocksByArenaId;
    groupsByArenaId = res.groupsByArenaId;
  } else {
    if (arenaChannelIds.length > 0) {
      const matchedChannels = await db
        .select({
          id: channels.id,
          arenaChannelId: channels.arenaChannelId,
          slug: channels.slug,
          ownerUsername: users.username,
          bridgeSyncMode: channels.bridgeSyncMode,
          lastSyncedAt: channels.lastSyncedAt,
          updatedAt: channels.updatedAt,
        })
        .from(channels)
        .innerJoin(users, eq(channels.ownerId, users.id))
        .where(
          and(
            inArray(channels.arenaChannelId, arenaChannelIds),
            visibleChannelSql(params.viewerUserId)
          )
        );

      if (matchedChannels.length > 0) {
        const localChannelIds = matchedChannels.map((c) => c.id);
        const countRows = await db
          .select({
            channelId: connections.channelId,
            cnt: count(),
          })
          .from(connections)
          .where(inArray(connections.channelId, localChannelIds))
          .groupBy(connections.channelId);

        const countByChannelId = new Map<string, number>();
        for (const r of countRows) {
          countByChannelId.set(r.channelId, Number(r.cnt) || 0);
        }

        for (const row of matchedChannels) {
          if (typeof row.arenaChannelId !== "number") continue;
          // Prefer active sync modes (bidirectional > pull_mirror > none), then more imported blocks
          const existing = channelsByArenaId.get(row.arenaChannelId);
          const importedBlockCount = countByChannelId.get(row.id) ?? 0;
          if (
            shouldPreferChannelImportCandidate(existing, {
              bridgeSyncMode: row.bridgeSyncMode,
              importedBlockCount,
            })
          ) {
            channelsByArenaId.set(row.arenaChannelId, {
              imported: true,
              localChannelId: row.id,
              localChannelSlug: row.slug,
              localOwnerUsername: row.ownerUsername,
              importedBlockCount,
              lastSyncedAt:
                row.lastSyncedAt?.toISOString() ??
                row.updatedAt?.toISOString() ??
                null,
              bridgeSyncMode: row.bridgeSyncMode,
            });
          }
        }
      }
    }

    if (arenaBlockIds.length > 0) {
      const matchedBlocks = await db
        .select({
          id: blocks.id,
          arenaBlockId: blocks.arenaBlockId,
          syncState: blocks.syncState,
        })
        .from(blocks)
        .where(
          and(
            inArray(blocks.arenaBlockId, arenaBlockIds),
            visibleBlockSql(params.viewerUserId)
          )
        );

      for (const row of matchedBlocks) {
        if (typeof row.arenaBlockId !== "number") continue;
        if (!blocksByArenaId.has(row.arenaBlockId)) {
          blocksByArenaId.set(row.arenaBlockId, {
            imported: true,
            localBlockId: row.id,
            syncState: row.syncState ?? null,
          });
        }
      }
    }

    if (arenaGroupIds.length > 0 && params.viewerUserId) {
      const matchedGroups = await db
        .select({
          id: mirroredGroups.id,
          arenaGroupId: mirroredGroups.arenaGroupId,
          channelCount: mirroredGroups.channelCount,
          bridgeSyncMode: mirroredGroups.bridgeSyncMode,
          lastSyncedAt: mirroredGroups.lastSyncedAt,
          updatedAt: mirroredGroups.updatedAt,
        })
        .from(mirroredGroups)
        .where(
          and(
            eq(mirroredGroups.userId, params.viewerUserId),
            inArray(mirroredGroups.arenaGroupId, arenaGroupIds)
          )
        );

      if (matchedGroups.length > 0) {
        const groupIds = matchedGroups.map((g) => g.id);
        const countRows = await db
          .select({
            mirroredGroupId: mirroredGroupChannels.mirroredGroupId,
            cnt: count(),
          })
          .from(mirroredGroupChannels)
          .where(inArray(mirroredGroupChannels.mirroredGroupId, groupIds))
          .groupBy(mirroredGroupChannels.mirroredGroupId);

        const countByGroupId = new Map<string, number>();
        for (const r of countRows) {
          countByGroupId.set(r.mirroredGroupId, Number(r.cnt) || 0);
        }

        for (const row of matchedGroups) {
          const mirroredChannelCount = countByGroupId.get(row.id) ?? 0;
          groupsByArenaId.set(row.arenaGroupId, {
            imported: true,
            mirroredGroupId: row.id,
            bridgeSyncMode: row.bridgeSyncMode,
            mirroredChannelCount,
            totalChannelCount: Math.max(row.channelCount, mirroredChannelCount),
            lastSyncedAt:
              row.lastSyncedAt?.toISOString() ??
              row.updatedAt?.toISOString() ??
              null,
          });
        }
      }
    }
  }

  if (params.channel) {
    params.channel.localImport =
      channelsByArenaId.get(params.channel.arenaChannelId) ?? null;
  }
  for (const ch of params.channels ?? []) {
    ch.localImport = channelsByArenaId.get(ch.arenaChannelId) ?? null;
  }
  for (const blk of params.blocks ?? []) {
    blk.localImport = blocksByArenaId.get(blk.arenaBlockId) ?? null;
  }
  if (params.group) {
    params.group.localImport = groupsByArenaId.get(params.group.id) ?? null;
  }
  for (const grp of params.groups ?? []) {
    grp.localImport = groupsByArenaId.get(grp.id) ?? null;
  }
}
