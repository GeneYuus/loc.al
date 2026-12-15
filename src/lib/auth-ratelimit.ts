import Redis from "ioredis";

export const AUTH_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const LOGIN_MAX_FAILURES = 10;
export const REGISTER_MAX_ATTEMPTS = 5;

const MAX_MEMORY_KEYS = 4096;

export interface AuthRateLimitDecision {
  allowed: boolean;
  remaining: number;
  limit: number;
  retryAfterSeconds: number;
}

interface MemoryBucket {
  timestamps: number[];
}

function normalizeSegment(value: string | null | undefined, fallback: string): string {
  const cleaned = (value ?? "").trim().toLowerCase().slice(0, 128);
  return cleaned || fallback;
}

/**
 * Extracts a normalized client IP string for auth throttling.
 * When `TRUST_PROXY_HEADERS=true`, uses the client-most `X-Forwarded-For` entry.
 */
export function extractClientIp(request: { headers: Headers }): string {
  const trustProxy = process.env.TRUST_PROXY_HEADERS === "true";
  const forwardedFor = request.headers.get("x-forwarded-for");
  const realIp = request.headers.get("x-real-ip");
  const cfIp = request.headers.get("cf-connecting-ip");

  if (trustProxy) {
    if (cfIp?.trim()) return normalizeSegment(cfIp, "unknown");
    if (forwardedFor?.trim()) {
      const first = forwardedFor.split(",")[0];
      return normalizeSegment(first, "unknown");
    }
    if (realIp?.trim()) return normalizeSegment(realIp, "unknown");
  } else {
    if (realIp?.trim()) return normalizeSegment(realIp, "unknown");
    if (forwardedFor?.trim()) {
      const parts = forwardedFor.split(",").map((p) => p.trim()).filter(Boolean);
      const lastHop = parts[parts.length - 1];
      if (lastHop) return normalizeSegment(lastHop, "unknown");
    }
  }

  return "direct";
}

function loginBucketKey(ip: string, username: string): string {
  return `loc_al:auth_rl:login:${normalizeSegment(ip, "direct")}:${normalizeSegment(username, "_")}`;
}

function registerBucketKey(ip: string): string {
  return `loc_al:auth_rl:register:${normalizeSegment(ip, "direct")}`;
}

export class SlidingWindowAuthRateLimiter {
  private readonly buckets = new Map<string, MemoryBucket>();
  private readonly maxKeys: number;
  private readonly windowMs: number;
  private readonly redisClient: Redis | null;

  constructor(options?: {
    maxKeys?: number;
    windowMs?: number;
    redisUrl?: string | null;
  }) {
    this.maxKeys = options?.maxKeys ?? MAX_MEMORY_KEYS;
    this.windowMs = options?.windowMs ?? AUTH_WINDOW_MS;

    const redisUrl =
      options?.redisUrl !== undefined
        ? options.redisUrl
        : process.env.REDIS_URL?.trim() || null;

    if (redisUrl) {
      const client = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 1000,
        enableOfflineQueue: false,
      });
      client.on("error", () => {
        // Gracefully fall back to in-memory sliding window when Redis is unavailable.
      });
      this.redisClient = client;
    } else {
      this.redisClient = null;
    }
  }

  private pruneAndGetMemory(key: string, nowMs: number): number[] {
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key);
    if (!existing) {
      return [];
    }
    const active = existing.timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
      return [];
    }
    existing.timestamps = active;
    // Touch entry to keep LRU ordering for bounded eviction
    this.buckets.delete(key);
    this.buckets.set(key, existing);
    return active;
  }

  private setMemory(key: string, timestamps: number[]): void {
    if (timestamps.length === 0) {
      this.buckets.delete(key);
      return;
    }
    if (this.buckets.has(key)) {
      this.buckets.delete(key);
    } else if (this.buckets.size >= this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) {
        this.buckets.delete(oldestKey);
      }
    }
    this.buckets.set(key, { timestamps });
  }

  private computeDecision(
    timestamps: number[],
    limit: number,
    nowMs: number
  ): AuthRateLimitDecision {
    const count = timestamps.length;
    if (count < limit) {
      return {
        allowed: true,
        remaining: Math.max(limit - count, 0),
        limit,
        retryAfterSeconds: 0,
      };
    }

    const oldestRelevant = timestamps[count - limit] ?? timestamps[0] ?? nowMs;
    const retryMs = Math.max(oldestRelevant + this.windowMs - nowMs, 1000);
    return {
      allowed: false,
      remaining: 0,
      limit,
      retryAfterSeconds: Math.ceil(retryMs / 1000),
    };
  }

  private async tryRedisCheck(
    key: string,
    limit: number,
    nowMs: number
  ): Promise<AuthRateLimitDecision | null> {
    if (!this.redisClient) return null;
    try {
      if (this.redisClient.status === "wait") {
        await this.redisClient.connect();
      }
      if (this.redisClient.status !== "ready") return null;

      const cutoff = nowMs - this.windowMs;
      await this.redisClient.zremrangebyscore(key, 0, cutoff);
      const rawScores = await this.redisClient.zrange(key, 0, -1, "WITHSCORES");
      const timestamps: number[] = [];
      for (let i = 1; i < rawScores.length; i += 2) {
        const ts = Number(rawScores[i]);
        if (Number.isFinite(ts)) timestamps.push(ts);
      }
      return this.computeDecision(timestamps, limit, nowMs);
    } catch {
      return null;
    }
  }

  private async tryRedisRecord(key: string, nowMs: number): Promise<boolean> {
    if (!this.redisClient) return false;
    try {
      if (this.redisClient.status === "wait") {
        await this.redisClient.connect();
      }
      if (this.redisClient.status !== "ready") return false;

      const cutoff = nowMs - this.windowMs;
      const member = `${nowMs}:${Math.random().toString(36).slice(2, 10)}`;
      const pipeline = this.redisClient.pipeline();
      pipeline.zremrangebyscore(key, 0, cutoff);
      pipeline.zadd(key, nowMs, member);
      pipeline.pexpire(key, this.windowMs);
      await pipeline.exec();
      return true;
    } catch {
      return false;
    }
  }

  private async tryRedisClear(key: string): Promise<void> {
    if (!this.redisClient) return;
    try {
      if (this.redisClient.status === "ready") {
        await this.redisClient.del(key);
      }
    } catch {
      // Ignore Redis cleanup failure
    }
  }

  async check(
    key: string,
    limit: number,
    nowMs = Date.now()
  ): Promise<AuthRateLimitDecision> {
    const redisDecision = await this.tryRedisCheck(key, limit, nowMs);
    if (redisDecision) {
      return redisDecision;
    }
    const active = this.pruneAndGetMemory(key, nowMs);
    return this.computeDecision(active, limit, nowMs);
  }

  async record(
    key: string,
    limit: number,
    nowMs = Date.now()
  ): Promise<AuthRateLimitDecision> {
    const recordedInRedis = await this.tryRedisRecord(key, nowMs);
    if (recordedInRedis) {
      const decision = await this.tryRedisCheck(key, limit, nowMs);
      if (decision) return decision;
    }
    const active = this.pruneAndGetMemory(key, nowMs);
    active.push(nowMs);
    this.setMemory(key, active);
    return this.computeDecision(active, limit, nowMs);
  }

  async consume(
    key: string,
    limit: number,
    nowMs = Date.now()
  ): Promise<AuthRateLimitDecision> {
    const current = await this.check(key, limit, nowMs);
    if (!current.allowed) {
      return current;
    }
    await this.record(key, limit, nowMs);
    return {
      allowed: true,
      remaining: Math.max(current.remaining - 1, 0),
      limit,
      retryAfterSeconds: 0,
    };
  }

  async clear(key: string): Promise<void> {
    this.buckets.delete(key);
    await this.tryRedisClear(key);
  }

  resetMemory(): void {
    this.buckets.clear();
  }
}

let sharedLimiter: SlidingWindowAuthRateLimiter | null = null;

function getSharedAuthRateLimiter(): SlidingWindowAuthRateLimiter {
  if (!sharedLimiter) {
    sharedLimiter = new SlidingWindowAuthRateLimiter();
  }
  return sharedLimiter;
}

export async function checkLoginRateLimit(
  ip: string,
  username: string,
  nowMs = Date.now()
): Promise<AuthRateLimitDecision> {
  return getSharedAuthRateLimiter().check(
    loginBucketKey(ip, username),
    LOGIN_MAX_FAILURES,
    nowMs
  );
}

export async function recordLoginFailure(
  ip: string,
  username: string,
  nowMs = Date.now()
): Promise<AuthRateLimitDecision> {
  return getSharedAuthRateLimiter().record(
    loginBucketKey(ip, username),
    LOGIN_MAX_FAILURES,
    nowMs
  );
}

export async function clearLoginRateLimit(
  ip: string,
  username: string
): Promise<void> {
  await getSharedAuthRateLimiter().clear(loginBucketKey(ip, username));
}

export async function consumeRegisterRateLimit(
  ip: string,
  nowMs = Date.now()
): Promise<AuthRateLimitDecision> {
  return getSharedAuthRateLimiter().consume(
    registerBucketKey(ip),
    REGISTER_MAX_ATTEMPTS,
    nowMs
  );
}

export function resetAuthRateLimiterForTests(): void {
  sharedLimiter?.resetMemory();
  sharedLimiter = null;
}
