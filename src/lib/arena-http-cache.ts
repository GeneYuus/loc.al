import { createHash } from "node:crypto";
import { eq, like, lt } from "drizzle-orm";
import { db } from "@/db";
import { arenaHttpCache } from "@/db/schema";

if (typeof window !== "undefined") {
  throw new Error("arena-http-cache must never be imported in client code.");
}

export const PUBLIC_CACHE_DEFAULT_MAX_AGE_SECONDS = 300;
const AUTH_ETAG_TTL_SECONDS = 24 * 60 * 60; // Keep ETag entries 24h for If-None-Match revalidation
const MAX_MEMORY_CACHE_ENTRIES = 256;

export interface CachedArenaHttpRecord {
  cacheKey: string;
  etag: string | null;
  statusCode: number;
  bodyJson: unknown;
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
 * Returns true if the target Are.na GET path supports ETag / HTTP caching.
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

/**
 * Bounded in-memory LRU cache store used for offline PostgreSQL fallback and unit tests.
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
      // Keep ETag entries until their expiresAt passes
      if (entry.expiresAt.getTime() <= nowMs) {
        this.entries.delete(key);
      }
    }
  }
}

/**
 * PostgreSQL `arena_http_cache` store with automatic bounded in-memory fallback
 * when PostgreSQL is offline or the table is not yet initialized.
 */
export class PostgresArenaHttpCacheStore implements ArenaHttpCacheStore {
  private readonly fallback = new MemoryArenaHttpCacheStore();
  private dbUnavailableUntil = 0;

  private isDbTemporarilyOffline(): boolean {
    return Date.now() < this.dbUnavailableUntil;
  }

  private markDbOffline(): void {
    this.dbUnavailableUntil = Date.now() + 15_000;
  }

  public async get(cacheKey: string): Promise<CachedArenaHttpRecord | null> {
    if (this.isDbTemporarilyOffline()) {
      return this.fallback.get(cacheKey);
    }

    try {
      const [row] = await db
        .select()
        .from(arenaHttpCache)
        .where(eq(arenaHttpCache.cacheKey, cacheKey))
        .limit(1);

      if (!row) {
        return this.fallback.get(cacheKey);
      }

      const record: CachedArenaHttpRecord = {
        cacheKey: row.cacheKey,
        etag: row.etag ?? null,
        statusCode: row.statusCode,
        bodyJson: row.bodyJson,
        expiresAt: row.expiresAt,
        updatedAt: row.updatedAt,
      };
      await this.fallback.set(record);
      return record;
    } catch {
      this.markDbOffline();
      return this.fallback.get(cacheKey);
    }
  }

  public async set(record: CachedArenaHttpRecord): Promise<void> {
    await this.fallback.set(record);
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
    await this.fallback.deleteByPrefix(prefix);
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
    await this.fallback.pruneExpired(now);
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
  var __localnaArenaHttpCacheStore: PostgresArenaHttpCacheStore | undefined;
}

export function getSharedArenaHttpCacheStore(): ArenaHttpCacheStore {
  if (!globalThis.__localnaArenaHttpCacheStore) {
    globalThis.__localnaArenaHttpCacheStore = new PostgresArenaHttpCacheStore();
  }
  return globalThis.__localnaArenaHttpCacheStore;
}

/**
 * Builds a synthetic HTTP JSON `Response` from a cached `arena_http_cache` entry.
 */
export function buildCachedJsonResponse(
  record: CachedArenaHttpRecord,
  cacheStatus: "HIT" | "REVALIDATED"
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "X-Localna-Cache": cacheStatus,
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
 * Computes cache persistence metadata for a successful upstream GET JSON response.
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

  if (!params.isAuthenticated) {
    // Public guest responses honor Cache-Control: max-age=300, public (or upstream max-age)
    const maxAgeSeconds =
      cc.maxAgeSeconds !== null
        ? cc.maxAgeSeconds
        : PUBLIC_CACHE_DEFAULT_MAX_AGE_SECONDS;
    if (maxAgeSeconds <= 0 && !etag) {
      return null;
    }
    const ttlSeconds = Math.max(maxAgeSeconds, etag ? PUBLIC_CACHE_DEFAULT_MAX_AGE_SECONDS : 0);
    return {
      cacheKey: params.cacheKey,
      etag,
      statusCode: params.statusCode,
      bodyJson: params.bodyJson,
      expiresAt: new Date(nowMs + ttlSeconds * 1000),
      updatedAt: new Date(nowMs),
    };
  }

  // Authenticated responses cache whenever an ETag is present for If-None-Match revalidation
  if (!etag) {
    return null;
  }

  return {
    cacheKey: params.cacheKey,
    etag,
    statusCode: params.statusCode,
    bodyJson: params.bodyJson,
    expiresAt: new Date(nowMs + AUTH_ETAG_TTL_SECONDS * 1000),
    updatedAt: new Date(nowMs),
  };
}
