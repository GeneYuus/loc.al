/**
 * Client-side Stale-While-Revalidate (SWR) route cache with bounded LRU eviction,
 * single-flight request deduplication, epoch-guarded prefix invalidation,
 * error non-caching, AbortSignal support, and pointer-intent prefetch.
 *
 * Mirrors the 0ms instant-render architecture of `src/lib/block-cache.ts` for page routes.
 */

export { normalizeUsernameParam, safeDecodeParam } from "@/lib/url-utils";

export const ROUTE_CACHE_MAX_ENTRIES = 64;
export const ROUTE_CACHE_DEFAULT_STALE_MS = 30_000;
export const ROUTE_CACHE_DEFAULT_MAX_AGE_MS = 300_000;
export const ROUTE_PREFETCH_DEBOUNCE_MS = 80;
export const ROUTE_CACHE_SESSION_STORAGE_KEY = "loc_al_rc_v1";
export const ROUTE_CACHE_BUILD_VERSION_KEY = "loc_al_rc_build";
export const ROUTE_CACHE_SESSION_MAX_ENTRIES = 24;
export const ROUTE_CACHE_SESSION_MAX_ENTRY_BYTES = 131_072;

export class RouteFetchError extends Error {
  readonly status: number;
  readonly dbUnavailable: boolean;
  readonly retryAfterSeconds?: number;
  readonly canInspectOnBridge?: boolean;

  constructor(
    message: string,
    options: {
      status: number;
      dbUnavailable?: boolean;
      retryAfterSeconds?: number;
      canInspectOnBridge?: boolean;
    }
  ) {
    super(message);
    this.name = "RouteFetchError";
    this.status = options.status;
    this.dbUnavailable = Boolean(options.dbUnavailable);
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.canInspectOnBridge = options.canInspectOnBridge;
  }
}

/**
 * Safely parses JSON from a Fetch Response without throwing on empty or malformed bodies.
 */
export async function safeReadJson<T = Record<string, unknown>>(
  res: Response
): Promise<Partial<T>> {
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === "object") {
      return parsed as Partial<T>;
    }
    return {};
  } catch {
    return {};
  }
}

export interface RouteCacheEntry<T> {
  data: T;
  fetchedAt: number;
}

export interface RouteCacheReadOptions {
  maxAgeMs?: number;
  now?: number;
  /**
   * Defaults to `false` so render-time cache reads remain pure and never mutate
   * LRU Map ordering during React render. Pass `true` inside effects / SWR.
   */
  touch?: boolean;
}

export interface FetchRouteSWROptions<T> {
  staleMs?: number;
  maxAgeMs?: number;
  force?: boolean;
  now?: number;
  signal?: AbortSignal;
  shouldCache?: (data: T) => boolean;
  onUpdate?: (data: T) => void;
}

export interface RouteCacheConfig {
  maxEntries?: number;
}

interface InternalEntry {
  data: unknown;
  fetchedAt: number;
}

const routeCache = new Map<string, InternalEntry>();
const inflightRequests = new Map<string, Promise<unknown>>();
let maxCacheEntries = ROUTE_CACHE_MAX_ENTRIES;
let invalidationEpoch = 0;
let sessionHydrated = false;

function getSessionStorageSafe(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      return window.sessionStorage;
    }
    if (
      typeof globalThis !== "undefined" &&
      "sessionStorage" in globalThis &&
      globalThis.sessionStorage
    ) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore SecurityError / disabled storage
  }
  return null;
}

/**
 * Only persist hot read-only view routes (`/api/feed`, `/api/channels`, `/api/users`)
 * into `sessionStorage` so auth/session endpoints are never serialized to storage.
 */
export function isPersistableHotRouteKey(key: string): boolean {
  if (!key || !key.startsWith("/api/")) return false;
  if (key.startsWith("/api/auth")) return false;
  return (
    key === "/api/feed" ||
    key.startsWith("/api/feed?") ||
    key.startsWith("/api/feed/discovery") ||
    key === "/api/channels" ||
    key.startsWith("/api/channels?") ||
    key.startsWith("/api/channels/") ||
    key.startsWith("/api/users/") ||
    key.startsWith("/api/arena/following") ||
    key.startsWith("/api/arena/groups") ||
    key.startsWith("/api/search?")
  );
}

function readDomBuildRevision(): string | null {
  try {
    if (typeof document === "undefined") return null;
    const meta = document.querySelector('meta[name="loc-al-build"]');
    const content = meta?.getAttribute("content")?.trim();
    return content || null;
  } catch {
    return null;
  }
}

/**
 * Compares the active server build revision against `sessionStorage` and clears
 * cached route payloads whenever a newer container/build revision is detected.
 * Returns `true` if stale entries were discarded.
 */
export function syncRouteCacheBuildRevision(
  buildRevision: string | null | undefined
): boolean {
  const normalized = typeof buildRevision === "string" ? buildRevision.trim() : "";
  if (!normalized) return false;
  const storage = getSessionStorageSafe();
  if (!storage) return false;

  try {
    const stored = storage.getItem(ROUTE_CACHE_BUILD_VERSION_KEY);
    if (stored === normalized) {
      return false;
    }
    const hadLegacyOrPriorCache =
      stored !== null || storage.getItem(ROUTE_CACHE_SESSION_STORAGE_KEY) !== null;
    storage.setItem(ROUTE_CACHE_BUILD_VERSION_KEY, normalized);
    if (hadLegacyOrPriorCache) {
      routeCache.clear();
      inflightRequests.clear();
      invalidationEpoch += 1;
      storage.removeItem(ROUTE_CACHE_SESSION_STORAGE_KEY);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isExplicitBrowserReload(): boolean {
  try {
    if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") {
      return false;
    }
    const entries = performance.getEntriesByType("navigation");
    const first = entries[0] as { type?: string } | undefined;
    return first?.type === "reload";
  } catch {
    return false;
  }
}

/**
 * Lazily hydrates hot read-route entries from `sessionStorage` once per browser
 * reload so recent feed, channel, and profile views render instantaneously.
 * On an explicit browser reload (`navigation.type === "reload"`), hydrated
 * entries are marked stale so workspaces render immediately without blanking
 * while immediately revalidating fresh data from the server.
 */
export function hydrateRouteCacheFromSession(now: number = Date.now()): void {
  if (sessionHydrated) return;
  const storage = getSessionStorageSafe();
  if (!storage) return;
  sessionHydrated = true;

  try {
    const domRevision = readDomBuildRevision();
    if (domRevision && syncRouteCacheBuildRevision(domRevision)) {
      return;
    }
    const raw = storage.getItem(ROUTE_CACHE_SESSION_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;

    const browserReload = isExplicitBrowserReload();
    const reloadStaleTimestamp = now - ROUTE_CACHE_DEFAULT_STALE_MS - 1;

    for (const item of parsed) {
      if (
        !Array.isArray(item) ||
        item.length !== 2 ||
        typeof item[0] !== "string" ||
        !item[1] ||
        typeof item[1] !== "object"
      ) {
        continue;
      }
      const [key, entry] = item as [string, Partial<InternalEntry>];
      if (
        !isPersistableHotRouteKey(key) ||
        typeof entry.fetchedAt !== "number" ||
        !Number.isFinite(entry.fetchedAt) ||
        now - entry.fetchedAt > ROUTE_CACHE_DEFAULT_MAX_AGE_MS ||
        !defaultShouldCache(entry.data)
      ) {
        continue;
      }
      if (!routeCache.has(key)) {
        routeCache.set(key, {
          data: entry.data,
          fetchedAt: browserReload
            ? Math.min(entry.fetchedAt, reloadStaleTimestamp)
            : entry.fetchedAt,
        });
      }
    }

    while (routeCache.size > maxCacheEntries) {
      const oldestKey = routeCache.keys().next().value;
      if (oldestKey === undefined) break;
      routeCache.delete(oldestKey);
    }
  } catch {
    // Ignore malformed sessionStorage payloads
  }
}

function persistHotRoutesToSession(): void {
  const storage = getSessionStorageSafe();
  if (!storage) return;

  try {
    const persistable: Array<[string, InternalEntry]> = [];
    for (const [key, entry] of routeCache.entries()) {
      if (!isPersistableHotRouteKey(key) || !defaultShouldCache(entry.data)) {
        continue;
      }
      try {
        const serializedEntry = JSON.stringify(entry);
        if (serializedEntry.length <= ROUTE_CACHE_SESSION_MAX_ENTRY_BYTES) {
          persistable.push([key, entry]);
        }
      } catch {
        // Skip non-serializable entries
      }
    }

    const bounded = persistable.slice(-ROUTE_CACHE_SESSION_MAX_ENTRIES);
    if (bounded.length === 0) {
      storage.removeItem(ROUTE_CACHE_SESSION_STORAGE_KEY);
      return;
    }

    try {
      storage.setItem(ROUTE_CACHE_SESSION_STORAGE_KEY, JSON.stringify(bounded));
    } catch {
      // Quota fallback: keep only the 8 newest hot entries
      try {
        storage.setItem(
          ROUTE_CACHE_SESSION_STORAGE_KEY,
          JSON.stringify(bounded.slice(-8))
        );
      } catch {
        // Silently ignore if sessionStorage quota is full
      }
    }
  } catch {
    // Never throw from storage persistence
  }
}

/**
 * Resets in-memory route cache state and session hydration flag (for unit tests
 * simulating a fresh page reload with preserved `sessionStorage`).
 */
export function resetRouteCacheMemoryForTests(): void {
  routeCache.clear();
  inflightRequests.clear();
  sessionHydrated = false;
}

export function defaultShouldCache(data: unknown): boolean {
  if (data === null || data === undefined) return false;
  if (typeof data === "object" && ("error" in data || "dbUnavailable" in data)) {
    return false;
  }
  return true;
}

/**
 * Allows tests to inspect or configure the bounded LRU cap.
 */
export function configureRouteCache(config: RouteCacheConfig): void {
  if (
    typeof config.maxEntries === "number" &&
    Number.isFinite(config.maxEntries) &&
    config.maxEntries >= 1
  ) {
    maxCacheEntries = Math.floor(config.maxEntries);
    while (routeCache.size > maxCacheEntries) {
      const oldestKey = routeCache.keys().next().value;
      if (oldestKey === undefined) break;
      routeCache.delete(oldestKey);
    }
  }
}

export function getRouteCacheSize(): number {
  return routeCache.size;
}

export function getRouteCacheEpoch(): number {
  return invalidationEpoch;
}

function touchEntry(key: string, entry: InternalEntry): void {
  routeCache.delete(key);
  routeCache.set(key, entry);
}

/**
 * Synchronously reads a cached route payload if present and within `maxAgeMs`.
 * By default (`touch: false`), reads are pure and do not mutate LRU Map order
 * during React render; pass `{ touch: true }` from effects / SWR to promote LRU.
 */
export function getCachedRoute<T>(
  key: string,
  options?: RouteCacheReadOptions
): RouteCacheEntry<T> | null {
  if (!key) return null;
  const now = options?.now ?? Date.now();
  hydrateRouteCacheFromSession(now);
  const entry = routeCache.get(key);
  if (!entry) return null;

  const maxAgeMs = options?.maxAgeMs ?? ROUTE_CACHE_DEFAULT_MAX_AGE_MS;
  if (now - entry.fetchedAt > maxAgeMs) {
    if (options?.touch) {
      routeCache.delete(key);
    }
    return null;
  }

  if (options?.touch) {
    touchEntry(key, entry);
  }
  return {
    data: entry.data as T,
    fetchedAt: entry.fetchedAt,
  };
}

/**
 * Stores a route payload in the bounded LRU cache and persists hot read routes
 * safely to `sessionStorage`.
 */
export function setCachedRoute<T>(
  key: string,
  data: T,
  fetchedAt: number = Date.now()
): void {
  if (!key) return;
  hydrateRouteCacheFromSession(fetchedAt);
  if (routeCache.has(key)) {
    routeCache.delete(key);
  }
  routeCache.set(key, { data, fetchedAt });

  while (routeCache.size > maxCacheEntries) {
    const oldestKey = routeCache.keys().next().value;
    if (oldestKey === undefined) break;
    routeCache.delete(oldestKey);
  }

  if (isPersistableHotRouteKey(key)) {
    persistHotRoutesToSession();
  }
}

function runSingleFlight<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: {
    force?: boolean;
    shouldCache?: (data: T) => boolean;
  }
): Promise<T> {
  if (!options?.force) {
    const existing = inflightRequests.get(key);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const startEpoch = invalidationEpoch;
  const shouldCache = options?.shouldCache ?? defaultShouldCache;

  const promise = Promise.resolve()
    .then(() => fetcher())
    .then((data) => {
      if (invalidationEpoch === startEpoch && shouldCache(data)) {
        setCachedRoute(key, data);
      }
      return data;
    })
    .finally(() => {
      if (inflightRequests.get(key) === promise) {
        inflightRequests.delete(key);
      }
    });

  inflightRequests.set(key, promise);
  return promise;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

/**
 * Stale-While-Revalidate route fetch with single-flight coalescing:
 * - Fresh hit (age <= staleMs, !force): returns cached data immediately with 0 network calls.
 * - Stale hit (staleMs < age <= maxAgeMs, !force): returns cached data immediately AND
 *   revalidates in the background, invoking `onUpdate(fresh)` once fresh data arrives.
 * - Miss / expired / force: awaits a single-flight network fetch and caches the result
 *   only if no invalidation occurred mid-flight and `shouldCache(data)` returns `true`.
 */
export async function fetchRouteSWR<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: FetchRouteSWROptions<T>
): Promise<T> {
  const staleMs = options?.staleMs ?? ROUTE_CACHE_DEFAULT_STALE_MS;
  const maxAgeMs = options?.maxAgeMs ?? ROUTE_CACHE_DEFAULT_MAX_AGE_MS;
  const now = options?.now ?? Date.now();
  const force = options?.force === true;
  const signal = options?.signal;
  const shouldCache = options?.shouldCache ?? defaultShouldCache;

  if (!force) {
    const cached = getCachedRoute<T>(key, { maxAgeMs, now, touch: true });
    if (cached) {
      const age = now - cached.fetchedAt;
      if (age > staleMs && !signal?.aborted) {
        const bgStartEpoch = invalidationEpoch;
        void runSingleFlight(key, fetcher, { shouldCache })
          .then((fresh) => {
            if (!signal?.aborted && invalidationEpoch === bgStartEpoch) {
              options?.onUpdate?.(fresh);
            }
          })
          .catch(() => {
            // Keep stale cached view intact on background refresh error
          });
      }
      return cached.data;
    }
  }

  try {
    return await runSingleFlight(key, fetcher, { force, shouldCache });
  } catch (err) {
    if (isAbortError(err) && !signal?.aborted) {
      return runSingleFlight(key, fetcher, { force: true, shouldCache });
    }
    throw err;
  }
}

/**
 * Background prefetch helper for pointer-intent / focus-intent warming.
 * Skips network work if the key is already fresh or already in-flight.
 */
export function prefetchRoute<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: { staleMs?: number; maxAgeMs?: number; shouldCache?: (data: T) => boolean }
): Promise<T | null> {
  if (!key) return Promise.resolve(null);
  const staleMs = options?.staleMs ?? ROUTE_CACHE_DEFAULT_STALE_MS;
  const maxAgeMs = options?.maxAgeMs ?? ROUTE_CACHE_DEFAULT_MAX_AGE_MS;
  const cached = getCachedRoute<T>(key, { maxAgeMs, touch: true });
  if (cached && Date.now() - cached.fetchedAt <= staleMs) {
    return Promise.resolve(cached.data);
  }
  return runSingleFlight(key, fetcher, { shouldCache: options?.shouldCache }).catch(
    () => null
  );
}

/**
 * Invalidates all cached entries matching `prefix` (or clears the entire cache when omitted)
 * and advances the monotonic `invalidationEpoch` so any in-flight fetches started prior to
 * invalidation cannot write stale pre-mutation data back into the cache.
 */
export function invalidateRouteCache(prefix?: string): void {
  invalidationEpoch += 1;
  if (!prefix) {
    routeCache.clear();
    inflightRequests.clear();
    const storage = getSessionStorageSafe();
    if (storage) {
      try {
        storage.removeItem(ROUTE_CACHE_SESSION_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
    return;
  }
  for (const key of Array.from(routeCache.keys())) {
    if (key.startsWith(prefix)) {
      routeCache.delete(key);
    }
  }
  for (const key of Array.from(inflightRequests.keys())) {
    if (key.startsWith(prefix)) {
      inflightRequests.delete(key);
    }
  }
  persistHotRoutesToSession();
}

/**
 * Shared JSON fetcher for route-cache SWR & hover prefetching.
 * Throws `RouteFetchError` on any non-2xx response so errors are never cached.
 */
export async function fetchJsonRoute<T>(
  url: string,
  options?: { signal?: AbortSignal }
): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    signal: options?.signal,
  });
  const body = await safeReadJson<
    T & {
      error?: string;
      dbUnavailable?: boolean;
      retryAfterSeconds?: number;
      canInspectOnBridge?: boolean;
    }
  >(res);

  if (!res.ok) {
    const retryHeader = res.headers.get("retry-after");
    const headerRetrySec =
      retryHeader && /^\d+$/.test(retryHeader.trim())
        ? Number(retryHeader.trim())
        : undefined;
    const retryAfterSeconds =
      typeof body.retryAfterSeconds === "number"
        ? body.retryAfterSeconds
        : headerRetrySec;

    throw new RouteFetchError(
      (typeof body.error === "string" && body.error) ||
        `Request failed (${res.status})`,
      {
        status: res.status,
        dbUnavailable: res.status === 503 || Boolean(body.dbUnavailable),
        retryAfterSeconds,
        canInspectOnBridge: Boolean(body.canInspectOnBridge),
      }
    );
  }

  return body as T;
}

const pendingPrefetchTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Schedules a debounced (80ms) prefetch for pointer-enter / focus intent on cards and links.
 */
export function scheduleRoutePrefetch<T>(
  key: string,
  fetcher: () => Promise<T>,
  delayMs: number = ROUTE_PREFETCH_DEBOUNCE_MS
): void {
  if (!key || typeof window === "undefined") return;
  const existing = pendingPrefetchTimers.get(key);
  if (existing) clearTimeout(existing);

  const timer = setTimeout(() => {
    pendingPrefetchTimers.delete(key);
    void prefetchRoute(key, fetcher);
  }, delayMs);
  pendingPrefetchTimers.set(key, timer);
}

/**
 * Cancels a pending debounced prefetch when pointer leaves or focus blurs before the delay.
 */
export function cancelScheduledRoutePrefetch(key: string): void {
  const existing = pendingPrefetchTimers.get(key);
  if (existing) {
    clearTimeout(existing);
    pendingPrefetchTimers.delete(key);
  }
}

/**
 * Convenience builders for canonical route cache keys across workspaces.
 */
export function channelRouteKey(slug: string): string {
  return `/api/channels/${encodeURIComponent(slug)}`;
}

export function profileRouteKey(
  username: string,
  queryString?: string
): string {
  const base = `/api/users/${encodeURIComponent(username)}`;
  return queryString ? `${base}?${queryString}` : base;
}

export function followingRouteKey(queryString: string): string {
  return queryString ? `/api/arena/following?${queryString}` : "/api/arena/following";
}

export function groupDetailRouteKey(slug: string, queryString?: string): string {
  const base = `/api/arena/groups/${encodeURIComponent(slug)}`;
  return queryString ? `${base}?${queryString}` : base;
}

export function searchRouteKey(queryString: string): string {
  return `/api/search?${queryString}`;
}

export function notificationsRouteKey(queryString?: string): string {
  return queryString
    ? `/api/arena/notifications?${queryString}`
    : "/api/arena/notifications";
}

export function createRoutePrefetchHandlers(key: string, url: string = key): {
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onFocus: () => void;
  onBlur: () => void;
} {
  return {
    onPointerEnter: () =>
      scheduleRoutePrefetch(key, () => fetchJsonRoute(url)),
    onPointerLeave: () => cancelScheduledRoutePrefetch(key),
    onFocus: () => scheduleRoutePrefetch(key, () => fetchJsonRoute(url)),
    onBlur: () => cancelScheduledRoutePrefetch(key),
  };
}
