import { createHash } from "node:crypto";
import { eq, like, lt } from "drizzle-orm";
import { db } from "@/db";
import { arenaHttpCache } from "@/db/schema";
import { getSharedRedisClient, markSharedRedisUnavailable } from "./redis";

if (typeof window !== "undefined") {
  throw new Error("arena-http-cache must never be imported in client code.");
}

export const PUBLIC_CACHE_DEFAULT_MAX_AGE_SECONDS = 300;
const MAX_MEMORY_CACHE_ENTRIES = 512;
export const REDIS_ARENA_CACHE_PREFIX = "arena:v3:";

export interface ArenaSwrTtlPolicy {
  freshSeconds: number;
  staleSeconds: number;
}

export const ARENA_SWR_TTL_POLICIES = {
  users: { freshSeconds: 5 * 60, staleSeconds: 24 * 60 * 60 },
  channels: { freshSeconds: 2 * 60, staleSeconds: 60 * 60 },
  meFeed: { freshSeconds: 60, staleSeconds: 10 * 60 },
  search: { freshSeconds: 2 * 60, staleSeconds: 15 * 60 },
  default: { freshSeconds: 2 * 60, staleSeconds: 60 * 60 },
} as const satisfies Record<string, ArenaSwrTtlPolicy>;

export interface CachedArenaHttpRecord {
  cacheKey: string;
  etag: string | null;
  statusCode: number;
  bodyJson: unknown;
  cachedAt?: Date;
  staleAt?: Date;
  expiresAt: Date;
  updatedAt: Date;
}

export interface ArenaHttpCacheStore {
  get(cacheKey: string): Promise<CachedArenaHttpRecord | null>;
  set(record: CachedArenaHttpRecord): Promise<void>;
  deleteByPrefix(prefix: string): Promise<void>;
  pruneExpired?(now?: Date): Promise<void>;
}

/**
 * Normalizes an Are.na API URL with sorted query parameters and binds it to the
 * caller's identity scope (`guest`, `arena:<id>`, `local:<id>`, or `server`) so
 * private authenticated responses can never leak across users or guests.
 */
export function buildArenaCacheKey(scope: string, rawUrl: string): string {
  const safeScope = scope.replace(/[^a-zA-Z0-9:_-]/g, "_").slice(0, 64) || "guest";
  try {
    const parsed = new URL(rawUrl);
    const entries = Array.from(parsed.searchParams.entries()).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    const normalizedQuery = new URLSearchParams(entries).toString();
    const canonicalPath = normalizedQuery
      ? `${parsed.pathname}?${normalizedQuery}`
      : parsed.pathname;

    if (canonicalPath.length <= 180) {
      return `${safeScope}:GET:${canonicalPath}`;
    }
    const digest = createHash("sha256").update(canonicalPath).digest("hex").slice(0, 24);
    return `${safeScope}:GET:${parsed.pathname}#${digest}`;
  } catch {
    const digest = createHash("sha256").update(rawUrl).digest("hex").slice(0, 32);
    return `${safeScope}:GET:${digest}`;
  }
}

/**
 * Maps a canonical cacheKey (`${scope}:GET:${canonicalUrl}`) to its namespaced
 * Redis L2 key (`arena:v3:${scope}:GET:${canonicalUrl}`).
 */
export function buildRedisArenaCacheKey(cacheKey: string): string {
  return `${REDIS_ARENA_CACHE_PREFIX}${cacheKey}`;
}

/**
 * Resolves fresh & stale-while-revalidate TTL budgets by Are.na v3 endpoint pattern.
 */
export function resolveArenaSwrTtlPolicy(
  rawUrlOrCacheKey: string
): ArenaSwrTtlPolicy {
  let pathname = rawUrlOrCacheKey;
  if (rawUrlOrCacheKey.includes(":GET:")) {
    pathname = rawUrlOrCacheKey.slice(rawUrlOrCacheKey.indexOf(":GET:") + 5);
  } else {
    try {
      pathname = new URL(rawUrlOrCacheKey).pathname;
    } catch {
      pathname = rawUrlOrCacheKey;
    }
  }
  const cleanPath = pathname.split("?")[0]?.toLowerCase() ?? "";

  if (cleanPath.startsWith("/v3/me/feed") || cleanPath === "/v3/me") {
    return ARENA_SWR_TTL_POLICIES.meFeed;
  }
  if (cleanPath.startsWith("/v3/users")) {
    return ARENA_SWR_TTL_POLICIES.users;
  }
  if (cleanPath.startsWith("/v3/channels")) {
    return ARENA_SWR_TTL_POLICIES.channels;
  }
  if (cleanPath.startsWith("/v3/search")) {
    return ARENA_SWR_TTL_POLICIES.search;
  }
  return ARENA_SWR_TTL_POLICIES.default;
}

export interface ParsedCacheControl {
  maxAgeSeconds: number | null;
  isPublic: boolean;
  isPrivate: boolean;
  noStore: boolean;
  noCache: boolean;
}

/**
 * Parses HTTP `Cache-Control` response headers (e.g. `max-age=300, public`).
 */
export function parseCacheControlHeader(
  header: string | null | undefined
): ParsedCacheControl {
  const result: ParsedCacheControl = {
    maxAgeSeconds: null,
    isPublic: false,
    isPrivate: false,
    noStore: false,
    noCache: false,
  };

  if (!header) return result;

  const directives = header
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);

  for (const directive of directives) {
    if (directive === "public") result.isPublic = true;
    else if (directive === "private") result.isPrivate = true;
    else if (directive === "no-store") result.noStore = true;
    else if (directive === "no-cache") result.noCache = true;
    else if (directive.startsWith("max-age=")) {
      const value = Number.parseInt(directive.slice("max-age=".length), 10);
      if (Number.isFinite(value) && value >= 0) {
        result.maxAgeSeconds = value;
      }
    }
  }

  return result;
}

/**
 * Returns true if the target Are.na GET path supports ETag / HTTP SWR caching.
 */
export function isCacheableArenaGetUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.pathname.startsWith("/v3/")) {
      return false;
    }
    // Never cache presign or OAuth token routes
    if (
      parsed.pathname.startsWith("/v3/uploads") ||
      parsed.pathname.startsWith("/v3/oauth")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

interface SerializedRedisRecord {
  statusCode: number;
  etag: string | null;
  bodyJson: unknown;
  cachedAt: number;
  staleAt: number;
  expiresAt: number;
}

function serializeForRedis(record: CachedArenaHttpRecord): string {
  const cachedAtMs = (record.cachedAt ?? record.updatedAt).getTime();
  const staleAtMs = (record.staleAt ?? record.expiresAt).getTime();
  const expiresAtMs = record.expiresAt.getTime();
  const payload: SerializedRedisRecord = {
    statusCode: record.statusCode,
    etag: record.etag,
    bodyJson: record.bodyJson,
    cachedAt: cachedAtMs,
    staleAt: staleAtMs,
    expiresAt: expiresAtMs,
  };
  return JSON.stringify(payload);
}

function deserializeFromRedis(
  cacheKey: string,
  raw: string
): CachedArenaHttpRecord | null {
  try {
    const parsed = JSON.parse(raw) as Partial<SerializedRedisRecord>;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof parsed.statusCode !== "number" ||
      typeof parsed.expiresAt !== "number" ||
      !Number.isFinite(parsed.expiresAt)
    ) {
      return null;
    }
    const cachedAtMs =
      typeof parsed.cachedAt === "number" && Number.isFinite(parsed.cachedAt)
        ? parsed.cachedAt
        : Date.now();
    const staleAtMs =
      typeof parsed.staleAt === "number" && Number.isFinite(parsed.staleAt)
        ? parsed.staleAt
        : parsed.expiresAt;
    return {
      cacheKey,
      etag: typeof parsed.etag === "string" ? parsed.etag : null,
      statusCode: parsed.statusCode,
      bodyJson: parsed.bodyJson,
      cachedAt: new Date(cachedAtMs),
      staleAt: new Date(staleAtMs),
      expiresAt: new Date(parsed.expiresAt),
      updatedAt: new Date(cachedAtMs),
    };
  } catch {
    return null;
  }
}

/**
 * Bounded in-memory L1 LRU cache store used for fast hot hits, Demo Mode,
 * offline Redis/PostgreSQL fallback, and unit tests.
 */
export class MemoryArenaHttpCacheStore implements ArenaHttpCacheStore {
  private readonly entries = new Map<string, CachedArenaHttpRecord>();

  constructor(private readonly maxEntries = MAX_MEMORY_CACHE_ENTRIES) {}

  public async get(cacheKey: string): Promise<CachedArenaHttpRecord | null> {
    const entry = this.entries.get(cacheKey);
    if (!entry) return null;
    // Refresh LRU order
    this.entries.delete(cacheKey);
    this.entries.set(cacheKey, entry);
    return entry;
  }

  public async set(record: CachedArenaHttpRecord): Promise<void> {
    if (this.entries.has(record.cacheKey)) {
      this.entries.delete(record.cacheKey);
    }
    this.entries.set(record.cacheKey, record);
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey) {
        this.entries.delete(oldestKey);
      } else {
        break;
      }
    }
  }

  public async deleteByPrefix(prefix: string): Promise<void> {
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  public async pruneExpired(now = new Date()): Promise<void> {
    const nowMs = now.getTime();
    for (const [key, entry] of this.entries.entries()) {
      if (entry.expiresAt.getTime() <= nowMs) {
        this.entries.delete(key);
      }
    }
  }
}

/**
 * Layered L1 (in-memory LRU) + L2 (shared Redis singleton) + L3 (PostgreSQL
 * `arena_http_cache`) store. Degrades seamlessly to L1 memory-only whenever
 * Redis or PostgreSQL is unconfigured or offline (including Demo Mode).
 */
export class PostgresArenaHttpCacheStore implements ArenaHttpCacheStore {
  private readonly l1 = new MemoryArenaHttpCacheStore();
  private dbUnavailableUntil = 0;

  private isDbTemporarilyOffline(): boolean {
    return Date.now() < this.dbUnavailableUntil;
  }

  private markDbOffline(): void {
    this.dbUnavailableUntil = Date.now() + 15_000;
  }

  private async readFromRedis(
    cacheKey: string
  ): Promise<CachedArenaHttpRecord | null> {
    const redis = getSharedRedisClient();
    if (!redis || redis.status !== "ready") {
      return null;
    }
    try {
      const raw = await redis.get(buildRedisArenaCacheKey(cacheKey));
      if (!raw) return null;
      return deserializeFromRedis(cacheKey, raw);
    } catch {
      markSharedRedisUnavailable();
      return null;
    }
  }

  private async writeToRedis(record: CachedArenaHttpRecord): Promise<void> {
    const redis = getSharedRedisClient();
    if (!redis || redis.status !== "ready") {
      return;
    }
    const ttlSeconds = Math.max(
      1,
      Math.ceil((record.expiresAt.getTime() - Date.now()) / 1000)
    );
    try {
      await redis.set(
        buildRedisArenaCacheKey(record.cacheKey),
        serializeForRedis(record),
        "EX",
        ttlSeconds
      );
    } catch {
      markSharedRedisUnavailable();
    }
  }

  private async deletePrefixFromRedis(prefix: string): Promise<void> {
    const redis = getSharedRedisClient();
    if (!redis || redis.status !== "ready") {
      return;
    }
    const pattern = `${buildRedisArenaCacheKey(prefix)}*`;
    try {
      let cursor = "0";
      let iterations = 0;
      do {
        const [nextCursor, keys] = await redis.scan(
          cursor,
          "MATCH",
          pattern,
          "COUNT",
          100
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          await redis.del(...keys);
        }
        iterations += 1;
      } while (cursor !== "0" && iterations < 50);
    } catch {
      markSharedRedisUnavailable();
    }
  }

  public async get(cacheKey: string): Promise<CachedArenaHttpRecord | null> {
    // 1. L1 in-memory LRU hit (0ms)
    const l1Hit = await this.l1.get(cacheKey);
    if (l1Hit) {
      return l1Hit;
    }

    // 2. L2 shared Redis hit (~1ms)
    const l2Hit = await this.readFromRedis(cacheKey);
    if (l2Hit) {
      await this.l1.set(l2Hit);
      return l2Hit;
    }

    // 3. L3 PostgreSQL durable cache fallback
    if (this.isDbTemporarilyOffline()) {
      return null;
    }

    try {
      const [row] = await db
        .select()
        .from(arenaHttpCache)
        .where(eq(arenaHttpCache.cacheKey, cacheKey))
        .limit(1);

      if (!row) {
        return null;
      }

      const policy = resolveArenaSwrTtlPolicy(row.cacheKey);
      const cachedAt = row.updatedAt;
      const computedStaleMs = Math.min(
        row.expiresAt.getTime(),
        cachedAt.getTime() + policy.freshSeconds * 1000
      );

      const record: CachedArenaHttpRecord = {
        cacheKey: row.cacheKey,
        etag: row.etag ?? null,
        statusCode: row.statusCode,
        bodyJson: row.bodyJson,
        cachedAt,
        staleAt: new Date(computedStaleMs),
        expiresAt: row.expiresAt,
        updatedAt: row.updatedAt,
      };
      await this.l1.set(record);
      if (record.expiresAt.getTime() > Date.now()) {
        void this.writeToRedis(record);
      }
      return record;
    } catch {
      this.markDbOffline();
      return null;
    }
  }

  public async set(record: CachedArenaHttpRecord): Promise<void> {
    await this.l1.set(record);
    await this.writeToRedis(record);

    if (this.isDbTemporarilyOffline()) {
      return;
    }

    try {
      await db
        .insert(arenaHttpCache)
        .values({
          cacheKey: record.cacheKey,
          etag: record.etag,
          statusCode: record.statusCode,
          bodyJson: record.bodyJson,
          expiresAt: record.expiresAt,
          updatedAt: record.updatedAt,
        })
        .onConflictDoUpdate({
          target: arenaHttpCache.cacheKey,
          set: {
            etag: record.etag,
            statusCode: record.statusCode,
            bodyJson: record.bodyJson,
            expiresAt: record.expiresAt,
            updatedAt: record.updatedAt,
          },
        });
    } catch {
      this.markDbOffline();
    }
  }

  public async deleteByPrefix(prefix: string): Promise<void> {
    await this.l1.deleteByPrefix(prefix);
    await this.deletePrefixFromRedis(prefix);

    if (this.isDbTemporarilyOffline()) {
      return;
    }

    try {
      const escaped = prefix.replace(/[\\%_]/g, (m) => `\\${m}`);
      await db
        .delete(arenaHttpCache)
        .where(like(arenaHttpCache.cacheKey, `${escaped}%`));
    } catch {
      this.markDbOffline();
    }
  }

  public async pruneExpired(now = new Date()): Promise<void> {
    await this.l1.pruneExpired(now);
    if (this.isDbTemporarilyOffline()) {
      return;
    }

    try {
      await db
        .delete(arenaHttpCache)
        .where(lt(arenaHttpCache.expiresAt, now));
    } catch {
      this.markDbOffline();
    }
  }
}

declare global {
  var __locAlArenaHttpCacheStore: PostgresArenaHttpCacheStore | undefined;
}

export function getSharedArenaHttpCacheStore(): ArenaHttpCacheStore {
  if (!globalThis.__locAlArenaHttpCacheStore) {
    globalThis.__locAlArenaHttpCacheStore = new PostgresArenaHttpCacheStore();
  }
  return globalThis.__locAlArenaHttpCacheStore;
}

/**
 * Invalidates scope-partitioned L1/L2/L3 Are.na HTTP cache entries for explicit
 * user-triggered refreshes so fresh upstream payloads are fetched immediately.
 */
export async function invalidateArenaHttpCacheForScope(
  scope: string,
  pathPrefixes: readonly string[] = ["/v3/channels", "/v3/users", "/v3/me"],
  store: ArenaHttpCacheStore = getSharedArenaHttpCacheStore()
): Promise<void> {
  const safeScope =
    scope.replace(/[^a-zA-Z0-9:_-]/g, "_").slice(0, 64) || "guest";
  await Promise.all(
    pathPrefixes.map((rawPrefix) => {
      const cleanPath = rawPrefix.startsWith("/") ? rawPrefix : `/${rawPrefix}`;
      return store.deleteByPrefix(`${safeScope}:GET:${cleanPath}`);
    })
  );
}

/**
 * Builds a synthetic HTTP JSON `Response` from a cached `arena_http_cache` entry.
 */
export function buildCachedJsonResponse(
  record: CachedArenaHttpRecord,
  cacheStatus: "HIT" | "STALE" | "REVALIDATED"
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "X-Loc-Al-Cache": cacheStatus,
  });
  if (record.etag) {
    headers.set("ETag", record.etag);
  }
  return new Response(JSON.stringify(record.bodyJson), {
    status: record.statusCode || 200,
    headers,
  });
}

/**
 * Computes SWR cache persistence metadata for a successful upstream GET JSON response
 * for BOTH guest and authenticated scopes (strictly partitioned by `cacheKey` scope).
 */
export function computeCacheRecordFromResponse(params: {
  cacheKey: string;
  statusCode: number;
  headers: Headers;
  bodyJson: unknown;
  isAuthenticated: boolean;
  nowMs?: number;
}): CachedArenaHttpRecord | null {
  const nowMs = params.nowMs ?? Date.now();
  const cc = parseCacheControlHeader(params.headers.get("cache-control"));
  if (cc.noStore) {
    return null;
  }

  const etag = params.headers.get("etag")?.trim() || null;
  const policy = resolveArenaSwrTtlPolicy(params.cacheKey);

  let freshSeconds = policy.freshSeconds;
  let staleSeconds = policy.staleSeconds;

  if (!params.isAuthenticated) {
    // Public guest responses honor upstream Cache-Control max-age when larger than default fresh TTL
    const headerMaxAge =
      cc.maxAgeSeconds !== null
        ? cc.maxAgeSeconds
        : PUBLIC_CACHE_DEFAULT_MAX_AGE_SECONDS;
    if (headerMaxAge <= 0 && !etag) {
      return null;
    }
    freshSeconds = Math.max(freshSeconds, headerMaxAge);
    staleSeconds = Math.max(staleSeconds, freshSeconds);
  } else {
    // Authenticated responses also respect explicit `max-age=0` only as immediate stale (still SWR-eligible)
    if (cc.maxAgeSeconds !== null && cc.maxAgeSeconds > freshSeconds) {
      freshSeconds = cc.maxAgeSeconds;
    }
    staleSeconds = Math.max(staleSeconds, freshSeconds);
  }

  const cachedAt = new Date(nowMs);
  const staleAt = new Date(nowMs + freshSeconds * 1000);
  const expiresAt = new Date(nowMs + staleSeconds * 1000);

  return {
    cacheKey: params.cacheKey,
    etag,
    statusCode: params.statusCode,
    bodyJson: params.bodyJson,
    cachedAt,
    staleAt,
    expiresAt,
    updatedAt: cachedAt,
  };
}
