import { Queue, type ConnectionOptions, type Job } from "bullmq";
import Redis from "ioredis";
import { getRedisUrl } from "@/lib/arena-bridge-core";
import type {
  BridgeJobName,
  BridgeJobProgress,
  BridgeJobStatus,
} from "@/lib/types";

if (typeof window !== "undefined") {
  throw new Error("queue.ts must never be imported in client code.");
}

export const ARENA_BRIDGE_QUEUE_NAME = "arena-bridge";

export interface BridgeBlockJobData {
  arenaBlockId: number;
  localChannelIds: string[];
  actorUserId?: string | null;
}

export interface SyncChannelJobData {
  channelInput: string;
  targetLocalChannelId?: string | null;
  syncMode: "pull_mirror" | "bidirectional";
  actorUserId?: string | null;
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

export type ArenaBridgeJobData =
  | BridgeBlockJobData
  | SyncChannelJobData
  | PushToArenaJobData
  | SyncUserJobData
  | SyncPeriodicSweepJobData
  | AutoPruneAccountJobData
  | DiscoveryCacheGcJobData
  | DiscoveryMinifluxSyncJobData;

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

/**
 * Fast-fail Redis reachability probe (1.5s timeout) so API routes return HTTP 503
 * immediately when Redis is offline instead of hanging on BullMQ connection retries.
 */
export async function assertRedisAvailable(): Promise<void> {
  const client = new Redis(getRedisUrl(), {
    lazyConnect: true,
    connectTimeout: 1500,
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
    retryStrategy: () => null,
  });

  client.on("error", () => {
    // Prevent unhandled error event emissions when Redis is down.
  });

  try {
    await client.connect();
    const pong = await client.ping();
    if (pong !== "PONG") {
      throw new RedisUnavailableError();
    }
  } catch (error) {
    if (error instanceof RedisUnavailableError) {
      throw error;
    }
    throw new RedisUnavailableError();
  } finally {
    client.disconnect();
  }
}

const globalForQueue = globalThis as typeof globalThis & {
  __localnaArenaBridgeQueue?: Queue;
};

export function getArenaBridgeQueue(): Queue {
  if (!globalForQueue.__localnaArenaBridgeQueue) {
    const queue = new Queue(ARENA_BRIDGE_QUEUE_NAME, {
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
    globalForQueue.__localnaArenaBridgeQueue = queue;
  }
  return globalForQueue.__localnaArenaBridgeQueue;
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
    job.name === "push-to-arena" ||
    job.name === "sync-user-pull" ||
    job.name === "sync-user-push" ||
    job.name === "sync-user-bidirectional" ||
    job.name === "sync-periodic-sweep" ||
    job.name === "auto-prune-account" ||
    job.name === "discovery-cache-gc" ||
    job.name === "discovery-miniflux-sync"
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

export async function enqueueBridgeBlock(
  data: BridgeBlockJobData
): Promise<BridgeJobStatus> {
  await assertRedisAvailable();
  const queue = getArenaBridgeQueue();
  const job = await queue.add("bridge-block", data);
  return serializeJob(job);
}

export async function enqueueSyncChannel(
  data: SyncChannelJobData
): Promise<BridgeJobStatus> {
  await assertRedisAvailable();
  const queue = getArenaBridgeQueue();
  const job = await queue.add("sync-channel", data);
  return serializeJob(job);
}

export async function enqueuePushToArena(
  data: PushToArenaJobData
): Promise<BridgeJobStatus> {
  await assertRedisAvailable();
  const queue = getArenaBridgeQueue();
  const job = await queue.add("push-to-arena", data);
  return serializeJob(job);
}

export async function enqueueUserSyncJob(
  direction: "pull" | "push" | "bidirectional",
  data: SyncUserJobData
): Promise<BridgeJobStatus> {
  await assertRedisAvailable();
  const queue = getArenaBridgeQueue();
  const jobName: BridgeJobName =
    direction === "pull"
      ? "sync-user-pull"
      : direction === "push"
        ? "sync-user-push"
        : "sync-user-bidirectional";
  const job = await queue.add(jobName, data, {
    attempts: 2,
    backoff: {
      type: "exponential",
      delay: 5000,
    },
  });
  return serializeJob(job);
}

export async function enqueueAutoPruneAccount(
  data: AutoPruneAccountJobData
): Promise<BridgeJobStatus> {
  await assertRedisAvailable();
  const queue = getArenaBridgeQueue();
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
 * Schedules a debounced (5-second delay) background push sync for a user after
 * local edits inside a bidirectional channel. Deduplicated per user via a stable
 * BullMQ jobId so rapid edits collapse into one gentle push job.
 * Best-effort: never throws if Redis is offline so local writes always succeed.
 */
export async function scheduleDebouncedUserPush(
  userId: string
): Promise<boolean> {
  try {
    await assertRedisAvailable();
    const queue = getArenaBridgeQueue();
    const jobId = `debounced-push-${userId}`;
    const existing = await queue.getJob(jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === "delayed" || state === "waiting") {
        // Already queued to push in the next few seconds
        return true;
      }
      if (state === "completed" || state === "failed") {
        await existing.remove().catch(() => {});
      }
    }
    await queue.add(
      "sync-user-push",
      { userId } satisfies SyncUserJobData,
      {
        jobId,
        delay: 5_000,
        attempts: 2,
        backoff: {
          type: "exponential",
          delay: 5_000,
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

export const PERIODIC_SYNC_SCHEDULER_ID = "localna-periodic-sync-sweep";
export const PERIODIC_SYNC_INTERVAL_MS = 30 * 60 * 1000;
export const DISCOVERY_CACHE_GC_SCHEDULER_ID = "localna-discovery-cache-gc";
export const DISCOVERY_MINIFLUX_SYNC_SCHEDULER_ID =
  "localna-discovery-miniflux-sync";
export const DAILY_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Registers the gentle 30-minute repeatable BullMQ periodic sync sweep.
 */
export async function ensurePeriodicSyncRepeatableJob(): Promise<void> {
  await assertRedisAvailable();
  const queue = getArenaBridgeQueue();
  await queue.upsertJobScheduler(
    PERIODIC_SYNC_SCHEDULER_ID,
    { every: PERIODIC_SYNC_INTERVAL_MS },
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
  const queue = getArenaBridgeQueue();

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
  const queue = getArenaBridgeQueue();
  const job = await queue.getJob(jobId);
  if (!job) return null;
  return serializeJob(job);
}

export async function listRecentBridgeJobs(
  limit = 15
): Promise<BridgeJobStatus[]> {
  await assertRedisAvailable();
  const queue = getArenaBridgeQueue();
  const safeLimit = Math.max(1, Math.min(limit, 50));

  const jobs = await queue.getJobs(
    ["active", "waiting", "delayed", "completed", "failed"],
    0,
    safeLimit - 1,
    false
  );

  const serialized = await Promise.all(jobs.map((job) => serializeJob(job)));
  return serialized
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, safeLimit);
}
