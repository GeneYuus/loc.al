import { randomUUID } from "node:crypto";
import Redis from "ioredis";

/**
 * Transient PostgreSQL / Are.na connection deadlock protection & per-channel
 * write serialization (cross-process via Redis SET NX PX when available, with
 * automatic in-process FIFO mutex fallback).
 *
 * Pure Node/TypeScript module — zero `next/*` or `server-only` imports so it
 * can be safely imported by both Next.js API routes and the standalone ESM worker.
 */

const DEADLOCK_MESSAGE_PATTERNS: RegExp[] = [
  /PG::TRDeadlockDetected/i,
  /deadlock detected/i,
  /ShareLock on transaction/i,
  /could not serialize access/i,
  /40P01/,
  /40001/,
  /lock timeout/i,
];

const RAW_DB_TRACE_PATTERNS: RegExp[] = [
  /PG::[A-Za-z]+/,
  /\bDETAIL:\s/i,
  /\bCONTEXT:\s/i,
  /\bHINT:\s/i,
  /while updating tuple\b/i,
  /in relation\s+"[^"]+"/i,
];

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 250;
const REDIS_LOCK_TTL_MS = 25_000;
const REDIS_LOCK_ACQUIRE_TIMEOUT_MS = 15_000;
const REDIS_LOCK_BACKOFF_COOLDOWN_MS = 5_000;

const RELEASE_LOCK_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

const globalForLocks = globalThis as unknown as {
  __localArenaConnectionLocks?: Map<string, Promise<void>>;
  __localArenaLockRedis?: Redis;
  __localArenaLockRedisBackoffUntil?: number;
};

function getLockMap(): Map<string, Promise<void>> {
  if (!globalForLocks.__localArenaConnectionLocks) {
    globalForLocks.__localArenaConnectionLocks = new Map<string, Promise<void>>();
  }
  return globalForLocks.__localArenaConnectionLocks;
}

function getLockRedisClient(): Redis | null {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl || process.env.DEMO_MODE === "1") {
    return null;
  }
  const now = Date.now();
  if (
    globalForLocks.__localArenaLockRedisBackoffUntil &&
    now < globalForLocks.__localArenaLockRedisBackoffUntil
  ) {
    return null;
  }

  let client = globalForLocks.__localArenaLockRedis;
  if (client && client.status === "end") {
    globalForLocks.__localArenaLockRedis = undefined;
    client = undefined;
  }

  if (!client) {
    client = new Redis(redisUrl, {
      lazyConnect: true,
      connectTimeout: 500,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    client.on("error", () => {
      globalForLocks.__localArenaLockRedisBackoffUntil =
        Date.now() + REDIS_LOCK_BACKOFF_COOLDOWN_MS;
    });
    client.on("close", () => {
      globalForLocks.__localArenaLockRedisBackoffUntil =
        Date.now() + REDIS_LOCK_BACKOFF_COOLDOWN_MS;
    });
    globalForLocks.__localArenaLockRedis = client;
  }

  return client;
}

export async function closeArenaLockRedis(): Promise<void> {
  globalForLocks.__localArenaLockRedisBackoffUntil = 0;
  const client = globalForLocks.__localArenaLockRedis;
  globalForLocks.__localArenaLockRedis = undefined;
  if (client) {
    await client.quit().catch(() => {
      client.disconnect();
    });
  }
}

function extractErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const rec = error as { code?: unknown; cause?: unknown };
  if (typeof rec.code === "string" && rec.code) return rec.code;
  if (rec.cause && typeof rec.cause === "object") {
    const causeCode = (rec.cause as { code?: unknown }).code;
    if (typeof causeCode === "string" && causeCode) return causeCode;
  }
  return null;
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    const causeMsg =
      error.cause instanceof Error
        ? ` ${error.cause.message}`
        : typeof error.cause === "string"
          ? ` ${error.cause}`
          : "";
    return `${error.message}${causeMsg}`.trim();
  }
  if (typeof error === "string") return error.trim();
  if (error && typeof error === "object" && "message" in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === "string") return msg.trim();
  }
  return "";
}

/**
 * Returns true when an error represents a transient PostgreSQL or Are.na Rails
 * transaction deadlock / serialization conflict (e.g. `PG::TRDeadlockDetected`,
 * SQLSTATE `40P01`, `40001`, or ShareLock contention on `connections`).
 */
export function isTransientDeadlockError(error: unknown): boolean {
  const code = extractErrorCode(error);
  if (code === "40P01" || code === "40001") {
    return true;
  }
  const msg = extractErrorMessage(error);
  if (!msg) return false;
  return DEADLOCK_MESSAGE_PATTERNS.some((pattern) => pattern.test(msg));
}

/**
 * Serializes concurrent async operations sharing the same `lockKey` in FIFO
 * order within this process, preventing simultaneous writes to the same remote
 * Are.na channel from colliding on `connections` row locks inside Are.na's
 * Postgres database.
 */
export async function withPerKeyMutex<T>(
  lockKey: string,
  fn: () => Promise<T>
): Promise<T> {
  const locks = getLockMap();
  const prev = locks.get(lockKey) ?? Promise.resolve();

  let releaseCurrent!: () => void;
  const currentDone = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });

  const tail = prev.catch(() => undefined).then(() => currentDone);
  locks.set(lockKey, tail);

  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    releaseCurrent();
    if (locks.get(lockKey) === tail) {
      locks.delete(lockKey);
    }
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Acquires a cross-process Redis distributed lock (`SET key token NX PX ttl`)
 * with an atomic Lua compare-and-delete release, wrapped inside the local
 * per-key FIFO mutex. Gracefully degrades to the local mutex when Redis is
 * unconfigured or unreachable.
 */
async function withDistributedChannelLock<T>(
  lockKey: string,
  fn: () => Promise<T>,
  sleepFn: (ms: number) => Promise<void>
): Promise<T> {
  return withPerKeyMutex(lockKey, async () => {
    const client = getLockRedisClient();
    if (!client) {
      return fn();
    }

    const redisKey = `loc-al:arena-lock:${lockKey}`;
    const token = randomUUID();
    let acquired = false;

    try {
      if (client.status === "wait") {
        await client.connect();
      }
      if (client.status !== "ready") {
        return fn();
      }

      const deadline = Date.now() + REDIS_LOCK_ACQUIRE_TIMEOUT_MS;
      while (Date.now() < deadline) {
        const setResult = await client.set(
          redisKey,
          token,
          "PX",
          REDIS_LOCK_TTL_MS,
          "NX"
        );
        if (setResult === "OK") {
          acquired = true;
          break;
        }
        const pollMs = 40 + Math.floor(Math.random() * 40);
        await sleepFn(pollMs);
      }
    } catch {
      globalForLocks.__localArenaLockRedisBackoffUntil =
        Date.now() + REDIS_LOCK_BACKOFF_COOLDOWN_MS;
      return fn();
    }

    try {
      return await fn();
    } finally {
      if (acquired) {
        await client
          .eval(RELEASE_LOCK_LUA, 1, redisKey, token)
          .catch(() => undefined);
      }
    }
  });
}

export interface ArenaConnectionRetryOptions {
  lockKey: string;
  maxAttempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Runs an Are.na connection mutation serialized by `lockKey` (cross-process
 * via Redis when configured, falling back to in-process FIFO mutex) and
 * automatically retries transient deadlock errors (`PG::TRDeadlockDetected` /
 * `40P01`) with jittered exponential backoff.
 *
 * The lock is acquired per attempt and explicitly released BEFORE sleeping on
 * retry backoff so sibling channel operations are never stalled behind a retry
 * sleep window.
 */
export async function withArenaConnectionRetry<T>(
  fn: () => Promise<T>,
  options: ArenaConnectionRetryOptions
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS);
  const sleepFn = options.sleep ?? defaultSleep;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withDistributedChannelLock(options.lockKey, fn, sleepFn);
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !isTransientDeadlockError(error)) {
        throw error;
      }
      const backoff = baseDelayMs * Math.pow(2, attempt - 1);
      const jitter =
        baseDelayMs > 0 ? Math.floor(Math.random() * Math.max(50, baseDelayMs)) : 0;
      await sleepFn(backoff + jitter);
    }
  }
  throw lastError;
}

/**
 * Formats an Are.na write-through failure for UI toast feedback while strictly
 * stripping raw PostgreSQL/Rails deadlock traces (`PG::TRDeadlockDetected`,
 * `DETAIL:`, `CONTEXT:`) so users always see clean, actionable status copy.
 */
export function sanitizeWriteThroughErrorReason(error: unknown): string {
  const raw = extractErrorMessage(error);
  if (
    isTransientDeadlockError(error) ||
    RAW_DB_TRACE_PATTERNS.some((pattern) => pattern.test(raw))
  ) {
    return "Are.na was temporarily busy — queued for automatic retry.";
  }
  const clean = raw || "Are.na request failed.";
  return clean.length > 160 ? `${clean.slice(0, 157)}…` : clean;
}
