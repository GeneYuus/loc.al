import Redis from "ioredis";

if (typeof window !== "undefined") {
  throw new Error("redis must never be imported in client code.");
}

export const REDIS_CIRCUIT_BREAKER_COOLDOWN_MS = 30_000;
export const REDIS_CONNECT_TIMEOUT_MS = 1_500;

declare global {
  var __locAlSharedRedisClient: Redis | null | undefined;
  var __locAlSharedRedisUrl: string | undefined;
  var __locAlSharedRedisCooldownUntil: number | undefined;
}

function getConfiguredRedisUrl(): string | null {
  const raw = process.env.REDIS_URL?.trim();
  return raw && raw.length > 0 ? raw : null;
}

/**
 * Trips the 30-second circuit breaker so callers degrade immediately to
 * L1 memory fallback without waiting on repeated Redis connection errors.
 */
export function markSharedRedisUnavailable(
  cooldownMs: number = REDIS_CIRCUIT_BREAKER_COOLDOWN_MS
): void {
  globalThis.__locAlSharedRedisCooldownUntil = Date.now() + cooldownMs;
}

/**
 * Resets the shared Redis singleton and circuit-breaker state (for unit tests).
 */
export function resetSharedRedisClientForTests(): void {
  const existing = globalThis.__locAlSharedRedisClient;
  globalThis.__locAlSharedRedisClient = undefined;
  globalThis.__locAlSharedRedisUrl = undefined;
  globalThis.__locAlSharedRedisCooldownUntil = undefined;
  if (existing) {
    try {
      existing.disconnect();
    } catch {
      // Ignore disconnect failures during test teardown
    }
  }
}

/**
 * Framework-free, worker-safe lazy Redis singleton.
 * Returns `null` cleanly whenever `REDIS_URL` is unset, Demo Mode is active
 * without Redis, or the 30s offline circuit breaker is open.
 */
export function getSharedRedisClient(): Redis | null {
  const redisUrl = getConfiguredRedisUrl();
  if (!redisUrl) {
    return null;
  }

  const cooldownUntil = globalThis.__locAlSharedRedisCooldownUntil ?? 0;
  if (Date.now() < cooldownUntil) {
    return null;
  }

  if (
    globalThis.__locAlSharedRedisClient &&
    globalThis.__locAlSharedRedisUrl === redisUrl
  ) {
    const existing = globalThis.__locAlSharedRedisClient;
    if (existing.status === "end") {
      globalThis.__locAlSharedRedisClient = null;
      markSharedRedisUnavailable();
      return null;
    }
    return existing;
  }

  if (globalThis.__locAlSharedRedisClient) {
    try {
      globalThis.__locAlSharedRedisClient.disconnect();
    } catch {
      // Ignore disconnect errors when switching URLs
    }
    globalThis.__locAlSharedRedisClient = null;
  }

  try {
    const client = new Redis(redisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
      retryStrategy: () => null,
    });

    client.on("error", () => {
      markSharedRedisUnavailable();
    });

    client.on("end", () => {
      if (globalThis.__locAlSharedRedisClient === client) {
        globalThis.__locAlSharedRedisClient = null;
      }
      markSharedRedisUnavailable();
    });

    globalThis.__locAlSharedRedisClient = client;
    globalThis.__locAlSharedRedisUrl = redisUrl;

    void client.connect().catch(() => {
      markSharedRedisUnavailable();
    });

    return client;
  } catch {
    markSharedRedisUnavailable();
    return null;
  }
}
