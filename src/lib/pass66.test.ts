import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ARENA_SWR_TTL_POLICIES,
  buildArenaCacheKey,
  buildRedisArenaCacheKey,
  MemoryArenaHttpCacheStore,
  resolveArenaSwrTtlPolicy,
} from "./arena-http-cache";
import {
  ArenaDualBucketRateLimiter,
  resolveRateLimitIdentity,
} from "./arena-ratelimit";
import { createArenaV3Fetch } from "./arena-v3-client";
import {
  getSharedRedisClient,
  resetSharedRedisClientForTests,
} from "./redis";
import {
  getCachedRoute,
  invalidateRouteCache,
  isPersistableHotRouteKey,
  resetRouteCacheMemoryForTests,
  ROUTE_CACHE_SESSION_MAX_ENTRIES,
  ROUTE_CACHE_SESSION_STORAGE_KEY,
  setCachedRoute,
} from "./route-cache";

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function createMemoryStorage(options?: { throwOnSet?: boolean }): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      if (options?.throwOnSet) {
        throw new Error("QuotaExceededError");
      }
      store.set(key, value);
    },
  };
}

describe("Pass 66 — Shared Redis Singleton, L1/L2 SWR Cache & Single-Flight Speed", () => {
  it("exports worker-safe getSharedRedisClient and returns null cleanly when REDIS_URL is unset", () => {
    const redisSource = readSource("src/lib/redis.ts");
    assert.doesNotMatch(redisSource, /from\s+["']next\//);
    assert.doesNotMatch(redisSource, /["']server-only["']/);
    assert.match(redisSource, /enableOfflineQueue:\s*false/);

    const previousRedisUrl = process.env.REDIS_URL;
    try {
      delete process.env.REDIS_URL;
      resetSharedRedisClientForTests();
      const client = getSharedRedisClient();
      assert.equal(client, null);
    } finally {
      if (previousRedisUrl !== undefined) {
        process.env.REDIS_URL = previousRedisUrl;
      } else {
        delete process.env.REDIS_URL;
      }
      resetSharedRedisClientForTests();
    }
  });

  it("coalesces concurrent identical GETs via single-flight and serves scope-partitioned SWR cache hits for authenticated users", async () => {
    let now = 1_760_000_000_000;
    const cacheStore = new MemoryArenaHttpCacheStore();
    const limiter = new ArenaDualBucketRateLimiter({
      disableRedis: true,
      now: () => now,
    });

    const userA = resolveRateLimitIdentity({
      source: "user",
      arenaUserId: 101,
      hasToken: true,
    });
    const userB = resolveRateLimitIdentity({
      source: "user",
      arenaUserId: 202,
      hasToken: true,
    });

    // Verify Redis L2 key format & endpoint SWR TTL policies
    const keyA = buildArenaCacheKey(userA.identityKey, "https://api.are.na/v3/channels/alpha");
    const keyB = buildArenaCacheKey(userB.identityKey, "https://api.are.na/v3/channels/alpha");
    assert.notEqual(keyA, keyB);
    assert.equal(
      buildRedisArenaCacheKey(keyA),
      `arena:v3:${keyA}`
    );
    assert.deepEqual(
      resolveArenaSwrTtlPolicy("https://api.are.na/v3/users/alice"),
      ARENA_SWR_TTL_POLICIES.users
    );
    assert.deepEqual(
      resolveArenaSwrTtlPolicy("https://api.are.na/v3/channels/alpha/contents"),
      ARENA_SWR_TTL_POLICIES.channels
    );
    assert.deepEqual(
      resolveArenaSwrTtlPolicy("https://api.are.na/v3/me/feed?limit=20"),
      ARENA_SWR_TTL_POLICIES.meFeed
    );
    assert.deepEqual(
      resolveArenaSwrTtlPolicy("https://api.are.na/v3/search?query=grid"),
      ARENA_SWR_TTL_POLICIES.search
    );

    let upstreamCalls = 0;
    const seenIfNoneMatch: Array<string | null> = [];

    const makeAuthFetch = (identity: typeof userA, label: string) =>
      createArenaV3Fetch({
        identity,
        isAuthenticated: true,
        rateLimiter: limiter,
        cacheStore,
        now: () => now,
        baseFetch: async (_url, init) => {
          upstreamCalls += 1;
          const inm = new Headers(init?.headers).get("if-none-match");
          seenIfNoneMatch.push(inm);
          await new Promise((r) => setTimeout(r, 15));

          if (inm === `"etag-${label}-1"`) {
            return new Response(
              JSON.stringify({ owner: label, rev: 2 }),
              {
                status: 200,
                headers: {
                  "Content-Type": "application/json",
                  ETag: `"etag-${label}-2"`,
                },
              }
            );
          }

          return new Response(JSON.stringify({ owner: label, rev: 1 }), {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              ETag: `"etag-${label}-1"`,
            },
          });
        },
      });

    const fetchA = makeAuthFetch(userA, "alice");
    const fetchB = makeAuthFetch(userB, "bob");

    // 1. Single-flight: 4 concurrent identical authenticated reads for user A hit upstream strictly once
    const concurrent = await Promise.all([
      fetchA("https://api.are.na/v3/channels/alpha"),
      fetchA("https://api.are.na/v3/channels/alpha"),
      fetchA("https://api.are.na/v3/channels/alpha"),
      fetchA("https://api.are.na/v3/channels/alpha"),
    ]);
    assert.equal(upstreamCalls, 1);
    for (const res of concurrent) {
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { owner: "alice", rev: 1 });
    }

    // 2. Fresh hit within 2m TTL serves 0ms HIT for user A
    now += 30_000;
    const hitA = await fetchA("https://api.are.na/v3/channels/alpha");
    assert.equal(hitA.headers.get("x-loc-al-cache"), "HIT");
    assert.deepEqual(await hitA.json(), { owner: "alice", rev: 1 });
    assert.equal(upstreamCalls, 1);

    // 3. Strict scope partitioning: user B NEVER sees user A's cached response
    const missB = await fetchB("https://api.are.na/v3/channels/alpha");
    assert.equal(missB.status, 200);
    assert.deepEqual(await missB.json(), { owner: "bob", rev: 1 });
    assert.equal(upstreamCalls, 2);

    // 4. Stale window (after 2m fresh, before 1h expiry): returns STALE immediately & revalidates in background
    now += 150_000;
    const staleA = await fetchA("https://api.are.na/v3/channels/alpha");
    assert.equal(staleA.headers.get("x-loc-al-cache"), "STALE");
    assert.deepEqual(await staleA.json(), { owner: "alice", rev: 1 });

    // Wait for background If-None-Match revalidation to complete
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(upstreamCalls, 3);
    assert.equal(seenIfNoneMatch[2], '"etag-alice-1"');

    // Subsequent read sees refreshed rev 2 immediately from cache
    const refreshedA = await fetchA("https://api.are.na/v3/channels/alpha");
    assert.equal(refreshedA.headers.get("x-loc-al-cache"), "HIT");
    assert.deepEqual(await refreshedA.json(), { owner: "alice", rev: 2 });
    assert.equal(upstreamCalls, 3);
  });

  it("declares all 5 composite PostgreSQL indexes in both src/db/schema.ts and src/db/migrate.ts", () => {
    const schemaSource = readSource("src/db/schema.ts");
    const migrateSource = readSource("src/db/migrate.ts");

    const requiredIndexes = [
      "connections_channel_connected_idx",
      "blocks_author_type_created_idx",
      "blocks_author_type_updated_idx",
      "channels_owner_visibility_updated_idx",
      "discovery_items_source_conn_pub_idx",
    ];

    for (const indexName of requiredIndexes) {
      assert.ok(
        schemaSource.includes(indexName),
        `Expected ${indexName} in src/db/schema.ts`
      );
      assert.ok(
        migrateSource.includes(`CREATE INDEX IF NOT EXISTS ${indexName}`),
        `Expected CREATE INDEX IF NOT EXISTS ${indexName} in src/db/migrate.ts`
      );
    }
  });

  it("eliminates blocking API waterfalls using after(), parallel Promise.all, and tighter remote timeouts", () => {
    const usersRoute = readSource("src/app/api/users/[username]/route.ts");
    const discoveryRoute = readSource("src/app/api/feed/discovery/route.ts");
    const discoveryLoadMore = readSource(
      "src/app/api/feed/discovery/load-more/route.ts"
    );
    const channelRoute = readSource("src/app/api/channels/[slug]/route.ts");
    const bridgeCore = readSource("src/lib/arena-bridge-core.ts");

    assert.match(usersRoute, /import\s+\{[^}]*\bafter\b[^}]*\}\s+from\s+["']next\/server["']/);
    assert.match(usersRoute, /REMOTE_PROFILE_TIMEOUT_MS\s*=\s*6_000/);
    assert.match(usersRoute, /maxChannels:\s*6/);
    assert.doesNotMatch(usersRoute, /maxChannels:\s*12/);

    assert.match(discoveryRoute, /import\s+\{[^}]*\bafter\b[^}]*\}\s+from\s+["']next\/server["']/);
    assert.doesNotMatch(discoveryRoute, /arenaSnapshotJson:\s*blocks\.arenaSnapshotJson/);
    assert.doesNotMatch(discoveryRoute, /\.groupBy\(connections\.blockId\)/);

    assert.match(channelRoute, /REMOTE_CHANNEL_TIMEOUT_MS\s*=\s*6_000/);
    assert.match(discoveryLoadMore, /Promise\.all\(/);

    assert.match(
      bridgeCore,
      /\[channel,\s*contents\]\s*=\s*await Promise\.all\(\[/
    );
    assert.match(
      bridgeCore,
      /const\s+\[user,\s*contents\]\s*=\s*await Promise\.all\(\[/
    );
  });

  it("adds Are.na CDN preconnects, persists hot routes safely to sessionStorage, and avoids blank flashes", () => {
    const layoutSource = readSource("src/app/layout.tsx");
    assert.match(
      layoutSource,
      /rel="preconnect"[\s\S]*?href="https:\/\/d2w9rnfcy7mm78\.cloudfront\.net"/
    );
    assert.match(
      layoutSource,
      /rel="dns-prefetch"[\s\S]*?href="https:\/\/d2w9rnfcy7mm78\.cloudfront\.net"/
    );
    assert.match(
      layoutSource,
      /rel="preconnect"[\s\S]*?href="https:\/\/images\.are\.na"/
    );

    const channelWs = readSource("src/components/ChannelWorkspace.tsx");
    const profileWs = readSource("src/components/ProfileWorkspace.tsx");
    assert.match(channelWs, /opacity-65/);
    assert.match(channelWs, /createRoutePrefetchHandlers/);
    assert.doesNotMatch(channelWs, /queueMicrotask\(\(\)\s*=>\s*\{\s*applyPayload/);
    assert.match(profileWs, /opacity-65/);
    assert.doesNotMatch(profileWs, /queueMicrotask\(\(\)\s*=>\s*\{\s*applyProfile/);

    // Verify hot-route sessionStorage persistence & reload rehydration
    assert.equal(isPersistableHotRouteKey("/api/feed?page=1"), true);
    assert.equal(isPersistableHotRouteKey("/api/channels/grid?page=1"), true);
    assert.equal(isPersistableHotRouteKey("/api/users/alice?tab=channels"), true);
    assert.equal(isPersistableHotRouteKey("/api/auth/me"), false);

    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "sessionStorage"
    );
    try {
      const mockStorage = createMemoryStorage();
      Object.defineProperty(globalThis, "sessionStorage", {
        value: mockStorage,
        configurable: true,
        writable: true,
      });

      invalidateRouteCache();
      resetRouteCacheMemoryForTests();

      const now = Date.now();
      for (let i = 0; i < 30; i += 1) {
        setCachedRoute(`/api/channels/ch-${i}`, { idx: i }, now);
      }
      // Auth route must never be persisted to sessionStorage
      setCachedRoute("/api/auth/me", { user: { username: "secret" } }, now);

      const persistedRaw = mockStorage.getItem(ROUTE_CACHE_SESSION_STORAGE_KEY);
      assert.ok(persistedRaw, "Expected hot routes persisted in sessionStorage");
      const persistedEntries = JSON.parse(persistedRaw) as Array<[string, unknown]>;
      assert.equal(persistedEntries.length, ROUTE_CACHE_SESSION_MAX_ENTRIES);
      assert.equal(
        persistedEntries.some(([k]) => k.startsWith("/api/auth")),
        false
      );

      // Simulate browser reload: clear in-memory Map, keep sessionStorage
      resetRouteCacheMemoryForTests();
      const rehydrated = getCachedRoute<{ idx: number }>("/api/channels/ch-29", {
        now,
      });
      assert.deepEqual(rehydrated?.data, { idx: 29 });

      // Quota errors must never throw
      Object.defineProperty(globalThis, "sessionStorage", {
        value: createMemoryStorage({ throwOnSet: true }),
        configurable: true,
        writable: true,
      });
      assert.doesNotThrow(() => {
        setCachedRoute("/api/feed", { groups: [] }, now);
      });
    } finally {
      invalidateRouteCache();
      resetRouteCacheMemoryForTests();
      if (originalStorageDescriptor) {
        Object.defineProperty(
          globalThis,
          "sessionStorage",
          originalStorageDescriptor
        );
      } else {
        delete (globalThis as Record<string, unknown>).sessionStorage;
      }
    }
  });
});
