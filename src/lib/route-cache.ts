/**
 * Client-side Stale-While-Revalidate (SWR) route cache with bounded LRU eviction,
 * single-flight request deduplication, prefix invalidation, and pointer-intent prefetch.
 *
 * Mirrors the 0ms instant-render architecture of `src/lib/block-cache.ts` for page routes.
 */

export const ROUTE_CACHE_MAX_ENTRIES = 64;
export const ROUTE_CACHE_DEFAULT_STALE_MS = 30_000;
export const ROUTE_CACHE_DEFAULT_MAX_AGE_MS = 300_000;
export const ROUTE_PREFETCH_DEBOUNCE_MS = 80;

export interface RouteCacheEntry<T> {
  data: T;
  fetchedAt: number;
}

export interface RouteCacheReadOptions {
  maxAgeMs?: number;
  now?: number;
}

export interface FetchRouteSWROptions<T> {
  staleMs?: number;
  maxAgeMs?: number;
  force?: boolean;
  now?: number;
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

function touchEntry(key: string, entry: InternalEntry): void {
  routeCache.delete(key);
  routeCache.set(key, entry);
}

/**
 * Synchronously reads a cached route payload if present and within `maxAgeMs`.
 * Promotes the entry to most-recently-used on hit.
 */
export function getCachedRoute<T>(
  key: string,
  options?: RouteCacheReadOptions
): RouteCacheEntry<T> | null {
  if (!key) return null;
  const entry = routeCache.get(key);
  if (!entry) return null;

  const now = options?.now ?? Date.now();
  const maxAgeMs = options?.maxAgeMs ?? ROUTE_CACHE_DEFAULT_MAX_AGE_MS;
  if (now - entry.fetchedAt > maxAgeMs) {
    routeCache.delete(key);
    return null;
  }

  touchEntry(key, entry);
  return {
    data: entry.data as T,
    fetchedAt: entry.fetchedAt,
  };
}

/**
 * Stores a route payload in the bounded LRU cache.
 */
export function setCachedRoute<T>(
  key: string,
  data: T,
  fetchedAt: number = Date.now()
): void {
  if (!key) return;
  if (routeCache.has(key)) {
    routeCache.delete(key);
  }
  routeCache.set(key, { data, fetchedAt });

  while (routeCache.size > maxCacheEntries) {
    const oldestKey = routeCache.keys().next().value;
    if (oldestKey === undefined) break;
    routeCache.delete(oldestKey);
  }
}

function runSingleFlight<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: { force?: boolean }
): Promise<T> {
  if (!options?.force) {
    const existing = inflightRequests.get(key);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const promise = Promise.resolve()
    .then(() => fetcher())
    .then((data) => {
      setCachedRoute(key, data);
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

/**
 * Stale-While-Revalidate route fetch with single-flight coalescing:
 * - Fresh hit (age <= staleMs, !force): returns cached data immediately with 0 network calls.
 * - Stale hit (staleMs < age <= maxAgeMs, !force): returns cached data immediately AND
 *   revalidates in the background, invoking `onUpdate(fresh)` once fresh data arrives.
 * - Miss / expired / force: awaits a single-flight network fetch and caches the result.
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

  if (!force) {
    const cached = getCachedRoute<T>(key, { maxAgeMs, now });
    if (cached) {
      const age = now - cached.fetchedAt;
      if (age > staleMs) {
        void runSingleFlight(key, fetcher)
          .then((fresh) => {
            options?.onUpdate?.(fresh);
          })
          .catch(() => {
            // Keep stale cached view intact on background refresh error
          });
      }
      return cached.data;
    }
  }

  return runSingleFlight(key, fetcher, { force });
}

/**
 * Background prefetch helper for pointer-intent / focus-intent warming.
 * Skips network work if the key is already fresh or already in-flight.
 */
export function prefetchRoute<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: { staleMs?: number; maxAgeMs?: number }
): Promise<T | null> {
  if (!key) return Promise.resolve(null);
  const staleMs = options?.staleMs ?? ROUTE_CACHE_DEFAULT_STALE_MS;
  const maxAgeMs = options?.maxAgeMs ?? ROUTE_CACHE_DEFAULT_MAX_AGE_MS;
  const cached = getCachedRoute<T>(key, { maxAgeMs });
  if (cached && Date.now() - cached.fetchedAt <= staleMs) {
    return Promise.resolve(cached.data);
  }
  return runSingleFlight(key, fetcher).catch(() => null);
}

/**
 * Invalidates all cached entries matching `prefix` (or clears the entire cache when omitted).
 */
export function invalidateRouteCache(prefix?: string): void {
  if (!prefix) {
    routeCache.clear();
    return;
  }
  for (const key of Array.from(routeCache.keys())) {
    if (key.startsWith(prefix)) {
      routeCache.delete(key);
    }
  }
}

/**
 * Shared JSON fetcher for route-cache SWR & hover prefetching.
 */
export async function fetchJsonRoute<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const payload = (await res.json().catch(() => null)) as
    | (T & { error?: string })
    | null;
  if (!res.ok || !payload) {
    throw new Error(
      (payload && typeof payload.error === "string" && payload.error) ||
        `Request failed (${res.status})`
    );
  }
  return payload as T;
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
