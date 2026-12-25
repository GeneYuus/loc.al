import { randomUUID } from "node:crypto";
import type { Block as ArenaBlock, Channel as ArenaChannel } from "@aredotna/sdk";
import {
  formatArenaBridgeError,
  normalizeRemoteBlock,
  normalizeRemoteChannel,
} from "@/lib/arena-bridge-core";
import {
  createArenaV3Client,
  type ArenaV3Client,
} from "@/lib/arena-v3-client";
import {
  detectArenaRemoteCollaboratorCanAdd,
  detectExplicitArenaCollaboratorFromRemoteChannel,
  discoverArenaUserProfileChannels,
} from "@/lib/channel-collaborators";
import {
  getDemoArenaConnectionSummary,
  getDemoArenaResolvedToken,
} from "@/lib/demo-arena-cred";
import {
  cacheDemoDiscoveryBlocks,
  getDemoChannelSyncMap,
  repairDemoBlocks,
  repairDemoSyncedOwnership,
  repairDemoSyncedTimestamps,
  upsertDemoArenaChannelAndBlocks,
  upsertDemoChannelCollaborator,
} from "@/lib/demo-store";
import { isChannelSyncUpToDate } from "@/lib/sync-dedupe";
import type {
  BridgeRemoteBlockPreview,
  SyncRunDirection,
  SyncRunSummary,
} from "@/lib/types";

if (typeof window !== "undefined") {
  throw new Error("demo-arena-sync must never be imported in client code.");
}

const DEMO_SYNC_MAX_CHANNELS = 12;
const DEMO_SYNC_MAX_FOLLOWED_CHANNELS = 6;
const DEMO_SYNC_BLOCKS_PER_CHANNEL = 24;
const DEMO_SYNC_MAX_RUN_HISTORY = 12;

export interface DemoArenaSyncResult {
  run: SyncRunSummary;
  discoveryAdded: number;
  followedSynced: number;
  channelsSkippedUnchanged: number;
  coalesced: boolean;
  notice: string;
}

interface ActiveDemoSyncLock {
  run: SyncRunSummary;
  promise: Promise<DemoArenaSyncResult>;
}

declare global {
  var __localDemoSyncRuns: SyncRunSummary[] | undefined;
  var __localDemoActiveSync: ActiveDemoSyncLock | null | undefined;
}

function getRunHistoryStore(): SyncRunSummary[] {
  if (!globalThis.__localDemoSyncRuns) {
    globalThis.__localDemoSyncRuns = [];
  }
  return globalThis.__localDemoSyncRuns;
}

export function getDemoSyncRuns(): SyncRunSummary[] {
  const history = [...getRunHistoryStore()];
  const active = globalThis.__localDemoActiveSync?.run;
  if (active && !history.some((r) => r.id === active.id)) {
    history.unshift(active);
  }
  return history;
}

export function resetDemoSyncRunsForTests(): void {
  globalThis.__localDemoSyncRuns = [];
  globalThis.__localDemoActiveSync = null;
}

function recordDemoSyncRun(run: SyncRunSummary): void {
  const list = getRunHistoryStore();
  list.unshift(run);
  if (list.length > DEMO_SYNC_MAX_RUN_HISTORY) {
    list.length = DEMO_SYNC_MAX_RUN_HISTORY;
  }
}

function isArenaChannelObject(item: unknown): item is ArenaChannel {
  if (!item || typeof item !== "object") return false;
  const rec = item as Record<string, unknown>;
  return (
    typeof rec.id === "number" &&
    typeof rec.slug === "string" &&
    (rec.type === "Channel" || rec.base_type === "Channel")
  );
}

function isArenaBlockObject(item: unknown): item is ArenaBlock {
  if (!item || typeof item !== "object") return false;
  const rec = item as Record<string, unknown>;
  return (
    typeof rec.id === "number" &&
    rec.type !== "Channel" &&
    rec.base_type !== "Channel"
  );
}

/**
 * Executes an on-demand live Are.na API v3 pull sync into the local `.loc-al-demo/` vault.
 * - Single-flight locked: concurrent calls reuse the active run instead of double syncing.
 * - Incremental freshness gate: unchanged channels (`remote.updated_at <= local.lastSyncedAt`)
 *   are skipped with zero `channels.contents` API draws unless `forceFull` is set.
 * - Syncs the user's own channels plus up to 6 recently updated followed channels owned by
 *   other Are.na users (under their own remote user accounts), and caches 1 page of
 *   network feed items for Discovery.
 */
export async function runDemoArenaSync(
  direction: SyncRunDirection = "pull",
  options?: {
    client?: ArenaV3Client;
    maxChannels?: number;
    perChannel?: number;
    forceFull?: boolean;
  }
): Promise<DemoArenaSyncResult> {
  // Single-flight lock: ignore duplicate sync requests while a sync is already running
  const activeLock = globalThis.__localDemoActiveSync;
  if (activeLock) {
    return {
      run: { ...activeLock.run },
      discoveryAdded: 0,
      followedSynced: 0,
      channelsSkippedUnchanged: 0,
      coalesced: true,
      notice: "Sync already in progress — reusing active run.",
    };
  }

  const resolved = getDemoArenaResolvedToken();
  const connSummary = getDemoArenaConnectionSummary();

  if (!options?.client && !resolved.token) {
    throw new Error(
      "Connect an Are.na Personal Access Token first to sync your channels and blocks."
    );
  }

  const client =
    options?.client ??
    createArenaV3Client({ resolved, bypassCache: true });
  const maxChannels = Math.min(
    DEMO_SYNC_MAX_CHANNELS,
    Math.max(1, options?.maxChannels ?? DEMO_SYNC_MAX_CHANNELS)
  );
  const perChannel = Math.min(
    DEMO_SYNC_BLOCKS_PER_CHANNEL,
    Math.max(1, options?.perChannel ?? DEMO_SYNC_BLOCKS_PER_CHANNEL)
  );
  const forceFull = Boolean(options?.forceFull);

  const startedAt = new Date().toISOString();
  const run: SyncRunSummary = {
    id: randomUUID(),
    userId: "00000000-0000-4000-8000-000000000001",
    direction,
    status: "running",
    channelsSynced: 0,
    blocksPulled: 0,
    blocksPushed: 0,
    mediaArchived: 0,
    errorSummary: null,
    startedAt,
    finishedAt: null,
  };

  const execute = async (): Promise<DemoArenaSyncResult> => {
    let discoveryAdded = 0;
    let followedSynced = 0;
    let channelsSkippedUnchanged = 0;

    try {
      const existingChannelMap = await getDemoChannelSyncMap();
      const me = await client.me.get();
      const targetSlug = me.slug || connSummary?.arenaUsername;
      const myArenaUserId = me.id ?? connSummary?.arenaUserId ?? null;
      if (!targetSlug) {
        throw new Error("Unable to determine your Are.na username from /v3/me.");
      }

      const discovered = await discoverArenaUserProfileChannels(
        client,
        targetSlug,
        {
          per: Math.min(maxChannels, 50),
          maxUserPages: 2,
          maxSearchPages: 2,
          maxGroups: 15,
          maxGroupPages: 2,
          pageDelayMs: 0,
        }
      );

      const seenChannelIds = new Set<number>();
      const remoteChannels = discovered.channels
        .filter(isArenaChannelObject)
        .slice(0, maxChannels);

      for (const remoteChannel of remoteChannels) {
        seenChannelIds.add(remoteChannel.id);
        const existing = existingChannelMap.get(remoteChannel.id);

        if (existing && existing.bridgeSyncMode === "none") {
          channelsSkippedUnchanged += 1;
          continue;
        }
        const remoteBlockCount =
          typeof remoteChannel.counts?.blocks === "number"
            ? remoteChannel.counts.blocks
            : typeof remoteChannel.counts?.contents === "number"
              ? remoteChannel.counts.contents
              : null;
        if (
          existing &&
          isChannelSyncUpToDate({
            remoteUpdatedAt: remoteChannel.updated_at,
            localLastSyncedAt: existing.lastSyncedAt,
            forceFull,
            needsTimestampRepair: existing.needsTimestampRepair,
            needsPositionRepair: existing.needsPositionRepair,
            remoteBlockCount:
              remoteBlockCount !== null
                ? Math.min(remoteBlockCount, perChannel)
                : null,
            localBlockCount: existing.blockCount,
          })
        ) {
          const normCheck = normalizeRemoteChannel(remoteChannel);
          const isExternalProfileChannel =
            (myArenaUserId !== null &&
              normCheck.ownerArenaUserId !== null &&
              normCheck.ownerArenaUserId !== myArenaUserId) ||
            (Boolean(normCheck.ownerSlug) &&
              normCheck.ownerSlug?.toLowerCase() !== targetSlug.toLowerCase());
          if (isExternalProfileChannel) {
            await upsertDemoChannelCollaborator({
              channelId: existing.id,
              canAddBlocks: detectArenaRemoteCollaboratorCanAdd(remoteChannel, {
                fromUserProfileContents: true,
              }),
            });
          }
          channelsSkippedUnchanged += 1;
          continue;
        }

        const normalizedChannel = normalizeRemoteChannel(remoteChannel);
        const contentsRes = await client.channels.contents(remoteChannel.id, {
          per: perChannel,
          sort: "position_desc",
        });

        const remoteBlocks: BridgeRemoteBlockPreview[] = [];
        for (const entry of contentsRes.data ?? []) {
          if (isArenaBlockObject(entry)) {
            remoteBlocks.push(normalizeRemoteBlock(entry));
          }
        }

        const upserted = await upsertDemoArenaChannelAndBlocks({
          channel: normalizedChannel,
          blocks: remoteBlocks,
          syncMode:
            direction === "bidirectional" ? "bidirectional" : "pull_mirror",
          myArenaUserId,
          myArenaSlug: targetSlug,
        });

        if (upserted.channel.isOwnChannel === false) {
          await upsertDemoChannelCollaborator({
            channelId: upserted.channel.id,
            canAddBlocks: detectArenaRemoteCollaboratorCanAdd(remoteChannel, {
              fromUserProfileContents: true,
            }),
          });
        }

        run.channelsSynced += 1;
        run.blocksPulled += upserted.blocksUpserted;
      }

      // Also pull up to 6 recently updated followed channels owned by other Are.na users
      // under their own remote user accounts (always read-only pull_mirror)
      try {
        const followingRes = await client.users.following(targetSlug, {
          per: 20,
        });
        const followedOtherChannels = (followingRes.data ?? [])
          .filter(isArenaChannelObject)
          .filter((ch) => {
            if (seenChannelIds.has(ch.id)) return false;
            const normalized = normalizeRemoteChannel(ch);
            if (
              myArenaUserId !== null &&
              normalized.ownerArenaUserId === myArenaUserId
            ) {
              return false;
            }
            if (
              normalized.ownerSlug &&
              normalized.ownerSlug.toLowerCase() === targetSlug.toLowerCase()
            ) {
              return false;
            }
            return true;
          })
          .sort((a, b) =>
            (b.updated_at || "").localeCompare(a.updated_at || "")
          )
          .slice(0, DEMO_SYNC_MAX_FOLLOWED_CHANNELS);

        for (const remoteChannel of followedOtherChannels) {
          const existing = existingChannelMap.get(remoteChannel.id);
          if (existing && existing.bridgeSyncMode === "none") {
            channelsSkippedUnchanged += 1;
            continue;
          }
          const remoteFollowedCount =
            typeof remoteChannel.counts?.blocks === "number"
              ? remoteChannel.counts.blocks
              : typeof remoteChannel.counts?.contents === "number"
                ? remoteChannel.counts.contents
                : null;
          const followedPer = Math.min(perChannel, 16);
          if (
            existing &&
            isChannelSyncUpToDate({
              remoteUpdatedAt: remoteChannel.updated_at,
              localLastSyncedAt: existing.lastSyncedAt,
              forceFull,
              needsTimestampRepair: existing.needsTimestampRepair,
              needsPositionRepair: existing.needsPositionRepair,
              remoteBlockCount:
                remoteFollowedCount !== null
                  ? Math.min(remoteFollowedCount, followedPer)
                  : null,
              localBlockCount: existing.blockCount,
            })
          ) {
            channelsSkippedUnchanged += 1;
            continue;
          }

          const normalizedChannel = normalizeRemoteChannel(remoteChannel);
          const contentsRes = await client.channels.contents(remoteChannel.id, {
            per: followedPer,
            sort: "position_desc",
          });

          const remoteBlocks: BridgeRemoteBlockPreview[] = [];
          for (const entry of contentsRes.data ?? []) {
            if (isArenaBlockObject(entry)) {
              remoteBlocks.push(normalizeRemoteBlock(entry));
            }
          }

          const upserted = await upsertDemoArenaChannelAndBlocks({
            channel: normalizedChannel,
            blocks: remoteBlocks,
            syncMode: "pull_mirror",
            myArenaUserId,
            myArenaSlug: targetSlug,
          });

          followedSynced += 1;
          run.channelsSynced += 1;
          run.blocksPulled += upserted.blocksUpserted;
        }
      } catch {
        // Non-fatal: followed channel sync is opportunistic
      }

      // Also pull 1 page of the user's live Are.na network feed (excluding own actions) for Discovery
      try {
        const { normalizeArenaActivity } = await import("@/lib/arena-mirror");
        const feedRes = await client.me.feed({ limit: 30 });
        const feedBlocks: BridgeRemoteBlockPreview[] = (feedRes.data ?? [])
          .map((activity) => normalizeArenaActivity(activity))
          .filter((entry) => {
            if (!entry.block) return false;
            if (
              myArenaUserId !== null &&
              entry.actor.id !== null &&
              entry.actor.id === myArenaUserId
            ) {
              return false;
            }
            if (
              entry.actor.slug &&
              entry.actor.slug.toLowerCase() === targetSlug.toLowerCase()
            ) {
              return false;
            }
            return true;
          })
          .map((entry) => entry.block!);

        if (feedBlocks.length > 0) {
          discoveryAdded = await cacheDemoDiscoveryBlocks(feedBlocks);
        }
      } catch {
        // Non-fatal: feed caching is opportunistic
      }

      // Run idempotent ownership, timestamp & media-type repairs so legacy synced records stay canonical
      await repairDemoSyncedOwnership().catch(() => undefined);
      await repairDemoSyncedTimestamps().catch(() => undefined);
      await repairDemoBlocks().catch(() => undefined);

      run.status = "completed";
      run.finishedAt = new Date().toISOString();
      recordDemoSyncRun(run);

      let notice: string;
      if (run.channelsSynced > 0) {
        notice = `Synced ${run.channelsSynced} channel${run.channelsSynced === 1 ? "" : "s"}${followedSynced > 0 ? ` (${followedSynced} followed network)` : ""} and ${run.blocksPulled} block${run.blocksPulled === 1 ? "" : "s"} from Are.na.${channelsSkippedUnchanged > 0 ? ` Skipped ${channelsSkippedUnchanged} unchanged channel${channelsSkippedUnchanged === 1 ? "" : "s"}.` : ""}${discoveryAdded > 0 ? ` Cached ${discoveryAdded} network feed items for Explore.` : ""}`;
      } else if (channelsSkippedUnchanged > 0) {
        notice = `Already up to date — ${channelsSkippedUnchanged} unchanged channel${channelsSkippedUnchanged === 1 ? "" : "s"} skipped with zero duplicate API draws.`;
      } else {
        notice =
          "Connected to Are.na. No channels were returned for this account yet.";
      }

      return {
        run,
        discoveryAdded,
        followedSynced,
        channelsSkippedUnchanged,
        coalesced: false,
        notice,
      };
    } catch (err) {
      const formatted = formatArenaBridgeError(err);
      run.status = "failed";
      run.errorSummary = formatted.message;
      run.finishedAt = new Date().toISOString();
      recordDemoSyncRun(run);
      throw new Error(formatted.message);
    } finally {
      if (globalThis.__localDemoActiveSync?.run.id === run.id) {
        globalThis.__localDemoActiveSync = null;
      }
    }
  };

  const promise = execute();
  globalThis.__localDemoActiveSync = { run, promise };
  return promise;
}

/**
 * Performs an immediate, cache-bypassing live refresh of a single Are.na channel
 * in Demo Mode, pulling top-of-board `position_desc` blocks directly from Are.na
 * and updating both blocks and canonical positions in `.loc-al-demo/store.json`.
 */
export async function refreshDemoArenaChannel(params: {
  channelIdentifier: string | number;
  syncMode?: "pull_mirror" | "bidirectional";
  per?: number;
  client?: ArenaV3Client;
}): Promise<{
  blocksPulled: number;
  newBlocksCount: number;
  updatedPositionsCount: number;
  channelTitle: string;
  channelSlug: string;
  lastSyncedAt: string;
}> {
  const resolved = getDemoArenaResolvedToken();
  const connSummary = getDemoArenaConnectionSummary();
  const client =
    params.client ??
    createArenaV3Client({
      resolved,
      mode: "interactive",
      bypassCache: true,
    });
  const per = Math.min(50, Math.max(1, params.per ?? 48));

  const [remoteChannel, contentsRes] = await Promise.all([
    client.channels.get(params.channelIdentifier),
    client.channels.contents(params.channelIdentifier, {
      page: 1,
      per,
      sort: "position_desc",
    }),
  ]);

  const normalizedChannel = normalizeRemoteChannel(remoteChannel);
  const remoteBlocks: BridgeRemoteBlockPreview[] = [];
  for (const entry of contentsRes.data ?? []) {
    if (isArenaBlockObject(entry)) {
      remoteBlocks.push(normalizeRemoteBlock(entry));
    }
  }

  const upserted = await upsertDemoArenaChannelAndBlocks({
    channel: normalizedChannel,
    blocks: remoteBlocks,
    syncMode: params.syncMode ?? "pull_mirror",
    myArenaUserId: connSummary?.arenaUserId ?? null,
    myArenaSlug: connSummary?.arenaUsername ?? null,
  });

  if (upserted.channel.isOwnChannel === false) {
    const explicitCollab = detectExplicitArenaCollaboratorFromRemoteChannel(
      remoteChannel as unknown as Parameters<
        typeof detectExplicitArenaCollaboratorFromRemoteChannel
      >[0]
    );
    if (explicitCollab.isCollaborator) {
      await upsertDemoChannelCollaborator({
        channelId: upserted.channel.id,
        canAddBlocks: explicitCollab.canAddBlocks,
      });
    }
  }

  await repairDemoBlocks().catch(() => undefined);

  return {
    blocksPulled: upserted.blocksUpserted,
    newBlocksCount: upserted.newConnectionsCount,
    updatedPositionsCount: upserted.updatedPositionsCount,
    channelTitle: upserted.channel.title,
    channelSlug: upserted.channel.slug,
    lastSyncedAt: upserted.channel.lastSyncedAt ?? new Date().toISOString(),
  };
}

/**
 * Discovers and reconciles collaborative channels for the connected Demo Mode
 * owner directly from Are.na, pulling initial blocks for any newly discovered
 * collaborative channel so it renders immediately on the Profile Channels tab.
 */
export async function reconcileDemoOwnerCollaborativeChannels(params: {
  arenaUsername: string;
  myArenaUserId?: number | null;
  client: ArenaV3Client;
  maxNewChannelPulls?: number;
}): Promise<{
  discoveredCount: number;
  reconciledCollaborators: number;
  newlyDiscoveredChannels: number;
}> {
  const discovered = await discoverArenaUserProfileChannels<ArenaChannel>(
    params.client,
    params.arenaUsername,
    {
      per: 50,
      maxUserPages: 3,
      maxSearchPages: 2,
      maxGroups: 15,
      maxGroupPages: 2,
      pageDelayMs: 0,
    }
  );

  if (discovered.channels.length === 0) {
    return {
      discoveredCount: 0,
      reconciledCollaborators: 0,
      newlyDiscoveredChannels: 0,
    };
  }

  const existingChannelMap = await getDemoChannelSyncMap();
  const maxNewPulls = Math.max(1, params.maxNewChannelPulls ?? 6);
  let reconciledCollaborators = 0;
  let newlyDiscoveredChannels = 0;

  for (const remoteChannel of discovered.channels) {
    if (!isArenaChannelObject(remoteChannel)) continue;
    const normalized = normalizeRemoteChannel(remoteChannel);
    const isExternal =
      (typeof params.myArenaUserId === "number" &&
        normalized.ownerArenaUserId !== null &&
        normalized.ownerArenaUserId !== params.myArenaUserId) ||
      (Boolean(normalized.ownerSlug) &&
        normalized.ownerSlug?.toLowerCase() !==
          params.arenaUsername.trim().toLowerCase());

    if (!isExternal) continue;

    const existing = existingChannelMap.get(remoteChannel.id);
    if (existing) {
      await upsertDemoChannelCollaborator({
        channelId: existing.id,
        canAddBlocks: detectArenaRemoteCollaboratorCanAdd(remoteChannel, {
          fromUserProfileContents: true,
        }),
      });
      reconciledCollaborators += 1;
      continue;
    }

    if (newlyDiscoveredChannels >= maxNewPulls) {
      continue;
    }

    const remoteBlocks: BridgeRemoteBlockPreview[] = [];
    try {
      const contentsRes = await params.client.channels.contents(
        remoteChannel.id,
        {
          per: DEMO_SYNC_BLOCKS_PER_CHANNEL,
          sort: "position_desc",
        }
      );
      for (const entry of contentsRes.data ?? []) {
        if (isArenaBlockObject(entry)) {
          remoteBlocks.push(normalizeRemoteBlock(entry));
        }
      }
    } catch {
      // Still register the collaborative channel even if block fetch fails
    }

    const upserted = await upsertDemoArenaChannelAndBlocks({
      channel: normalized,
      blocks: remoteBlocks,
      syncMode: "pull_mirror",
      myArenaUserId: params.myArenaUserId ?? null,
      myArenaSlug: params.arenaUsername,
    });

    await upsertDemoChannelCollaborator({
      channelId: upserted.channel.id,
      canAddBlocks: detectArenaRemoteCollaboratorCanAdd(remoteChannel, {
        fromUserProfileContents: true,
      }),
    });
    reconciledCollaborators += 1;
    newlyDiscoveredChannels += 1;
  }

  return {
    discoveredCount: discovered.channels.length,
    reconciledCollaborators,
    newlyDiscoveredChannels,
  };
}


