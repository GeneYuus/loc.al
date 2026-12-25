import { Queue, type ConnectionOptions, type Job } from "bullmq";
import Redis from "ioredis";
import { getRedisUrl } from "@/lib/arena-bridge-core";
import { closeArenaLockRedis } from "@/lib/arena-deadlock-retry";
import {
  buildActiveUserSyncJobId,
  buildBlockMirrorJobId,
  buildChannelSyncJobId,
  buildGroupSyncJobId,
} from "@/lib/sync-dedupe";
import type {
  BridgeJobName,
  BridgeJobProgress,
  BridgeJobStatus,
} from "@/lib/types";

if (typeof window !== "undefined") {
  throw new Error("queue.ts must never be imported in client code.");
}

export const ARENA_INTERACTIVE_QUEUE_NAME = "arena-interactive";
export const ARENA_SYNC_QUEUE_NAME = "arena-sync";
export const ARENA_BRIDGE_QUEUE_NAME = ARENA_SYNC_QUEUE_NAME;

export interface BridgeBlockJobData {
  arenaBlockId: number;
  localChannelIds: string[];
  actorUserId?: string | null;
  preSyncedConnections?: Record<string, number>;
}

export interface SyncChannelJobData {
  channelInput: string;
  targetLocalChannelId?: string | null;
  syncMode: "pull_mirror" | "bidirectional";
  actorUserId?: string | null;
  bypassCache?: boolean;
}

export interface SyncGroupJobData {
  userId: string;
  groupSlugOrId: string;
  syncMode: "pull_mirror" | "none";
  bypassCache?: boolean;
}

export interface PushToArenaJobData {
  localBlockId: string;
  targetArenaChannel: string;
  actorUserId?: string | null;
}

export interface SyncUserJobData {
  userId: string;
  syncRunId?: string | null;
  forceFull?: boolean;
  bypassCache?: boolean;
}

export interface SyncPeriodicSweepJobData {
  triggeredAt?: string;
}

export interface AutoPruneAccountJobData {
  userId: string;
}

export interface DiscoveryCacheGcJobData {
  triggeredAt?: string;
}

export interface DiscoveryMinifluxSyncJobData {
  triggeredAt?: string;
}

export interface ReclaimMediaJobData {
  candidatePaths: string[];
  reason?: string;
}

export interface BackfillVaultUpgradeJobData {
  forceCachePurge?: boolean;
  reason?: string;
}

export type ArenaBridgeJobData =
  | BridgeBlockJobData
  | SyncChannelJobData
  | SyncGroupJobData
  | PushToArenaJobData
  | SyncUserJobData
  | SyncPeriodicSweepJobData
  | AutoPruneAccountJobData
  | DiscoveryCacheGcJobData
  | DiscoveryMinifluxSyncJobData
  | ReclaimMediaJobData
  | BackfillVaultUpgradeJobData;

export class RedisUnavailableError extends Error {
  readonly code = "REDIS_UNAVAILABLE";
  constructor(
    message = "Redis 7 is not reachable. Start Redis and the loc.al BullMQ worker (REDIS_URL) to queue bridge sync and mirroring jobs."
  ) {
    super(message);
    this.name = "RedisUnavailableError";
  }
}

export function parseRedisConnectionOptions(
  redisUrl = getRedisUrl()
): ConnectionOptions {
  const parsed = new URL(redisUrl);
  const dbIndex =
    parsed.pathname && parsed.pathname.length > 1
      ? Number(parsed.pathname.slice(1))
      : undefined;

  return {
    host: parsed.hostname || "127.0.0.1",
    port: parsed.port ? Number(parsed.port) : 6379,
    ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
    ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    ...(Number.isInteger(dbIndex) && dbIndex !== undefined && dbIndex >= 0
      ? { db: dbIndex }
      : {}),
    ...(parsed.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  };
}

const REDIS_HEALTH_TTL_MS = 5_000;

const globalForQueue = globalThis as typeof globalThis & {
  __locAlArenaInteractiveQueue?: Queue;
  __locAlArenaSyncQueue?: Queue;
  __locAlHealthRedis?: Redis;
  __locAlRedisHealthOkUntil?: number;
};

function getHealthRedisClient(): Redis {
  if (!globalForQueue.__locAlHealthRedis) {
    const client = new Redis(getRedisUrl(), {
      lazyConnect: true,
      connectTimeout: 1500,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    client.on("error", () => {
      // Prevent unhandled error event emissions when Redis is down.
      globalForQueue.__locAlRedisHealthOkUntil = 0;
    });
    client.on("close", () => {
      globalForQueue.__locAlRedisHealthOkUntil = 0;
    });
    globalForQueue.__locAlHealthRedis = client;
  }
  return globalForQueue.__locAlHealthRedis;
}

/**
 * Fast-fail Redis reachability probe reusing a singleton socket with a 5-second
 * ping TTL so API routes avoid per-request TCP connection churn while still
 * returning HTTP 503 immediately when Redis is offline.
 */
export async function assertRedisAvailable(): Promise<void> {
  const now = Date.now();
  const cachedUntil = globalForQueue.__locAlRedisHealthOkUntil ?? 0;
  const existing = globalForQueue.__locAlHealthRedis;
  if (existing && existing.status === "ready" && now < cachedUntil) {
    return;
  }

  let client = getHealthRedisClient();
  if (client.status === "end") {
    globalForQueue.__locAlHealthRedis = undefined;
    client = getHealthRedisClient();
  }

  try {
    if (client.status === "wait") {
      await client.connect();
    }
    const pong = await client.ping();
    if (pong !== "PONG") {
      globalForQueue.__locAlRedisHealthOkUntil = 0;
      throw new RedisUnavailableError();
    }
    globalForQueue.__locAlRedisHealthOkUntil = Date.now() + REDIS_HEALTH_TTL_MS;
  } catch (error) {
    globalForQueue.__locAlRedisHealthOkUntil = 0;
    if (client.status !== "ready") {
      try {
        client.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      globalForQueue.__locAlHealthRedis = undefined;
    }
    if (error instanceof RedisUnavailableError) {
      throw error;
    }
    throw new RedisUnavailableError();
  }
}

export async function closeQueueConnections(): Promise<void> {
  globalForQueue.__locAlRedisHealthOkUntil = 0;

  const interactiveQueue = globalForQueue.__locAlArenaInteractiveQueue;
  globalForQueue.__locAlArenaInteractiveQueue = undefined;
  if (interactiveQueue) {
    await interactiveQueue.close().catch(() => {});
  }

  const syncQueue = globalForQueue.__locAlArenaSyncQueue;
  globalForQueue.__locAlArenaSyncQueue = undefined;
  if (syncQueue) {
    await syncQueue.close().catch(() => {});
  }

  const healthRedis = globalForQueue.__locAlHealthRedis;
  globalForQueue.__locAlHealthRedis = undefined;
  if (healthRedis) {
    await healthRedis.quit().catch(() => {
      healthRedis.disconnect();
    });
  }

  await closeArenaLockRedis().catch(() => {});
}

function createNamedQueue(queueName: string): Queue {
  const queue = new Queue(queueName, {
    connection: parseRedisConnectionOptions(),
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 3000,
      },
      removeOnComplete: {
        count: 100,
        age: 86_400,
      },
      removeOnFail: {
        count: 100,
        age: 86_400,
      },
    },
  });
  queue.on("error", () => {
    // Errors are surfaced cleanly via assertRedisAvailable() on route calls.
  });
  return queue;
}

export function getArenaInteractiveQueue(): Queue {
  if (!globalForQueue.__locAlArenaInteractiveQueue) {
    globalForQueue.__locAlArenaInteractiveQueue = createNamedQueue(
      ARENA_INTERACTIVE_QUEUE_NAME
    );
  }
  return globalForQueue.__locAlArenaInteractiveQueue;
}

export function getArenaSyncQueue(): Queue {
  if (!globalForQueue.__locAlArenaSyncQueue) {
    globalForQueue.__locAlArenaSyncQueue = createNamedQueue(ARENA_SYNC_QUEUE_NAME);
  }
  return globalForQueue.__locAlArenaSyncQueue;
}

export function getArenaBridgeQueue(): Queue {
  return getArenaSyncQueue();
}

function normalizeJobProgress(raw: unknown): BridgeJobProgress | number {
  if (typeof raw === "number") return raw;
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    return {
      phase: typeof record.phase === "string" ? record.phase : "running",
      processed: typeof record.processed === "number" ? record.processed : 0,
      total: typeof record.total === "number" ? record.total : 0,
      percent: typeof record.percent === "number" ? record.percent : 0,
      message: typeof record.message === "string" ? record.message : "",
    };
  }
  return 0;
}

async function serializeJob(job: Job): Promise<BridgeJobStatus> {
  const state = await job.getState();
  const validName: BridgeJobName =
    job.name === "bridge-block" ||
    job.name === "sync-channel" ||
    job.name === "sync-group" ||
    job.name === "push-to-arena" ||
    job.name === "sync-user-pull" ||
    job.name === "sync-user-push" ||
    job.name === "sync-user-bidirectional" ||
    job.name === "sync-periodic-sweep" ||
    job.name === "auto-prune-account" ||
    job.name === "discovery-cache-gc" ||
    job.name === "discovery-miniflux-sync" ||
    job.name === "reclaim-media" ||
    job.name === "backfill-vault-upgrade"
      ? job.name
      : "bridge-block";

  return {
    jobId: String(job.id ?? ""),
    name: validName,
    state: state as BridgeJobStatus["state"],
    progress: normalizeJobProgress(job.progress),
    result:
      job.returnvalue && typeof job.returnvalue === "object"
        ? (job.returnvalue as Record<string, unknown>)
        : null,
    failedReason: job.failedReason ?? null,
    createdAt: job.timestamp,
    finishedAt: job.finishedOn ?? null,
    data:
      job.data && typeof job.data === "object"
        ? (job.data as Record<string, unknown>)
        : undefined,
  };
}

function isLiveJobState(state: string): boolean {
  return (
    state === "active" ||
    state === "waiting" ||
    state === "delayed" ||
    state === "prioritized" ||
    state === "waiting-children"
  );
}

async function findLiveJobByIds(
  queue: Queue,
  jobIds: string[]
): Promise<Job | null> {
  for (const id of jobIds) {
    const existing = await queue.getJob(id);
    if (!existing) continue;
    const state = await existing.getState();
    if (isLiveJobState(state)) {
      return existing;
    }
    await existing.remove().catch(() => {});
  }
  return null;
}

function buildUserSyncDedupeJobIds(userId: string): string[] {
  return [
    buildActiveUserSyncJobId(userId),
    `autopilot-sync-${userId}`,
    `debounced-push-${userId}`,
    `debounced-push-followup-${userId}`,
  ];
}

export async function enqueueBridgeBlock(
  data: BridgeBlockJobData
): Promise<BridgeJobStatus & { coalesced?: boolean }> {
  await assertRedisAvailable();
  const queue = getArenaInteractiveQueue();
  const jobId = buildBlockMirrorJobId(data.arenaBlockId);
  const existing = await findLiveJobByIds(queue, [jobId]);
  if (existing) {
    return { ...(await serializeJob(existing)), coalesced: true };
  }
  const job = await queue.add("bridge-block", data, { jobId });
  return { ...(await serializeJob(job)), coalesced: false };
}

export async function enqueueSyncChannel(
  data: SyncChannelJobData
): Promise<BridgeJobStatus & { coalesced?: boolean }> {
  await assertRedisAvailable();
  const queue = getArenaSyncQueue();
  const jobId = buildChannelSyncJobId(data.channelInput);
  const existing = await findLiveJobByIds(queue, [jobId]);
  if (existing) {
    return { ...(await serializeJob(existing)), coalesced: true };
  }
  const job = await queue.add("sync-channel", data, { jobId });
  return { ...(await serializeJob(job)), coalesced: false };
}

export async function enqueueSyncGroup(
  data: SyncGroupJobData
): Promise<BridgeJobStatus & { coalesced?: boolean }> {
  await assertRedisAvailable();
  const queue = getArenaSyncQueue();
  const jobId = buildGroupSyncJobId(data.userId, data.groupSlugOrId);
  const existing = await findLiveJobByIds(queue, [jobId]);
  if (existing) {
    return { ...(await serializeJob(existing)), coalesced: true };
  }
  const job = await queue.add("sync-group", data, { jobId });
  return { ...(await serializeJob(job)), coalesced: false };
}

/**
 * Best-effort cancellation of any waiting or delayed `sync-group` jobs
 * targeting a mirrored group that is being removed locally.
 */
export async function cancelQueuedSyncGroupJobs(
  userId: string,
  identifiers: ReadonlyArray<string | number | null | undefined>
): Promise<number> {
  const uniqueIds = Array.from(
    new Set(
      identifiers
        .filter(
          (val): val is string | number =>
            val !== null &&
            val !== undefined &&
            String(val).trim().length > 0
        )
        .map((val) => buildGroupSyncJobId(userId, String(val)))
    )
  );
  if (uniqueIds.length === 0) return 0;

  try {
    await assertRedisAvailable();
    const queue = getArenaSyncQueue();
    let removed = 0;

    for (const jobId of uniqueIds) {
      const existing = await queue.getJob(jobId);
      if (!existing) continue;
      const state = await existing.getState();
      if (
        state === "waiting" ||
        state === "delayed" ||
        state === "prioritized" ||
        state === "waiting-children"
      ) {
        await existing.remove().catch(() => {});
        removed += 1;
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

/**
 * Best-effort cancellation of any waiting or delayed `sync-channel` jobs
 * targeting a channel that is being deleted locally. Never throws if Redis is offline.
 */
export async function cancelQueuedSyncChannelJobs(
  identifiers: ReadonlyArray<string | number | null | undefined>
): Promise<number> {
  const uniqueIds = Array.from(
    new Set(
      identifiers
        .filter((val): val is string | number => val !== null && val !== undefined && String(val).trim().length > 0)
        .map((val) => buildChannelSyncJobId(String(val)))
    )
  );
  if (uniqueIds.length === 0) return 0;

  try {
    await assertRedisAvailable();
    const queue = getArenaSyncQueue();
    let removed = 0;

    for (const jobId of uniqueIds) {
      const existing = await queue.getJob(jobId);
      if (!existing) continue;
      const state = await existing.getState();
      if (
        state === "waiting" ||
        state === "delayed" ||
        state === "prioritized" ||
        state === "waiting-children"
      ) {
        await existing.remove().catch(() => {});
        removed += 1;
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

/**
 * Enqueues a background BullMQ job to safely re-check and unlink unreferenced
 * media files on disk after a large channel deletion. Returns `false` if Redis
 * is offline so the caller can fall back to an in-process detached sweep.
 */
export async function enqueueReclaimMedia(
  data: ReclaimMediaJobData
): Promise<boolean> {
  if (!data.candidatePaths || data.candidatePaths.length === 0) {
    return true;
  }
  try {
    await assertRedisAvailable();
    const queue = getArenaInteractiveQueue();
    await queue.add("reclaim-media", data, {
      attempts: 2,
      backoff: {
        type: "exponential",
        delay: 5_000,
      },
      removeOnComplete: { count: 20, age: 86_400 },
      removeOnFail: { count: 20, age: 86_400 },
    });
    return true;
  } catch {
    return false;
  }
}

export const VAULT_UPGRADE_BACKFILL_JOB_ID = "loc-al-vault-upgrade-backfill";

/**
 * Enqueues a deduplicated background job to backfill local media LQIP blur previews
 * and run full-vault deterministic block repairs after container boot or upgrade.
 */
export async function enqueueVaultUpgradeBackfill(
  data: BackfillVaultUpgradeJobData = {}
): Promise<boolean> {
  try {
    await assertRedisAvailable();
    const queue = getArenaSyncQueue();
    const existing = await findLiveJobByIds(queue, [VAULT_UPGRADE_BACKFILL_JOB_ID]);
    if (existing) {
      return false;
    }
    await queue.add("backfill-vault-upgrade", data, {
      jobId: VAULT_UPGRADE_BACKFILL_JOB_ID,
      attempts: 2,
      backoff: {
        type: "exponential",
        delay: 5_000,
      },
      removeOnComplete: { count: 10, age: 86_400 },
      removeOnFail: { count: 10, age: 86_400 },
    });
    return true;
  } catch {
    return false;
  }
}

export async function enqueuePushToArena(
  data: PushToArenaJobData
): Promise<BridgeJobStatus> {
  await assertRedisAvailable();
  const queue = getArenaInteractiveQueue();
  const job = await queue.add("push-to-arena", data);
  return serializeJob(job);
}

export async function enqueueUserSyncJob(
  direction: "pull" | "push" | "bidirectional",
  data: SyncUserJobData
): Promise<BridgeJobStatus & { coalesced?: boolean }> {
  await assertRedisAvailable();
  const queue = getArenaSyncQueue();
  const manualJobId = buildActiveUserSyncJobId(data.userId);
  const liveJob = await findLiveJobByIds(queue, buildUserSyncDedupeJobIds(data.userId));
  if (liveJob) {
    return { ...(await serializeJob(liveJob)), coalesced: true };
  }

  const jobName: BridgeJobName =
    direction === "pull"
      ? "sync-user-pull"
      : direction === "push"
        ? "sync-user-push"
        : "sync-user-bidirectional";
  const job = await queue.add(jobName, data, {
    jobId: manualJobId,
    attempts: 2,
    backoff: {
      type: "exponential",
      delay: 5000,
    },
  });
  return { ...(await serializeJob(job)), coalesced: false };
}

export async function enqueueAutoPruneAccount(
  data: AutoPruneAccountJobData
): Promise<BridgeJobStatus> {
  await assertRedisAvailable();
  const queue = getArenaSyncQueue();
  const job = await queue.add("auto-prune-account", data, {
    attempts: 2,
    backoff: {
      type: "exponential",
      delay: 5000,
    },
  });
  return serializeJob(job);
}

/**
 * Schedules a fast debounced (2-second delay) background push + auto-prune sync
 * for a user after local edits or block connections inside a bidirectional channel.
 * Deduplicated per user via stable BullMQ jobIds; if a push is currently active,
 * queues a follow-up delayed job so mid-flight edits are never dropped.
 * Best-effort: never throws if Redis is offline so local writes always succeed.
 */
export async function scheduleDebouncedUserPush(
  userId: string
): Promise<boolean> {
  try {
    await assertRedisAvailable();
    const queue = getArenaSyncQueue();
    const primaryJobId = `debounced-push-${userId}`;
    const existing = await queue.getJob(primaryJobId);
    let targetJobId = primaryJobId;

    if (existing) {
      const state = await existing.getState();
      if (
        state === "delayed" ||
        state === "waiting" ||
        state === "prioritized" ||
        state === "waiting-children"
      ) {
        // Already queued to push in the next couple of seconds
        return true;
      }
      if (state === "active") {
        // A push is running right now; schedule a single follow-up job so
        // mutations made mid-push are immediately mirrored right after.
        targetJobId = `debounced-push-followup-${userId}`;
        const followup = await queue.getJob(targetJobId);
        if (followup) {
          const fState = await followup.getState();
          if (isLiveJobState(fState)) {
            return true;
          }
          if (fState === "completed" || fState === "failed") {
            await followup.remove().catch(() => {});
          }
        }
      } else if (state === "completed" || state === "failed") {
        await existing.remove().catch(() => {});
      }
    }

    await queue.add(
      "sync-user-push",
      { userId } satisfies SyncUserJobData,
      {
        jobId: targetJobId,
        delay: 2_000,
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 4_000,
        },
        removeOnComplete: true,
        removeOnFail: { count: 20, age: 86_400 },
      }
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Deduplicated per-user autopilot sync enqueue used by the 1-minute coordinator
 * tick so scheduled syncs never overlap or pile up for the same user.
 */
export async function enqueueAutopilotUserSync(
  direction: "pull" | "bidirectional",
  userId: string
): Promise<boolean> {
  await assertRedisAvailable();
  const queue = getArenaSyncQueue();
  const jobId = `autopilot-sync-${userId}`;
  const liveJob = await findLiveJobByIds(queue, buildUserSyncDedupeJobIds(userId));
  if (liveJob) {
    return false;
  }

  const name: BridgeJobName =
    direction === "bidirectional"
      ? "sync-user-bidirectional"
      : "sync-user-pull";

  await queue.add(name, { userId } satisfies SyncUserJobData, {
    jobId,
    attempts: 2,
    backoff: {
      type: "exponential",
      delay: 5_000,
    },
    removeOnComplete: { count: 40, age: 86_400 },
    removeOnFail: { count: 40, age: 86_400 },
  });
  return true;
}

/**
 * Deduplicated per-user autopilot prune enqueue used by the 1-minute coordinator
 * tick so scheduled auto-prune runs never overlap for the same user.
 */
export async function enqueueAutopilotUserPrune(
  userId: string
): Promise<boolean> {
  await assertRedisAvailable();
  const queue = getArenaSyncQueue();
  const jobId = `autopilot-prune-${userId}`;
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (isLiveJobState(state)) {
      return false;
    }
    await existing.remove().catch(() => {});
  }

  await queue.add(
    "auto-prune-account",
    { userId } satisfies AutoPruneAccountJobData,
    {
      jobId,
      attempts: 2,
      backoff: {
        type: "exponential",
        delay: 5_000,
      },
      removeOnComplete: { count: 40, age: 86_400 },
      removeOnFail: { count: 40, age: 86_400 },
    }
  );
  return true;
}

export const PERIODIC_SYNC_SCHEDULER_ID = "loc-al-periodic-sync-sweep";
export const AUTOPILOT_TICK_INTERVAL_MS = 60 * 1000;
export const PERIODIC_SYNC_INTERVAL_MS = AUTOPILOT_TICK_INTERVAL_MS;
export const DISCOVERY_CACHE_GC_SCHEDULER_ID = "loc-al-discovery-cache-gc";
export const DISCOVERY_MINIFLUX_SYNC_SCHEDULER_ID =
  "loc-al-discovery-miniflux-sync";
export const DAILY_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Registers the lightweight 1-minute BullMQ autopilot coordinator tick.
 * Performs zero Are.na network calls unless a connected user's chosen
 * `syncIntervalMinutes` or `pruneIntervalMinutes` has elapsed.
 */
export async function ensurePeriodicSyncRepeatableJob(): Promise<void> {
  await assertRedisAvailable();
  const queue = getArenaSyncQueue();
  await queue.upsertJobScheduler(
    PERIODIC_SYNC_SCHEDULER_ID,
    { every: AUTOPILOT_TICK_INTERVAL_MS },
    {
      name: "sync-periodic-sweep",
      data: {} satisfies SyncPeriodicSweepJobData,
      opts: {
        attempts: 1,
        removeOnComplete: { count: 24, age: 86_400 },
        removeOnFail: { count: 24, age: 86_400 },
      },
    }
  );
}

/**
 * Registers daily Discovery maintenance jobs:
 * 1. `discovery-cache-gc`: LRU eviction on `<MEDIA_ROOT>/discovery-cache/` above 95% cap.
 * 2. `discovery-miniflux-sync`: Optional daily RSS pull ONLY for users who opted in.
 *
 * Strictly ZERO background Are.na discovery crawling jobs are scheduled.
 */
export async function ensureDiscoveryRepeatableJobs(): Promise<void> {
  await assertRedisAvailable();
  const queue = getArenaSyncQueue();

  await queue.upsertJobScheduler(
    DISCOVERY_CACHE_GC_SCHEDULER_ID,
    { every: DAILY_INTERVAL_MS },
    {
      name: "discovery-cache-gc",
      data: {} satisfies DiscoveryCacheGcJobData,
      opts: {
        attempts: 1,
        removeOnComplete: { count: 14, age: 7 * 86_400 },
        removeOnFail: { count: 14, age: 7 * 86_400 },
      },
    }
  );

  await queue.upsertJobScheduler(
    DISCOVERY_MINIFLUX_SYNC_SCHEDULER_ID,
    { every: DAILY_INTERVAL_MS },
    {
      name: "discovery-miniflux-sync",
      data: {} satisfies DiscoveryMinifluxSyncJobData,
      opts: {
        attempts: 1,
        removeOnComplete: { count: 14, age: 7 * 86_400 },
        removeOnFail: { count: 14, age: 7 * 86_400 },
      },
    }
  );
}

export async function getBridgeJobStatus(
  jobId: string
): Promise<BridgeJobStatus | null> {
  await assertRedisAvailable();
  const interactiveQueue = getArenaInteractiveQueue();
  const syncQueue = getArenaSyncQueue();
  const [interactiveJob, syncJob] = await Promise.all([
    interactiveQueue.getJob(jobId),
    syncQueue.getJob(jobId),
  ]);
  const job = interactiveJob ?? syncJob;
  if (!job) return null;
  return serializeJob(job);
}

export async function listRecentBridgeJobs(
  limit = 15
): Promise<BridgeJobStatus[]> {
  await assertRedisAvailable();
  const interactiveQueue = getArenaInteractiveQueue();
  const syncQueue = getArenaSyncQueue();
  const safeLimit = Math.max(1, Math.min(limit, 50));
  const states: Array<"active" | "waiting" | "delayed" | "prioritized" | "completed" | "failed"> = [
    "active",
    "waiting",
    "delayed",
    "prioritized",
    "completed",
    "failed",
  ];

  const [interactiveJobs, syncJobs] = await Promise.all([
    interactiveQueue.getJobs(states, 0, safeLimit - 1, false),
    syncQueue.getJobs(states, 0, safeLimit - 1, false),
  ]);

  const serialized = await Promise.all(
    [...interactiveJobs, ...syncJobs].map((job) => serializeJob(job))
  );
  return serialized
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, safeLimit);
}
