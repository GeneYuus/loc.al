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
  getDemoArenaConnectionSummary,
  getDemoArenaResolvedToken,
} from "@/lib/demo-arena-cred";
import {
  cacheDemoDiscoveryBlocks,
  upsertDemoArenaChannelAndBlocks,
} from "@/lib/demo-store";
import type {
  BridgeRemoteBlockPreview,
  SyncRunDirection,
  SyncRunSummary,
} from "@/lib/types";

if (typeof window !== "undefined") {
  throw new Error("demo-arena-sync must never be imported in client code.");
}

const DEMO_SYNC_MAX_CHANNELS = 12;
const DEMO_SYNC_BLOCKS_PER_CHANNEL = 24;
const DEMO_SYNC_MAX_RUN_HISTORY = 12;

declare global {
  var __localDemoSyncRuns: SyncRunSummary[] | undefined;
}

function getRunHistoryStore(): SyncRunSummary[] {
  if (!globalThis.__localDemoSyncRuns) {
    globalThis.__localDemoSyncRuns = [];
  }
  return globalThis.__localDemoSyncRuns;
}

export function getDemoSyncRuns(): SyncRunSummary[] {
  return [...getRunHistoryStore()];
}

export function resetDemoSyncRunsForTests(): void {
  globalThis.__localDemoSyncRuns = [];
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
 * Bounded to the user's 12 most recently updated channels (24 blocks each) + 1 page of
 * Are.na feed items for Discovery, respecting Are.na rate limits and preview RAM limits.
 */
export async function runDemoArenaSync(
  direction: SyncRunDirection = "pull",
  options?: {
    client?: ArenaV3Client;
    maxChannels?: number;
    perChannel?: number;
  }
): Promise<{
  run: SyncRunSummary;
  discoveryAdded: number;
  notice: string;
}> {
  const resolved = getDemoArenaResolvedToken();
  const connSummary = getDemoArenaConnectionSummary();

  if (!options?.client && !resolved.token) {
    throw new Error(
      "Connect an Are.na Personal Access Token first to sync your channels and blocks."
    );
  }

  const client = options?.client ?? createArenaV3Client({ resolved });
  const maxChannels = Math.min(
    DEMO_SYNC_MAX_CHANNELS,
    Math.max(1, options?.maxChannels ?? DEMO_SYNC_MAX_CHANNELS)
  );
  const perChannel = Math.min(
    DEMO_SYNC_BLOCKS_PER_CHANNEL,
    Math.max(1, options?.perChannel ?? DEMO_SYNC_BLOCKS_PER_CHANNEL)
  );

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

  let discoveryAdded = 0;

  try {
    const me = await client.me.get();
    const targetSlug = me.slug || connSummary?.arenaUsername;
    if (!targetSlug) {
      throw new Error("Unable to determine your Are.na username from /v3/me.");
    }

    const userContents = await client.users.contents(targetSlug, {
      type: "Channel",
      per: maxChannels,
      sort: "updated_at_desc",
    });

    const remoteChannels = (userContents.data ?? [])
      .filter(isArenaChannelObject)
      .slice(0, maxChannels);

    for (const remoteChannel of remoteChannels) {
      const normalizedChannel = normalizeRemoteChannel(remoteChannel);
      const contentsRes = await client.channels.contents(remoteChannel.id, {
        per: perChannel,
        sort: "position_asc",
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
        syncMode: direction === "bidirectional" ? "bidirectional" : "pull_mirror",
      });

      run.channelsSynced += 1;
      run.blocksPulled += upserted.blocksUpserted;
    }

    // Also pull 1 page of the user's live Are.na feed to populate Discovery
    try {
      const { normalizeArenaActivity } = await import("@/lib/arena-mirror");
      const feedRes = await client.me.feed({ limit: 20 });
      const feedBlocks: BridgeRemoteBlockPreview[] = (feedRes.data ?? [])
        .map((activity) => normalizeArenaActivity(activity).block)
        .filter((b): b is BridgeRemoteBlockPreview => b !== null);
      if (feedBlocks.length > 0) {
        discoveryAdded = await cacheDemoDiscoveryBlocks(feedBlocks);
      }
    } catch {
      // Non-fatal: feed caching is opportunistic
    }

    run.status = "completed";
    run.finishedAt = new Date().toISOString();
    recordDemoSyncRun(run);

    const notice =
      run.channelsSynced > 0
        ? `Synced ${run.channelsSynced} channel${run.channelsSynced === 1 ? "" : "s"} and ${run.blocksPulled} block${run.blocksPulled === 1 ? "" : "s"} from Are.na.${discoveryAdded > 0 ? ` Cached ${discoveryAdded} feed items for Discovery.` : ""}`
        : "Connected to Are.na. No channels were returned for this account yet.";

    return { run, discoveryAdded, notice };
  } catch (err) {
    const formatted = formatArenaBridgeError(err);
    run.status = "failed";
    run.errorSummary = formatted.message;
    run.finishedAt = new Date().toISOString();
    recordDemoSyncRun(run);
    throw new Error(formatted.message);
  }
}
