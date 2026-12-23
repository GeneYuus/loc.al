import {
  ArenaApiError,
  ArenaAuthError,
  ArenaForbiddenError,
  ArenaNotFoundError,
  ArenaRateLimitError,
  createArena,
  type Arena,
  type Block as ArenaBlock,
  type Channel as ArenaChannel,
  type Comment as ArenaComment,
  type ConnectTo,
  type Connection as ArenaConnection,
  type FeedListResponse,
  type Group as ArenaGroup,
  type GroupInvite,
  type Me as ArenaMe,
  type NotificationListResponse,
  type User as ArenaUser,
} from "@aredotna/sdk";
import {
  resolveArenaTokenForUser,
  type ResolvedArenaToken,
} from "./arena-credentials";
import {
  buildArenaCacheKey,
  buildCachedJsonResponse,
  computeCacheRecordFromResponse,
  getSharedArenaHttpCacheStore,
  isCacheableArenaGetUrl,
  type ArenaHttpCacheStore,
  type CachedArenaHttpRecord,
} from "./arena-http-cache";
import {
  computeRateLimitWaitMs,
  getSharedArenaRateLimiter,
  isWriteHttpMethod,
  resolveRateLimitIdentity,
  type ArenaDualBucketRateLimiter,
  type RateLimitIdentity,
} from "./arena-ratelimit";
import type { ArenaRateLimitTelemetry } from "./types";

if (typeof window !== "undefined") {
  throw new Error("arena-v3-client must never be imported in client code.");
}

export const ARENA_API_BASE_URL = "https://api.are.na";
export const ARENA_S3_TEMP_PREFIX =
  "https://s3.amazonaws.com/arena_images-temp/";
export const DEFAULT_ARENA_USER_AGENT =
  "loc.al/1.0 (+http://100.78.162.22:3080)";
export const DEFAULT_INTERACTIVE_PER = 24;

const MAX_429_RETRIES = 3;
export const DEFAULT_ARENA_FETCH_TIMEOUT_MS = 20_000;
export const DEFAULT_ARENA_S3_UPLOAD_TIMEOUT_MS = 60_000;

export type ArenaClientMode = "interactive" | "background";

function composeTimeoutSignal(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) {
    return timeoutSignal;
  }
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }
  return callerSignal;
}

export function getArenaUserAgent(): string {
  return process.env.ARENA_USER_AGENT?.trim() || DEFAULT_ARENA_USER_AGENT;
}

/**
 * Validates that a presigned upload URL returned by Are.na points strictly to an
 * HTTPS Amazon S3 or Are.na upload host before transmitting file bytes.
 */
export function isAllowedArenaUploadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === "s3.amazonaws.com" ||
      host.endsWith(".s3.amazonaws.com") ||
      /^[^.]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(host) ||
      host === "are.na" ||
      host.endsWith(".are.na")
    );
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function extractRequestMethod(
  input: RequestInfo | URL,
  init?: RequestInit
): string {
  if (init?.method) return init.method.toUpperCase();
  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.method.toUpperCase();
  }
  return "GET";
}

function mergeRequestHeaders(
  input: RequestInfo | URL,
  init?: RequestInit
): Headers {
  const headers = new Headers();
  if (typeof Request !== "undefined" && input instanceof Request) {
    input.headers.forEach((value, key) => headers.set(key, value));
  }
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  }
  return headers;
}

function getInvalidationPrefixes(scope: string, rawUrl: string): string[] {
  const safeScope = scope.replace(/[^a-zA-Z0-9:_-]/g, "_").slice(0, 64) || "guest";
  try {
    const { pathname } = new URL(rawUrl);
    const prefixes = new Set<string>();

    if (pathname.startsWith("/v3/channels")) {
      prefixes.add(`${safeScope}:GET:/v3/channels`);
      prefixes.add(`${safeScope}:GET:/v3/me/feed`);
    } else if (pathname.startsWith("/v3/blocks") || pathname.startsWith("/v3/comments")) {
      prefixes.add(`${safeScope}:GET:/v3/blocks`);
      prefixes.add(`${safeScope}:GET:/v3/channels`);
      prefixes.add(`${safeScope}:GET:/v3/me/feed`);
    } else if (pathname.startsWith("/v3/connections")) {
      prefixes.add(`${safeScope}:GET:/v3/connections`);
      prefixes.add(`${safeScope}:GET:/v3/channels`);
      prefixes.add(`${safeScope}:GET:/v3/blocks`);
    } else if (pathname.startsWith("/v3/me/notifications")) {
      prefixes.add(`${safeScope}:GET:/v3/me/notifications`);
    } else if (pathname.startsWith("/v3/groups")) {
      prefixes.add(`${safeScope}:GET:/v3/groups`);
    }
    return Array.from(prefixes);
  } catch {
    return [];
  }
}

export interface ArenaV3FetchMiddlewareOptions {
  identity: RateLimitIdentity;
  isAuthenticated: boolean;
  userAgent?: string;
  rateLimiter?: ArenaDualBucketRateLimiter;
  cacheStore?: ArenaHttpCacheStore;
  baseFetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  mode?: ArenaClientMode;
  timeoutMs?: number;
  /** Skip L1/L2/L3 cache reads (HIT & STALE) and fetch live from Are.na, then update cache. */
  bypassCache?: boolean;
}

interface MaterializedHttpResponse {
  status: number;
  headers: Array<[string, string]>;
  bodyBuffer: ArrayBuffer;
}

function buildResponseFromMaterialized(
  m: MaterializedHttpResponse
): Response {
  const headers = new Headers(m.headers);
  return new Response(m.bodyBuffer.slice(0), {
    status: m.status,
    headers,
  });
}

async function materializeResponse(
  response: Response
): Promise<MaterializedHttpResponse> {
  const bodyBuffer = await response.arrayBuffer();
  const headers: Array<[string, string]> = [];
  response.headers.forEach((value, key) => {
    headers.push([key, value]);
  });
  return {
    status: response.status,
    headers,
    bodyBuffer,
  };
}

// Per-cache-store single-flight map keyed by `${scope}:GET:${canonicalUrl}` so
// concurrent identical reads share one upstream HTTP request while remaining
// strictly isolated across user scopes and unit test cache stores.
const inflightByStore = new WeakMap<
  ArenaHttpCacheStore,
  Map<string, Promise<MaterializedHttpResponse>>
>();

function getInflightMapForStore(
  cacheStore: ArenaHttpCacheStore
): Map<string, Promise<MaterializedHttpResponse>> {
  let inflightMap = inflightByStore.get(cacheStore);
  if (!inflightMap) {
    inflightMap = new Map<string, Promise<MaterializedHttpResponse>>();
    inflightByStore.set(cacheStore, inflightMap);
  }
  return inflightMap;
}

/**
 * Builds a `fetch`-compatible middleware for Are.na API v3.0.0 that enforces:
 * 1. Mandatory `User-Agent` header injection.
 * 2. Identity-partitioned L1/L2 SWR caching (`HIT` when fresh, `STALE` + background `If-None-Match` revalidation when stale) and per-scope single-flight coalescing for both guest and authenticated users.
 * 3. Header-driven dual-bucket rate limiting (`read-minute`, `write-minute`, `write-hour`), 250–500ms write pacing, and `429` wait-until-reset retries (background) or fast-fail (interactive).
 */
export function createArenaV3Fetch(
  options: ArenaV3FetchMiddlewareOptions
): typeof fetch {
  const userAgent = options.userAgent?.trim() || getArenaUserAgent();
  const rateLimiter = options.rateLimiter ?? getSharedArenaRateLimiter();
  const cacheStore = options.cacheStore ?? getSharedArenaHttpCacheStore();
  const baseFetch = options.baseFetch ?? globalThis.fetch;
  const nowFn = options.now ?? (() => Date.now());
  const sleepFn = options.sleep ?? sleep;
  const mode: ArenaClientMode = options.mode ?? "background";
  const maxRetries =
    options.maxRetries ?? (mode === "interactive" ? 0 : MAX_429_RETRIES);
  const timeoutMs = options.timeoutMs ?? DEFAULT_ARENA_FETCH_TIMEOUT_MS;
  const bypassCache = Boolean(options.bypassCache);
  const inflightMap = getInflightMapForStore(cacheStore);

  return async function arenaV3Fetch(
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const url = extractRequestUrl(input);
    const method = extractRequestMethod(input, init);
    const headers = mergeRequestHeaders(input, init);
    headers.set("User-Agent", userAgent);
    if (!headers.has("Accept")) {
      headers.set("Accept", "application/json");
    }

    const cacheableGet =
      method === "GET" && isCacheableArenaGetUrl(url);
    const cacheKey = cacheableGet
      ? buildArenaCacheKey(options.identity.identityKey, url)
      : null;

    const executeUpstreamGet = async (
      cachedRecord: CachedArenaHttpRecord | null,
      upstreamHeaders: Headers,
      signal?: AbortSignal | null
    ): Promise<MaterializedHttpResponse> => {
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        await rateLimiter.acquireSlot(options.identity, method);

        const response = await baseFetch(url, {
          ...init,
          method,
          headers: upstreamHeaders,
          body: undefined,
          signal: composeTimeoutSignal(signal, timeoutMs),
        });

        const parsedRl = await rateLimiter.recordResponseHeaders(
          options.identity,
          response.headers,
          method,
          response.status
        );

        if (response.status === 429 && attempt < maxRetries) {
          const nowMs = nowFn();
          const waitMs = computeRateLimitWaitMs(parsedRl, attempt, { nowMs });
          const affectedBucket =
            parsedRl.bucket ??
            (isWriteHttpMethod(method) ? "write-minute" : "read-minute");
          await rateLimiter.recordPause(options.identity, affectedBucket, waitMs);
          await sleepFn(waitMs);
          continue;
        }

        if (response.status === 304 && cachedRecord && cacheKey) {
          const refreshed = computeCacheRecordFromResponse({
            cacheKey,
            statusCode: cachedRecord.statusCode || 200,
            headers: response.headers.get("etag")
              ? response.headers
              : new Headers({
                  ...(cachedRecord.etag ? { etag: cachedRecord.etag } : {}),
                  ...(response.headers.get("cache-control")
                    ? { "cache-control": response.headers.get("cache-control")! }
                    : {}),
                }),
            bodyJson: cachedRecord.bodyJson,
            isAuthenticated: options.isAuthenticated,
            nowMs: nowFn(),
          });
          if (refreshed) {
            await cacheStore.set(refreshed);
          }
          return materializeResponse(
            buildCachedJsonResponse(refreshed ?? cachedRecord, "REVALIDATED")
          );
        }

        if (cacheKey && response.ok) {
          const contentType = response.headers.get("content-type") ?? "";
          if (contentType.toLowerCase().includes("json") || contentType === "") {
            try {
              const parsedBody = await response.clone().json();
              const record = computeCacheRecordFromResponse({
                cacheKey,
                statusCode: response.status,
                headers: response.headers,
                bodyJson: parsedBody,
                isAuthenticated: options.isAuthenticated,
                nowMs: nowFn(),
              });
              if (record) {
                await cacheStore.set(record);
              }
            } catch {
              // Skip caching non-JSON payloads
            }
          }
        }

        return materializeResponse(response);
      }

      throw new Error("Exceeded maximum Are.na rate-limit retry attempts.");
    };

    const runSingleFlightGet = (
      key: string,
      cachedRecord: CachedArenaHttpRecord | null,
      upstreamHeaders: Headers,
      signal?: AbortSignal | null
    ): Promise<MaterializedHttpResponse> => {
      const existing = inflightMap.get(key);
      if (existing) {
        return existing;
      }

      const promise = executeUpstreamGet(
        cachedRecord,
        upstreamHeaders,
        signal
      ).finally(() => {
        if (inflightMap.get(key) === promise) {
          inflightMap.delete(key);
        }
      });

      inflightMap.set(key, promise);
      return promise;
    };

    if (cacheKey) {
      if (bypassCache) {
        // Explicit live refresh / manual sync: bypass L1/L2/L3 cache reads and
        // any stale in-flight requests, fetch fresh upstream, and repopulate cache.
        headers.delete("If-None-Match");
        const materialized = await executeUpstreamGet(
          null,
          headers,
          init?.signal
        );
        return buildResponseFromMaterialized(materialized);
      }

      const cachedRecord = await cacheStore.get(cacheKey);
      const nowMs = nowFn();

      if (cachedRecord) {
        const staleAtMs = (cachedRecord.staleAt ?? cachedRecord.expiresAt).getTime();
        const expiresAtMs = cachedRecord.expiresAt.getTime();

        // Fresh L1/L2 hit (both guest and authenticated, partitioned by scope): 0ms upstream
        if (nowMs <= staleAtMs) {
          return buildCachedJsonResponse(cachedRecord, "HIT");
        }

        // Stale-While-Revalidate window: return cached body immediately & revalidate in background
        if (nowMs <= expiresAtMs) {
          const bgHeaders = new Headers(headers);
          if (cachedRecord.etag && !bgHeaders.has("If-None-Match")) {
            bgHeaders.set("If-None-Match", cachedRecord.etag);
          }
          void runSingleFlightGet(cacheKey, cachedRecord, bgHeaders, null).catch(
            () => {
              // Keep stale cached view intact on background revalidation error
            }
          );
          return buildCachedJsonResponse(cachedRecord, "STALE");
        }

        // Expired entry with ETag: attach conditional If-None-Match on foreground miss
        if (cachedRecord.etag && !headers.has("If-None-Match")) {
          headers.set("If-None-Match", cachedRecord.etag);
        }
      }

      // Single-flight foreground fetch for cache misses / expired entries
      const materialized = await runSingleFlightGet(
        cacheKey,
        cachedRecord,
        headers,
        init?.signal
      );
      return buildResponseFromMaterialized(materialized);
    }

    // Non-cacheable requests (POST/PUT/PATCH/DELETE or excluded GET paths)
    const requestBody =
      init?.body !== undefined
        ? init.body
        : typeof Request !== "undefined" &&
            input instanceof Request &&
            method !== "GET" &&
            method !== "HEAD"
          ? await input.clone().arrayBuffer()
          : undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      await rateLimiter.acquireSlot(options.identity, method);

      const response = await baseFetch(url, {
        ...init,
        method,
        headers,
        body: requestBody,
        signal: composeTimeoutSignal(init?.signal, timeoutMs),
      });

      const parsedRl = await rateLimiter.recordResponseHeaders(
        options.identity,
        response.headers,
        method,
        response.status
      );

      if (response.status === 429 && attempt < maxRetries) {
        const nowMs = nowFn();
        const waitMs = computeRateLimitWaitMs(parsedRl, attempt, { nowMs });
        const affectedBucket =
          parsedRl.bucket ??
          (isWriteHttpMethod(method) ? "write-minute" : "read-minute");
        await rateLimiter.recordPause(options.identity, affectedBucket, waitMs);
        await sleepFn(waitMs);
        continue;
      }

      if (isWriteHttpMethod(method) && response.ok) {
        const prefixes = getInvalidationPrefixes(options.identity.identityKey, url);
        await Promise.all(
          prefixes.map((prefix) => cacheStore.deleteByPrefix(prefix))
        );
      }

      return response;
    }

    throw new Error("Exceeded maximum Are.na rate-limit retry attempts.");
  };
}

export type ChannelContentSort =
  | "position_asc"
  | "position_desc"
  | "created_at_asc"
  | "created_at_desc"
  | "updated_at_asc"
  | "updated_at_desc";

export type BlockConnectionFilter = "ALL" | "OWN" | "EXCLUDE_OWN";

export interface CreateBlockV3Input {
  value: string;
  channels: Array<ConnectTo>;
  title?: string;
  description?: string;
  original_source_url?: string;
  original_source_title?: string;
  alt_text?: string;
  cover_url?: string;
  /** Suppresses Are.na activity/notification fan-out during bulk/automated sync. */
  silent?: boolean;
}

export interface CreateConnectionV3Input {
  connectable_id: number;
  connectable_type: "Block" | "Channel";
  channel_ids?: Array<number | string>;
  channels?: Array<ConnectTo>;
  insert_at?: number;
  silent?: boolean;
}

export interface UploadFileToArenaParams {
  filename: string;
  contentType: string;
  data: Uint8Array | ArrayBuffer | Buffer;
  channels: Array<ConnectTo>;
  title?: string;
  description?: string;
  altText?: string;
  coverUrl?: string;
  silent?: boolean;
  /** Optional raw S3 fetch override (for unit tests). */
  s3Fetch?: typeof fetch;
}

export interface SafeSearchResult {
  restricted: boolean;
  status: number;
  notice: string | null;
  data: Array<ArenaBlock | ArenaChannel | ArenaUser | ArenaGroup>;
  meta: {
    current_page: number;
    per_page: number;
    total_count: number;
    has_more_pages: boolean;
    next_page: number | null;
  };
}

export interface ArenaV3ClientOptions {
  token?: string | null;
  identity?: RateLimitIdentity;
  resolved?: ResolvedArenaToken;
  userAgent?: string;
  rateLimiter?: ArenaDualBucketRateLimiter;
  cacheStore?: ArenaHttpCacheStore;
  baseFetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  mode?: ArenaClientMode;
  timeoutMs?: number;
  bypassCache?: boolean;
}

export interface ArenaV3Client {
  readonly sdk: Arena;
  readonly identity: RateLimitIdentity;
  readonly isAuthenticated: boolean;
  readonly userAgent: string;
  readonly writeEnabled: boolean;
  readonly fetch: typeof fetch;
  requestJson<T>(
    path: string,
    init?: {
      method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      query?: Record<string, string | number | boolean | undefined | null>;
      body?: unknown;
      headers?: HeadersInit;
      signal?: AbortSignal;
    }
  ): Promise<T>;
  getRateLimitTelemetry(): Promise<ArenaRateLimitTelemetry>;

  // System & User
  ping(): ReturnType<Arena["ping"]>;
  me: {
    get(): Promise<ArenaMe>;
    feed(query?: {
      limit?: number;
      next?: string;
      prev?: string;
    }): Promise<FeedListResponse>;
    notifications(query?: {
      limit?: number;
      next?: string;
      prev?: string;
      unread?: boolean;
    }): Promise<NotificationListResponse>;
    markAllNotificationsRead(): ReturnType<Arena["me"]["markAllNotificationsRead"]>;
    markNotificationRead(
      id: number
    ): ReturnType<Arena["me"]["markNotificationRead"]>;
  };
  users: {
    get(id: string | number): Promise<ArenaUser>;
    contents(
      id: string | number,
      query?: Parameters<Arena["users"]["contents"]>[1]
    ): ReturnType<Arena["users"]["contents"]>;
    followers(
      id: string | number,
      query?: Parameters<Arena["users"]["followers"]>[1]
    ): ReturnType<Arena["users"]["followers"]>;
    following(
      id: string | number,
      query?: Parameters<Arena["users"]["following"]>[1]
    ): ReturnType<Arena["users"]["following"]>;
    groups(
      id: string | number,
      query?: Parameters<Arena["users"]["groups"]>[1]
    ): ReturnType<Arena["users"]["groups"]>;
  };

  // Channels & Contents
  channels: {
    get(id: string | number): Promise<ArenaChannel>;
    contents(
      id: string | number,
      query?: {
        page?: number;
        per?: number;
        sort?: ChannelContentSort;
        type?: "Block" | "Channel" | "Image" | "Text" | "Link" | "Attachment" | "Embed";
      }
    ): ReturnType<Arena["channels"]["contents"]>;
    connections(
      id: string | number,
      query?: Parameters<Arena["channels"]["connections"]>[1]
    ): ReturnType<Arena["channels"]["connections"]>;
    followers(
      id: string | number,
      query?: Parameters<Arena["channels"]["followers"]>[1]
    ): ReturnType<Arena["channels"]["followers"]>;
    create(
      body: Parameters<Arena["channels"]["create"]>[0]
    ): Promise<ArenaChannel>;
    update(
      id: string | number,
      body: Parameters<Arena["channels"]["update"]>[1]
    ): Promise<ArenaChannel>;
    delete(id: string | number): Promise<void>;
  };

  // Blocks, Comments & 3-Step Presigned Uploads
  blocks: {
    get(id: number): Promise<ArenaBlock>;
    connections(
      id: number,
      query?: {
        page?: number;
        per?: number;
        filter?: BlockConnectionFilter;
        sort?: "created_at_asc" | "created_at_desc";
      }
    ): ReturnType<Arena["blocks"]["connections"]>;
    comments(
      id: number,
      query?: Parameters<Arena["blocks"]["comments"]>[1]
    ): ReturnType<Arena["blocks"]["comments"]>;
    create(body: CreateBlockV3Input): Promise<ArenaBlock>;
    update(
      id: number,
      body: Parameters<Arena["blocks"]["update"]>[1]
    ): Promise<ArenaBlock>;
    createComment(
      id: number,
      body: Parameters<Arena["blocks"]["comment"]>[1]
    ): Promise<ArenaComment>;
  };
  comments: {
    delete(id: number): Promise<void>;
  };
  uploadFileToArena(params: UploadFileToArenaParams): Promise<ArenaBlock>;

  // Connections
  connections: {
    get(id: number): Promise<ArenaConnection>;
    create(
      body: CreateConnectionV3Input
    ): Promise<{ data?: Array<ArenaConnection> }>;
    move(
      id: number,
      body: Parameters<Arena["connections"]["move"]>[1]
    ): Promise<ArenaConnection>;
    update(
      id: number,
      body: Parameters<Arena["connections"]["update"]>[1]
    ): Promise<ArenaConnection>;
    delete(id: number): Promise<void>;
  };

  // Groups & Search
  groups: {
    get(id: string | number): Promise<ArenaGroup>;
    contents(
      id: string | number,
      query?: Parameters<Arena["groups"]["contents"]>[1]
    ): ReturnType<Arena["groups"]["contents"]>;
    members(
      id: string | number,
      query?: Parameters<Arena["groups"]["members"]>[1]
    ): ReturnType<Arena["groups"]["members"]>;
    getInvite(id: string | number): Promise<GroupInvite>;
    createInvite(id: string | number): Promise<GroupInvite>;
    deleteInvite(id: string | number): Promise<void>;
  };
  search: {
    query(
      query: Parameters<Arena["search"]["query"]>[0]
    ): ReturnType<Arena["search"]["query"]>;
    querySafe(
      query: Parameters<Arena["search"]["query"]>[0]
    ): Promise<SafeSearchResult>;
  };
}

/**
 * Instantiates a complete, server-side Are.na API v3.0.0 client wrapping `@aredotna/sdk`
 * with mandatory `User-Agent`, dual-bucket Redis rate limiting, ETag/Cache-Control caching,
 * and explicit 3-step presigned S3 upload support.
 */
export function createArenaV3Client(
  options: ArenaV3ClientOptions = {}
): ArenaV3Client {
  const token = options.token?.trim() || options.resolved?.token?.trim() || null;
  const isAuthenticated = Boolean(token);
  const userAgent = options.userAgent?.trim() || getArenaUserAgent();
  const rateLimiter = options.rateLimiter ?? getSharedArenaRateLimiter();
  const cacheStore = options.cacheStore ?? getSharedArenaHttpCacheStore();
  const identity =
    options.identity ??
    resolveRateLimitIdentity({
      source: options.resolved?.source,
      localUserId: options.resolved?.localUserId,
      arenaUserId: options.resolved?.arenaUserId,
      arenaUsername: options.resolved?.arenaUsername,
      arenaTier: options.resolved?.arenaTier,
      hasToken: isAuthenticated,
    });

  const writeEnabled = Boolean(
    token && (options.resolved ? options.resolved.scope === "write" : true)
  );

  const wrappedFetch = createArenaV3Fetch({
    identity,
    isAuthenticated,
    userAgent,
    rateLimiter,
    cacheStore,
    baseFetch: options.baseFetch,
    now: options.now,
    sleep: options.sleep,
    maxRetries: options.maxRetries,
    mode: options.mode,
    timeoutMs: options.timeoutMs,
    bypassCache: options.bypassCache,
  });

  const sdk = createArena({
    baseUrl: ARENA_API_BASE_URL,
    ...(token ? { token } : {}),
    userAgent,
    fetch: wrappedFetch,
    retry: { respectRateLimits: false, maxRetries: 0 },
  });

  async function requestJson<T>(
    endpointPath: string,
    init?: {
      method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      query?: Record<string, string | number | boolean | undefined | null>;
      body?: unknown;
      headers?: HeadersInit;
      signal?: AbortSignal;
    }
  ): Promise<T> {
    const normalizedPath = endpointPath.startsWith("/")
      ? endpointPath
      : `/${endpointPath}`;
    const url = new URL(`${ARENA_API_BASE_URL}${normalizedPath}`);
    if (init?.query) {
      for (const [k, v] of Object.entries(init.query)) {
        if (v !== undefined && v !== null) {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const headers = new Headers(init?.headers);
    headers.set("User-Agent", userAgent);
    headers.set("Accept", "application/json");
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    if (init?.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const response = await wrappedFetch(url.toString(), {
      method: init?.method ?? "GET",
      headers,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init?.signal,
    });

    if (response.status === 204) {
      return undefined as T;
    }

    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const msg =
        (payload &&
          typeof payload === "object" &&
          ("message" in payload
            ? String((payload as { message?: unknown }).message)
            : "error" in payload
              ? String((payload as { error?: unknown }).error)
              : null)) ||
        `Are.na API error (HTTP ${response.status})`;

      if (response.status === 401) {
        throw new ArenaAuthError(msg, { status: 401, response, details: payload });
      }
      if (response.status === 403) {
        throw new ArenaForbiddenError(msg, { status: 403, response, details: payload });
      }
      if (response.status === 404) {
        throw new ArenaNotFoundError(msg, { status: 404, response, details: payload });
      }
      if (response.status === 429) {
        throw new ArenaRateLimitError(msg, { status: 429, response, details: payload });
      }
      throw new ArenaApiError(msg, {
        status: response.status,
        response,
        details: payload,
      });
    }

    return payload as T;
  }

  /**
   * Executes Are.na's canonical 3-step presigned S3 upload flow:
   * 1. `POST /v3/uploads/presign`
   * 2. Direct `PUT <upload_url>` to S3 with exact `Content-Type` (no Are.na Authorization header)
   * 3. `POST /v3/blocks` with `value: "https://s3.amazonaws.com/arena_images-temp/<key>"`
   */
  async function uploadFileToArena(
    params: UploadFileToArenaParams
  ): Promise<ArenaBlock> {
    if (!token) {
      throw new ArenaAuthError("Uploading files to Are.na requires authentication.", {
        status: 401,
      });
    }

    const presignRes = await sdk.uploads.presign([
      {
        filename: params.filename,
        contentType: params.contentType,
      },
    ]);

    const fileTarget = presignRes.files?.[0];
    if (!fileTarget?.upload_url || !fileTarget?.key) {
      throw new Error("Are.na presign response did not include upload_url and key.");
    }

    if (!isAllowedArenaUploadUrl(fileTarget.upload_url)) {
      throw new Error("Rejected untrusted presigned upload URL host.");
    }

    const s3Fetch = params.s3Fetch ?? options.baseFetch ?? globalThis.fetch;
    const rawBytes =
      params.data instanceof Uint8Array
        ? new Uint8Array(params.data.buffer, params.data.byteOffset, params.data.byteLength)
        : new Uint8Array(params.data);
    // Copy into an ArrayBuffer-backed view for strict BodyInit compatibility
    const uploadBytes = new Uint8Array(rawBytes.byteLength);
    uploadBytes.set(rawBytes);

    const putRes = await s3Fetch(fileTarget.upload_url, {
      method: "PUT",
      headers: {
        "Content-Type": params.contentType,
      },
      body: uploadBytes,
      signal: composeTimeoutSignal(undefined, DEFAULT_ARENA_S3_UPLOAD_TIMEOUT_MS),
    });

    if (!putRes.ok) {
      throw new Error(
        `Presigned S3 upload failed (HTTP ${putRes.status}).`
      );
    }

    const tempS3Url = `${ARENA_S3_TEMP_PREFIX}${fileTarget.key.replace(/^\/+/, "")}`;

    return createBlock({
      value: tempS3Url,
      channels: params.channels,
      ...(params.title ? { title: params.title } : {}),
      ...(params.description ? { description: params.description } : {}),
      ...(params.altText ? { alt_text: params.altText } : {}),
      ...(params.coverUrl ? { cover_url: params.coverUrl } : {}),
      ...(params.silent !== undefined ? { silent: params.silent } : {}),
    });
  }

  async function createBlock(body: CreateBlockV3Input): Promise<ArenaBlock> {
    if (body.silent !== undefined) {
      return requestJson<ArenaBlock>("/v3/blocks", {
        method: "POST",
        body,
      });
    }
    const { silent: _ignored, ...sdkBody } = body;
    void _ignored;
    return sdk.blocks.create(sdkBody);
  }

  async function createConnection(
    body: CreateConnectionV3Input
  ): Promise<{ data?: Array<ArenaConnection> }> {
    if (body.silent !== undefined) {
      return requestJson<{ data?: Array<ArenaConnection> }>("/v3/connections", {
        method: "POST",
        body,
      });
    }
    const { silent: _ignored, ...rest } = body;
    void _ignored;
    if (rest.channels && rest.channels.length > 0) {
      return sdk.connections.create({
        connectable_id: rest.connectable_id,
        connectable_type: rest.connectable_type,
        channels: rest.channels,
      });
    }
    return sdk.connections.create({
      connectable_id: rest.connectable_id,
      connectable_type: rest.connectable_type,
      channel_ids: rest.channel_ids ?? [],
      ...(rest.insert_at !== undefined ? { insert_at: rest.insert_at } : {}),
    });
  }

  return {
    sdk,
    identity,
    isAuthenticated,
    userAgent,
    writeEnabled,
    fetch: wrappedFetch,
    requestJson,
    getRateLimitTelemetry: () => rateLimiter.getTelemetry(identity),

    ping: () => sdk.ping(),

    me: {
      get: () => sdk.me(),
      feed: (query) =>
        sdk.me.feed({
          limit: query?.limit ?? DEFAULT_INTERACTIVE_PER,
          ...(query?.next ? { next: query.next } : {}),
          ...(query?.prev ? { prev: query.prev } : {}),
        }),
      notifications: (query) => {
        if (query?.unread !== undefined) {
          return requestJson<NotificationListResponse>("/v3/me/notifications", {
            method: "GET",
            query: {
              limit: query.limit ?? DEFAULT_INTERACTIVE_PER,
              next: query.next,
              prev: query.prev,
              unread: query.unread,
            },
          });
        }
        return sdk.me.notifications({
          limit: query?.limit ?? DEFAULT_INTERACTIVE_PER,
          ...(query?.next ? { next: query.next } : {}),
          ...(query?.prev ? { prev: query.prev } : {}),
        });
      },
      markAllNotificationsRead: () => sdk.me.markAllNotificationsRead(),
      markNotificationRead: (id) => sdk.me.markNotificationRead(id),
    },

    users: {
      get: (id) => sdk.users.get(id),
      contents: (id, query) =>
        sdk.users.contents(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      followers: (id, query) =>
        sdk.users.followers(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      following: (id, query) =>
        sdk.users.following(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      groups: (id, query) =>
        sdk.users.groups(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
    },

    channels: {
      get: (id) => sdk.channels.get(id),
      contents: (id, query) =>
        sdk.channels.contents(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      connections: (id, query) =>
        sdk.channels.connections(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      followers: (id, query) =>
        sdk.channels.followers(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      create: (body) => sdk.channels.create(body),
      update: (id, body) => sdk.channels.update(id, body),
      delete: (id) => sdk.channels.delete(id),
    },

    blocks: {
      get: (id) => sdk.blocks.get(id),
      connections: (id, query) =>
        sdk.blocks.connections(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      comments: (id, query) =>
        sdk.blocks.comments(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      create: createBlock,
      update: (id, body) => sdk.blocks.update(id, body),
      createComment: (id, body) => sdk.blocks.comment(id, body),
    },

    comments: {
      delete: (id) => sdk.comments.delete(id),
    },

    uploadFileToArena,

    connections: {
      get: (id) => sdk.connections.get(id),
      create: createConnection,
      move: (id, body) => sdk.connections.move(id, body),
      update: (id, body) => sdk.connections.update(id, body),
      delete: (id) => sdk.connections.delete(id),
    },

    groups: {
      get: (id) => sdk.groups.get(id),
      contents: (id, query) =>
        sdk.groups.contents(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      members: (id, query) =>
        sdk.groups.members(id, {
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      getInvite: (id) => sdk.groups.inviteCode(id),
      createInvite: (id) => sdk.groups.createInviteCode(id),
      deleteInvite: (id) => sdk.groups.deleteInviteCode(id),
    },

    search: {
      query: (query) =>
        sdk.search.query({
          per: DEFAULT_INTERACTIVE_PER,
          ...query,
        }),
      querySafe: async (query) => {
        const per = query?.per ?? DEFAULT_INTERACTIVE_PER;
        const page = query?.page ?? 1;
        try {
          const res = await sdk.search.query({
            per,
            ...query,
          });
          return {
            restricted: false,
            status: 200,
            notice: null,
            data: (res.data ?? []) as SafeSearchResult["data"],
            meta: {
              current_page: res.meta?.current_page ?? page,
              per_page: res.meta?.per_page ?? per,
              total_count: res.meta?.total_count ?? (res.data?.length ?? 0),
              has_more_pages: Boolean(res.meta?.has_more_pages),
              next_page: res.meta?.next_page ?? null,
            },
          };
        } catch (error) {
          const isRestricted =
            error instanceof ArenaForbiddenError ||
            error instanceof ArenaAuthError ||
            (error instanceof ArenaApiError &&
              (error.status === 403 || error.status === 401));
          if (!isRestricted) {
            throw error;
          }
          return {
            restricted: true,
            status: error instanceof ArenaApiError ? error.status : 403,
            notice:
              "Are.na v3 search requires an Are.na Premium account (HTTP 403). Paste a direct channel URL, block URL, slug, or numeric ID instead.",
            data: [],
            meta: {
              current_page: page,
              per_page: per,
              total_count: 0,
              has_more_pages: false,
              next_page: null,
            },
          };
        }
      },
    },
  };
}

/**
 * Resolves the calling user's decrypted Are.na credential (or server fallback / guest mode)
 * and builds a scoped Are.na API v3.0.0 client.
 */
export async function createArenaV3ClientForUser(
  actorUserId?: string | null,
  options?: {
    mode?: ArenaClientMode;
    maxRetries?: number;
    timeoutMs?: number;
    bypassCache?: boolean;
  }
): Promise<ArenaV3Client> {
  const resolved = await resolveArenaTokenForUser(actorUserId ?? null);
  return createArenaV3Client({
    resolved,
    mode: options?.mode,
    maxRetries: options?.maxRetries,
    timeoutMs: options?.timeoutMs,
    bypassCache: options?.bypassCache,
  });
}
