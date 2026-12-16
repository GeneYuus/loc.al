import { ArenaRateLimitError } from "@aredotna/sdk";
import Redis from "ioredis";
import type {
  ArenaRateLimitBucketName,
  ArenaRateLimitBucketSnapshot,
  ArenaRateLimitTelemetry,
  ArenaRateLimitTier,
} from "./types";

if (typeof window !== "undefined") {
  throw new Error("arena-ratelimit must never be imported in client code.");
}

export interface TierBudgetConfig {
  readMinute: number;
  writeMinute: number;
  writeHour: number;
}

/**
 * Official Are.na API v3.0.0 global read and write rate-limit tiers.
 */
export const ARENA_TIER_BUDGETS: Record<ArenaRateLimitTier, TierBudgetConfig> =
  {
    guest: { readMinute: 30, writeMinute: 0, writeHour: 0 },
    free: { readMinute: 120, writeMinute: 30, writeHour: 300 },
    premium: { readMinute: 300, writeMinute: 60, writeHour: 1500 },
    supporter: { readMinute: 600, writeMinute: 120, writeHour: 3000 },
  };

export const WRITE_PACING_MIN_MS = 250;
export const WRITE_PACING_MAX_MS = 500;
export const DEFAULT_WRITE_PACING_MS = 350;

export interface RateLimitIdentity {
  identityKey: string;
  source: "user" | "server" | "none";
  arenaUserId: number | null;
  arenaUsername: string | null;
  tier: ArenaRateLimitTier;
}

export interface ParsedArenaRateLimitHeaders {
  limit: number | null;
  remaining: number | null;
  tier: ArenaRateLimitTier | null;
  resetAtMs: number | null;
  bucket: ArenaRateLimitBucketName | null;
  retryAfterMs: number | null;
}

interface StoredBucketState {
  limit: number;
  remaining: number;
  resetAtMs: number | null;
  pausedUntilMs: number | null;
  source: "header" | "default";
  updatedAtMs: number;
}

interface InMemoryIdentityState {
  tier: ArenaRateLimitTier;
  lastWriteAtMs: number;
  buckets: Partial<Record<ArenaRateLimitBucketName, StoredBucketState>>;
  localTokens: Partial<Record<ArenaRateLimitBucketName, InMemoryTokenBucket>>;
}

export function getRedisUrl(): string {
  return process.env.REDIS_URL?.trim() || "redis://127.0.0.1:6379";
}

export function normalizeRateLimitTier(
  raw: string | null | undefined,
  fallback: ArenaRateLimitTier = "guest"
): ArenaRateLimitTier {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (
    normalized === "guest" ||
    normalized === "free" ||
    normalized === "premium" ||
    normalized === "supporter"
  ) {
    return normalized;
  }
  return fallback;
}

export function normalizeRateLimitBucket(
  raw: string | null | undefined
): ArenaRateLimitBucketName | null {
  const normalized = (raw ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (
    normalized === "read-minute" ||
    normalized === "write-minute" ||
    normalized === "write-hour"
  ) {
    return normalized;
  }
  if (normalized === "read") return "read-minute";
  if (normalized === "write") return "write-minute";
  return null;
}

export function isWriteHttpMethod(method: string | undefined): boolean {
  const upper = (method ?? "GET").toUpperCase();
  return (
    upper === "POST" ||
    upper === "PUT" ||
    upper === "PATCH" ||
    upper === "DELETE"
  );
}

/**
 * Resolves the canonical Redis/memory identity key for Are.na rate-limit buckets.
 * Keyed by `arena_user_id` when available, else `local:<userId>`, `server`, or `guest`.
 */
export function resolveRateLimitIdentity(input?: {
  source?: "user" | "server" | "none";
  localUserId?: string | null;
  arenaUserId?: number | null;
  arenaUsername?: string | null;
  arenaTier?: string | null;
  hasToken?: boolean;
}): RateLimitIdentity {
  const source =
    input?.source ?? (input?.hasToken ? "server" : "none");
  const arenaUserId =
    typeof input?.arenaUserId === "number" && Number.isFinite(input.arenaUserId)
      ? input.arenaUserId
      : null;

  let identityKey = "guest";
  if (arenaUserId !== null) {
    identityKey = `arena:${arenaUserId}`;
  } else if (source === "user" && input?.localUserId) {
    identityKey = `local:${input.localUserId}`;
  } else if (source === "server" || input?.hasToken) {
    identityKey = "server";
  }

  const defaultTier: ArenaRateLimitTier =
    identityKey === "guest" ? "guest" : "free";
  const tier = normalizeRateLimitTier(input?.arenaTier, defaultTier);

  return {
    identityKey,
    source,
    arenaUserId,
    arenaUsername: input?.arenaUsername ?? null,
    tier,
  };
}

function parseTimestampMs(raw: string | null, nowMs: number): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) {
    // Epoch milliseconds (> 1e12), epoch seconds (> 1e9), or relative seconds
    if (numeric > 1e12) return Math.round(numeric);
    if (numeric > 1e9) return Math.round(numeric * 1000);
    return nowMs + Math.round(numeric * 1000);
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return parsedDate;
  }

  return null;
}

function parseRetryAfterMs(raw: string | null, nowMs: number): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }

  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }

  return null;
}

/**
 * Parses Are.na v3.0.0 `X-RateLimit-*` and `Retry-After` response headers.
 */
export function parseArenaRateLimitHeaders(
  headers: Headers | Record<string, string | undefined>,
  method = "GET",
  nowMs = Date.now()
): ParsedArenaRateLimitHeaders {
  const getHeader = (name: string): string | null => {
    if (headers instanceof Headers) {
      return headers.get(name);
    }
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower && typeof v === "string") {
        return v;
      }
    }
    return null;
  };

  const limitRaw = getHeader("x-ratelimit-limit");
  const remainingRaw = getHeader("x-ratelimit-remaining");
  const tierRaw = getHeader("x-ratelimit-tier");
  const resetRaw = getHeader("x-ratelimit-reset");
  const bucketRaw = getHeader("x-ratelimit-bucket");
  const retryAfterRaw = getHeader("retry-after");

  const limitNum = limitRaw !== null ? Number.parseInt(limitRaw, 10) : NaN;
  const remainingNum =
    remainingRaw !== null ? Number.parseInt(remainingRaw, 10) : NaN;

  const hasAnyRateLimitHeader =
    limitRaw !== null ||
    remainingRaw !== null ||
    tierRaw !== null ||
    resetRaw !== null ||
    bucketRaw !== null;

  const parsedBucket = normalizeRateLimitBucket(bucketRaw);
  const inferredBucket: ArenaRateLimitBucketName | null = parsedBucket
    ? parsedBucket
    : hasAnyRateLimitHeader
      ? isWriteHttpMethod(method)
        ? "write-minute"
        : "read-minute"
      : null;

  return {
    limit: Number.isFinite(limitNum) && limitNum >= 0 ? limitNum : null,
    remaining:
      Number.isFinite(remainingNum) && remainingNum >= 0 ? remainingNum : null,
    tier: tierRaw ? normalizeRateLimitTier(tierRaw, "free") : null,
    resetAtMs: parseTimestampMs(resetRaw, nowMs),
    bucket: inferredBucket,
    retryAfterMs: parseRetryAfterMs(retryAfterRaw, nowMs),
  };
}

/**
 * Computes wait duration before retrying after HTTP 429, honoring
 * `Retry-After` / `X-RateLimit-Reset` first with a 250ms buffer, then exponential backoff.
 */
export function computeRateLimitWaitMs(
  parsed: ParsedArenaRateLimitHeaders,
  attempt: number,
  options?: { nowMs?: number; maxWaitMs?: number }
): number {
  const nowMs = options?.nowMs ?? Date.now();
  const maxWaitMs = options?.maxWaitMs ?? 65_000;

  if (parsed.retryAfterMs !== null && parsed.retryAfterMs > 0) {
    return Math.min(parsed.retryAfterMs + 250, maxWaitMs);
  }

  if (parsed.resetAtMs !== null && parsed.resetAtMs > nowMs) {
    return Math.min(parsed.resetAtMs - nowMs + 250, maxWaitMs);
  }

  const base = 1500 * Math.pow(2, Math.max(0, attempt));
  return Math.min(base, maxWaitMs);
}

/**
 * In-process token bucket used as fallback when Redis is unreachable and
 * retained for backwards compatibility with existing unit tests.
 */
export class InMemoryTokenBucket {
  private tokens: number;
  private lastTs: number;
  private pauseUntil = 0;

  constructor(
    private capacity = 30,
    private readonly windowMs = 60_000
  ) {
    this.tokens = capacity;
    this.lastTs = Date.now();
  }

  public setCapacity(nextCapacity: number): void {
    if (nextCapacity > 0 && nextCapacity !== this.capacity) {
      this.capacity = nextCapacity;
      this.tokens = Math.min(this.tokens, nextCapacity);
    }
  }

  public syncRemaining(remaining: number, nowMs = Date.now()): void {
    this.tokens = Math.max(0, Math.min(this.capacity, remaining));
    this.lastTs = nowMs;
  }

  private get refillPerMs(): number {
    return Math.max(1, this.capacity) / this.windowMs;
  }

  public setPauseUntil(timestampMs: number): void {
    this.pauseUntil = Math.max(this.pauseUntil, timestampMs);
  }

  public tryAcquire(nowMs = Date.now()): number {
    if (this.pauseUntil > nowMs) {
      return Math.ceil(this.pauseUntil - nowMs);
    }

    const elapsed = Math.max(0, nowMs - this.lastTs);
    this.tokens = Math.min(
      this.capacity,
      this.tokens + elapsed * this.refillPerMs
    );
    this.lastTs = nowMs;

    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 0;
    }

    return Math.ceil((1 - this.tokens) / this.refillPerMs);
  }
}

const TOKEN_BUCKET_LUA = `
local bucket_key = KEYS[1]
local pause_key = KEYS[2]
local now_ms = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local refill_per_ms = tonumber(ARGV[3])
local ttl_ms = tonumber(ARGV[4])

local pause_until = tonumber(redis.call("GET", pause_key) or "0")
if pause_until > now_ms then
  return math.ceil(pause_until - now_ms)
end

local data = redis.call("HMGET", bucket_key, "tokens", "ts")
local tokens = tonumber(data[1])
local last_ts = tonumber(data[2])

if tokens == nil or last_ts == nil then
  tokens = capacity
  last_ts = now_ms
else
  local elapsed = math.max(0, now_ms - last_ts)
  tokens = math.min(capacity, tokens + (elapsed * refill_per_ms))
  last_ts = now_ms
end

if tokens >= 1 then
  tokens = tokens - 1
  redis.call("HSET", bucket_key, "tokens", tostring(tokens), "ts", tostring(last_ts))
  redis.call("PEXPIRE", bucket_key, ttl_ms)
  return 0
end

local needed = 1 - tokens
local wait_ms = math.ceil(needed / refill_per_ms)
redis.call("HSET", bucket_key, "tokens", tostring(tokens), "ts", tostring(last_ts))
redis.call("PEXPIRE", bucket_key, ttl_ms)
return wait_ms
`;

const WRITE_PACING_LUA = `
local key = KEYS[1]
local now_ms = tonumber(ARGV[1])
local min_gap_ms = tonumber(ARGV[2])

local last_ms = tonumber(redis.call("GET", key) or "0")
local elapsed = now_ms - last_ms
if last_ms > 0 and elapsed < min_gap_ms then
  return math.ceil(min_gap_ms - elapsed)
end

redis.call("SET", key, tostring(now_ms), "PX", 10000)
return 0
`;

function getBucketWindowMs(bucket: ArenaRateLimitBucketName): number {
  return bucket === "write-hour" ? 3_600_000 : 60_000;
}

function getDefaultBucketLimit(
  tier: ArenaRateLimitTier,
  bucket: ArenaRateLimitBucketName
): number {
  const cfg = ARENA_TIER_BUDGETS[tier];
  if (bucket === "read-minute") return cfg.readMinute;
  if (bucket === "write-minute") return cfg.writeMinute;
  return cfg.writeHour;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ArenaRateLimiterOptions {
  redis?: Redis | null;
  disableRedis?: boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  writePacingMs?: number;
}

/**
 * Header-driven dual-bucket rate limiter coordinating `read-minute`, `write-minute`,
 * and `write-hour` Are.na API v3.0.0 budgets in Redis (with automatic in-memory fallback).
 */
export class ArenaDualBucketRateLimiter {
  private readonly memory = new Map<string, InMemoryIdentityState>();
  private sharedRedis: Redis | null = null;
  private redisUnavailableUntil = 0;
  private readonly customRedis?: Redis | null;
  private readonly disableRedis: boolean;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly writePacingMs: number;

  constructor(options: ArenaRateLimiterOptions = {}) {
    this.customRedis = options.redis;
    this.disableRedis = Boolean(options.disableRedis);
    this.nowFn = options.now ?? (() => Date.now());
    this.sleepFn = options.sleep ?? sleep;
    this.writePacingMs = Math.max(
      WRITE_PACING_MIN_MS,
      Math.min(options.writePacingMs ?? DEFAULT_WRITE_PACING_MS, WRITE_PACING_MAX_MS)
    );
  }

  private getOrCreateMemoryState(
    identity: RateLimitIdentity
  ): InMemoryIdentityState {
    let state = this.memory.get(identity.identityKey);
    if (!state) {
      state = {
        tier: identity.tier,
        lastWriteAtMs: 0,
        buckets: {},
        localTokens: {},
      };
      this.memory.set(identity.identityKey, state);
    }
    return state;
  }

  private getOrCreateLocalBucket(
    state: InMemoryIdentityState,
    bucket: ArenaRateLimitBucketName
  ): InMemoryTokenBucket {
    const limit =
      state.buckets[bucket]?.limit ??
      Math.max(1, getDefaultBucketLimit(state.tier, bucket));
    let local = state.localTokens[bucket];
    if (!local) {
      local = new InMemoryTokenBucket(limit, getBucketWindowMs(bucket));
      state.localTokens[bucket] = local;
    } else {
      local.setCapacity(limit);
    }
    return local;
  }

  private async getRedis(): Promise<Redis | null> {
    if (this.disableRedis) return null;
    if (this.customRedis !== undefined) return this.customRedis;

    const now = this.nowFn();
    if (now < this.redisUnavailableUntil) {
      return null;
    }

    if (!this.sharedRedis) {
      this.sharedRedis = new Redis(getRedisUrl(), {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 1500,
        retryStrategy: () => null,
      });
      this.sharedRedis.on("error", () => {
        // Handled via graceful memory fallback below.
      });
    }

    try {
      if (
        this.sharedRedis.status === "wait" ||
        this.sharedRedis.status === "end"
      ) {
        await this.sharedRedis.connect();
      }
      if (this.sharedRedis.status !== "ready") {
        await this.sharedRedis.ping();
      }
      return this.sharedRedis;
    } catch {
      this.redisUnavailableUntil = now + 15_000;
      try {
        this.sharedRedis.disconnect();
      } catch {
        // Ignore cleanup errors
      }
      this.sharedRedis = null;
      return null;
    }
  }

  private redisPrefix(identityKey: string): string {
    return `loc-al:arena:rl:${identityKey}`;
  }

  /**
   * Enforces sequential 250–500ms write pacing + dual-bucket budget checks before
   * issuing a request to Are.na.
   */
  public async acquireSlot(
    identity: RateLimitIdentity,
    method: string
  ): Promise<void> {
    const isWrite = isWriteHttpMethod(method);
    const state = this.getOrCreateMemoryState(identity);
    const redis = await this.getRedis();

    // 1. Sequential write pacing (250-500ms between write mutations)
    if (isWrite) {
      await this.enforceWritePacing(identity, state, redis);
    }

    // 2. Acquire tokens from applicable buckets
    const bucketsToAcquire: ArenaRateLimitBucketName[] = isWrite
      ? ["write-minute", "write-hour"]
      : ["read-minute"];

    for (const bucket of bucketsToAcquire) {
      await this.acquireSingleBucket(identity, state, bucket, redis);
    }
  }

  private async enforceWritePacing(
    identity: RateLimitIdentity,
    state: InMemoryIdentityState,
    redis: Redis | null
  ): Promise<void> {
    const pacingKey = `${this.redisPrefix(identity.identityKey)}:last_write`;

    for (let attempt = 0; attempt < 4; attempt++) {
      const now = this.nowFn();
      let waitMs = 0;

      if (redis) {
        try {
          const res = await redis.eval(
            WRITE_PACING_LUA,
            1,
            pacingKey,
            String(now),
            String(this.writePacingMs)
          );
          waitMs = Number(res) || 0;
        } catch {
          waitMs = this.tryAcquireMemoryWritePace(state, now);
        }
      } else {
        waitMs = this.tryAcquireMemoryWritePace(state, now);
      }

      if (waitMs <= 0) {
        state.lastWriteAtMs = now;
        return;
      }

      await this.sleepFn(Math.min(waitMs, WRITE_PACING_MAX_MS));
    }
  }

  private tryAcquireMemoryWritePace(
    state: InMemoryIdentityState,
    now: number
  ): number {
    if (state.lastWriteAtMs > 0) {
      const elapsed = now - state.lastWriteAtMs;
      if (elapsed < this.writePacingMs) {
        return Math.ceil(this.writePacingMs - elapsed);
      }
    }
    state.lastWriteAtMs = now;
    return 0;
  }

  private async acquireSingleBucket(
    identity: RateLimitIdentity,
    state: InMemoryIdentityState,
    bucket: ArenaRateLimitBucketName,
    redis: Redis | null
  ): Promise<void> {
    const windowMs = getBucketWindowMs(bucket);
    const prefix = this.redisPrefix(identity.identityKey);
    const bucketKey = `${prefix}:tb:${bucket}`;
    const pauseKey = `${prefix}:pause:${bucket}`;

    let lastWaitMs = 0;

    for (let attempt = 0; attempt < 8; attempt++) {
      const now = this.nowFn();
      const capacity = Math.max(
        1,
        state.buckets[bucket]?.limit ??
          getDefaultBucketLimit(state.tier, bucket)
      );
      const refillPerMs = capacity / windowMs;
      let waitMs = 0;

      if (redis) {
        try {
          const result = await redis.eval(
            TOKEN_BUCKET_LUA,
            2,
            bucketKey,
            pauseKey,
            String(now),
            String(capacity),
            String(refillPerMs),
            String(windowMs * 2)
          );
          waitMs = Number(result) || 0;
        } catch {
          waitMs = this.getOrCreateLocalBucket(state, bucket).tryAcquire(now);
        }
      } else {
        waitMs = this.getOrCreateLocalBucket(state, bucket).tryAcquire(now);
      }

      if (waitMs <= 0) {
        return;
      }

      lastWaitMs = waitMs;
      if (attempt < 7) {
        await this.sleepFn(Math.min(waitMs, 15_000));
      }
    }

    const retryAfterSeconds = Math.max(1, Math.ceil((lastWaitMs || 5_000) / 1000));
    throw new ArenaRateLimitError(
      `Are.na ${bucket} rate-limit bucket exhausted after retries. Retry in ${retryAfterSeconds}s.`,
      {
        status: 429,
        response: new Response(null, {
          status: 429,
          headers: { "Retry-After": String(retryAfterSeconds) },
        }),
      }
    );
  }

  /**
   * Ingests `X-RateLimit-*` headers from every Are.na response into Redis and memory.
   */
  public async recordResponseHeaders(
    identity: RateLimitIdentity,
    headers: Headers | Record<string, string | undefined>,
    method: string,
    status: number
  ): Promise<ParsedArenaRateLimitHeaders> {
    const now = this.nowFn();
    const parsed = parseArenaRateLimitHeaders(headers, method, now);
    const state = this.getOrCreateMemoryState(identity);

    if (parsed.tier) {
      state.tier = parsed.tier;
    }

    const bucket: ArenaRateLimitBucketName =
      parsed.bucket ?? (isWriteHttpMethod(method) ? "write-minute" : "read-minute");
    const effectiveLimit =
      parsed.limit ??
      state.buckets[bucket]?.limit ??
      getDefaultBucketLimit(state.tier, bucket);
    const effectiveRemaining =
      parsed.remaining ??
      (status === 429
        ? 0
        : Math.max(
            0,
            (state.buckets[bucket]?.remaining ?? effectiveLimit) - 1
          ));

    let pausedUntilMs = state.buckets[bucket]?.pausedUntilMs ?? null;
    if (status === 429 || effectiveRemaining === 0) {
      const waitMs =
        status === 429
          ? computeRateLimitWaitMs(parsed, 0, { nowMs: now })
          : parsed.resetAtMs && parsed.resetAtMs > now
            ? Math.min(parsed.resetAtMs - now + 250, 65_000)
            : 0;
      if (waitMs > 0) {
        pausedUntilMs = Math.max(pausedUntilMs ?? 0, now + waitMs);
      }
    }

    const snapshot: StoredBucketState = {
      limit: effectiveLimit,
      remaining: effectiveRemaining,
      resetAtMs: parsed.resetAtMs ?? state.buckets[bucket]?.resetAtMs ?? null,
      pausedUntilMs,
      source:
        parsed.limit !== null || parsed.remaining !== null
          ? "header"
          : state.buckets[bucket]?.source ?? "default",
      updatedAtMs: now,
    };

    state.buckets[bucket] = snapshot;

    const localBucket = this.getOrCreateLocalBucket(state, bucket);
    if (effectiveLimit > 0) {
      localBucket.setCapacity(effectiveLimit);
    }
    if (parsed.remaining !== null) {
      localBucket.syncRemaining(parsed.remaining, now);
    }
    if (pausedUntilMs && pausedUntilMs > now) {
      localBucket.setPauseUntil(pausedUntilMs);
    }

    const redis = await this.getRedis();
    if (redis) {
      const prefix = this.redisPrefix(identity.identityKey);
      const telemetryKey = `${prefix}:meta:${bucket}`;
      const pauseKey = `${prefix}:pause:${bucket}`;
      const tierKey = `${prefix}:tier`;
      const ttlSeconds = bucket === "write-hour" ? 7200 : 600;

      try {
        const pipe = redis.pipeline();
        pipe.set(tierKey, state.tier, "EX", 86_400);
        pipe.hset(telemetryKey, {
          limit: String(snapshot.limit),
          remaining: String(snapshot.remaining),
          resetAtMs: snapshot.resetAtMs ? String(snapshot.resetAtMs) : "",
          pausedUntilMs: snapshot.pausedUntilMs
            ? String(snapshot.pausedUntilMs)
            : "",
          source: snapshot.source,
          updatedAtMs: String(snapshot.updatedAtMs),
        });
        pipe.expire(telemetryKey, ttlSeconds);

        if (pausedUntilMs && pausedUntilMs > now) {
          pipe.set(
            pauseKey,
            String(pausedUntilMs),
            "PX",
            Math.max(1000, pausedUntilMs - now + 1000)
          );
        }
        await pipe.exec();
      } catch {
        // Memory state already updated.
      }
    }

    return parsed;
  }

  /**
   * Explicitly records a pause window for a bucket (used on 429 responses).
   */
  public async recordPause(
    identity: RateLimitIdentity,
    bucket: ArenaRateLimitBucketName,
    waitMs: number
  ): Promise<void> {
    const now = this.nowFn();
    const clamped = Math.max(250, Math.min(waitMs, 120_000));
    const pauseUntil = now + clamped;
    const state = this.getOrCreateMemoryState(identity);

    const existing = state.buckets[bucket];
    state.buckets[bucket] = {
      limit: existing?.limit ?? getDefaultBucketLimit(state.tier, bucket),
      remaining: 0,
      resetAtMs: pauseUntil,
      pausedUntilMs: pauseUntil,
      source: existing?.source ?? "header",
      updatedAtMs: now,
    };
    this.getOrCreateLocalBucket(state, bucket).setPauseUntil(pauseUntil);

    const redis = await this.getRedis();
    if (redis) {
      const prefix = this.redisPrefix(identity.identityKey);
      try {
        await redis.set(
          `${prefix}:pause:${bucket}`,
          String(pauseUntil),
          "PX",
          clamped + 1000
        );
      } catch {
        // Fallback already updated
      }
    }
  }

  /**
   * Returns live multi-bucket budget telemetry for `/settings/sync` and `/api/bridge/ratelimit`.
   */
  public async getTelemetry(
    identity: RateLimitIdentity
  ): Promise<ArenaRateLimitTelemetry> {
    const now = this.nowFn();
    const state = this.getOrCreateMemoryState(identity);
    const redis = await this.getRedis();
    let tier = state.tier;

    const bucketNames: ArenaRateLimitBucketName[] = [
      "read-minute",
      "write-minute",
      "write-hour",
    ];
    const snapshots = {} as Record<
      ArenaRateLimitBucketName,
      ArenaRateLimitBucketSnapshot
    >;

    if (redis) {
      const prefix = this.redisPrefix(identity.identityKey);
      try {
        const storedTier = await redis.get(`${prefix}:tier`);
        if (storedTier) {
          tier = normalizeRateLimitTier(storedTier, tier);
        }

        for (const bucket of bucketNames) {
          const [meta, pauseRaw] = await Promise.all([
            redis.hgetall(`${prefix}:meta:${bucket}`),
            redis.get(`${prefix}:pause:${bucket}`),
          ]);
          const fallbackLimit = getDefaultBucketLimit(tier, bucket);
          const hasMeta = meta && Object.keys(meta).length > 0;
          const limit = hasMeta
            ? Number.parseInt(meta.limit ?? "", 10)
            : fallbackLimit;
          const remaining = hasMeta
            ? Number.parseInt(meta.remaining ?? "", 10)
            : fallbackLimit;
          const resetAtMs = hasMeta && meta.resetAtMs ? Number(meta.resetAtMs) : null;
          const pauseMs = pauseRaw
            ? Number(pauseRaw)
            : hasMeta && meta.pausedUntilMs
              ? Number(meta.pausedUntilMs)
              : null;
          const updatedAtMs =
            hasMeta && meta.updatedAtMs ? Number(meta.updatedAtMs) : null;

          snapshots[bucket] = {
            bucket,
            limit: Number.isFinite(limit) ? limit : fallbackLimit,
            remaining: Number.isFinite(remaining) ? remaining : fallbackLimit,
            resetAt:
              resetAtMs && Number.isFinite(resetAtMs)
                ? new Date(resetAtMs).toISOString()
                : null,
            pausedUntil:
              pauseMs && Number.isFinite(pauseMs) && pauseMs > now
                ? new Date(pauseMs).toISOString()
                : null,
            source: hasMeta && meta.source === "header" ? "header" : "default",
            updatedAt:
              updatedAtMs && Number.isFinite(updatedAtMs)
                ? new Date(updatedAtMs).toISOString()
                : null,
          };
        }

        return {
          identityKey: identity.identityKey,
          source: identity.source,
          arenaUserId: identity.arenaUserId,
          arenaUsername: identity.arenaUsername,
          tier,
          redisConnected: true,
          buckets: snapshots,
        };
      } catch {
        // Fall back to in-memory snapshots below
      }
    }

    for (const bucket of bucketNames) {
      const stored = state.buckets[bucket];
      const fallbackLimit = getDefaultBucketLimit(tier, bucket);
      const resetExpired =
        stored?.resetAtMs !== null &&
        stored?.resetAtMs !== undefined &&
        stored.resetAtMs <= now;

      snapshots[bucket] = {
        bucket,
        limit: stored?.limit ?? fallbackLimit,
        remaining: resetExpired
          ? stored?.limit ?? fallbackLimit
          : stored?.remaining ?? fallbackLimit,
        resetAt:
          stored?.resetAtMs && stored.resetAtMs > now
            ? new Date(stored.resetAtMs).toISOString()
            : null,
        pausedUntil:
          stored?.pausedUntilMs && stored.pausedUntilMs > now
            ? new Date(stored.pausedUntilMs).toISOString()
            : null,
        source: stored?.source ?? "default",
        updatedAt: stored?.updatedAtMs
          ? new Date(stored.updatedAtMs).toISOString()
          : null,
      };
    }

    return {
      identityKey: identity.identityKey,
      source: identity.source,
      arenaUserId: identity.arenaUserId,
      arenaUsername: identity.arenaUsername,
      tier,
      redisConnected: false,
      buckets: snapshots,
    };
  }
}

declare global {
  var __locAlArenaRateLimiter: ArenaDualBucketRateLimiter | undefined;
}

export function getSharedArenaRateLimiter(): ArenaDualBucketRateLimiter {
  if (!globalThis.__locAlArenaRateLimiter) {
    globalThis.__locAlArenaRateLimiter = new ArenaDualBucketRateLimiter();
  }
  return globalThis.__locAlArenaRateLimiter;
}
