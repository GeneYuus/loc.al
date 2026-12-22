import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildArenaCacheKey,
  MemoryArenaHttpCacheStore,
  parseCacheControlHeader,
} from "./arena-http-cache";
import {
  ARENA_TIER_BUDGETS,
  ArenaDualBucketRateLimiter,
  computeRateLimitWaitMs,
  parseArenaRateLimitHeaders,
  resolveRateLimitIdentity,
} from "./arena-ratelimit";
import {
  ARENA_S3_TEMP_PREFIX,
  createArenaV3Client,
  createArenaV3Fetch,
  DEFAULT_ARENA_USER_AGENT,
  isAllowedArenaUploadUrl,
} from "./arena-v3-client";

describe("Pass 9 — Are.na v3 rate-limit header parsing & dual-bucket budgets", () => {
  it("parses X-RateLimit-* headers including epoch reset, tier, bucket, and Retry-After", () => {
    const nowMs = 1_750_000_000_000;
    const resetEpochSec = Math.floor((nowMs + 42_000) / 1000);
    const headers = new Headers({
      "X-RateLimit-Limit": "300",
      "X-RateLimit-Remaining": "287",
      "X-RateLimit-Tier": "premium",
      "X-RateLimit-Reset": String(resetEpochSec),
      "X-RateLimit-Bucket": "read-minute",
    });

    const parsed = parseArenaRateLimitHeaders(headers, "GET", nowMs);
    assert.equal(parsed.limit, 300);
    assert.equal(parsed.remaining, 287);
    assert.equal(parsed.tier, "premium");
    assert.equal(parsed.bucket, "read-minute");
    assert.equal(parsed.resetAtMs, resetEpochSec * 1000);

    // Infers write-minute when X-RateLimit-Bucket is omitted on POST
    const writeParsed = parseArenaRateLimitHeaders(
      new Headers({
        "X-RateLimit-Limit": "60",
        "X-RateLimit-Remaining": "0",
        "Retry-After": "12",
      }),
      "POST",
      nowMs
    );
    assert.equal(writeParsed.bucket, "write-minute");
    assert.equal(writeParsed.retryAfterMs, 12_000);

    const waitMs = computeRateLimitWaitMs(writeParsed, 0, { nowMs });
    assert.equal(waitMs, 12_250);
  });

  it("exposes official tier budgets and records dual-bucket telemetry in memory fallback", async () => {
    assert.deepEqual(ARENA_TIER_BUDGETS.guest, {
      readMinute: 30,
      writeMinute: 0,
      writeHour: 0,
    });
    assert.deepEqual(ARENA_TIER_BUDGETS.free, {
      readMinute: 120,
      writeMinute: 30,
      writeHour: 300,
    });
    assert.deepEqual(ARENA_TIER_BUDGETS.premium, {
      readMinute: 300,
      writeMinute: 60,
      writeHour: 1500,
    });
    assert.deepEqual(ARENA_TIER_BUDGETS.supporter, {
      readMinute: 600,
      writeMinute: 120,
      writeHour: 3000,
    });

    let now = 1_750_000_000_000;
    const limiter = new ArenaDualBucketRateLimiter({
      disableRedis: true,
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    });

    const identity = resolveRateLimitIdentity({
      source: "user",
      arenaUserId: 91234,
      arenaUsername: "luke",
      arenaTier: "free",
      hasToken: true,
    });
    assert.equal(identity.identityKey, "arena:91234");

    await limiter.recordResponseHeaders(
      identity,
      new Headers({
        "X-RateLimit-Limit": "300",
        "X-RateLimit-Remaining": "244",
        "X-RateLimit-Tier": "premium",
        "X-RateLimit-Bucket": "read-minute",
        "X-RateLimit-Reset": String(Math.floor((now + 45_000) / 1000)),
      }),
      "GET",
      200
    );

    await limiter.recordResponseHeaders(
      identity,
      new Headers({
        "X-RateLimit-Limit": "60",
        "X-RateLimit-Remaining": "54",
        "X-RateLimit-Tier": "premium",
        "X-RateLimit-Bucket": "write-minute",
        "X-RateLimit-Reset": String(Math.floor((now + 30_000) / 1000)),
      }),
      "POST",
      201
    );

    const telemetry = await limiter.getTelemetry(identity);
    assert.equal(telemetry.tier, "premium");
    assert.equal(telemetry.redisConnected, false);
    assert.equal(telemetry.buckets["read-minute"].limit, 300);
    assert.equal(telemetry.buckets["read-minute"].remaining, 244);
    assert.equal(telemetry.buckets["read-minute"].source, "header");
    assert.equal(telemetry.buckets["write-minute"].limit, 60);
    assert.equal(telemetry.buckets["write-minute"].remaining, 54);
    assert.equal(telemetry.buckets["write-hour"].limit, 1500);
  });

  it("enforces 250-500ms sequential write pacing between consecutive writes", async () => {
    let now = 1_750_000_000_000;
    const sleeps: number[] = [];

    const limiter = new ArenaDualBucketRateLimiter({
      disableRedis: true,
      writePacingMs: 350,
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });

    const identity = resolveRateLimitIdentity({
      source: "server",
      hasToken: true,
    });

    // First write passes immediately
    await limiter.acquireSlot(identity, "POST");
    assert.deepEqual(sleeps, []);

    // Second write 100ms later must wait 250ms to satisfy 350ms sequential pacing
    now += 100;
    await limiter.acquireSlot(identity, "POST");
    assert.deepEqual(sleeps, [250]);

    // GET requests are NOT subject to write pacing
    await limiter.acquireSlot(identity, "GET");
    assert.deepEqual(sleeps, [250]);
  });
});

describe("Pass 9 — createArenaV3Fetch middleware (User-Agent, 429 retry, ETag/Cache-Control)", () => {
  it("injects default User-Agent header and retries HTTP 429 waiting until X-RateLimit-Reset", async () => {
    let now = 1_750_000_000_000;
    const sleeps: number[] = [];
    const seenUserAgents: Array<string | null> = [];
    let calls = 0;

    const limiter = new ArenaDualBucketRateLimiter({
      disableRedis: true,
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
    });

    const identity = resolveRateLimitIdentity({
      source: "user",
      arenaUserId: 77,
      hasToken: true,
    });

    const wrappedFetch = createArenaV3Fetch({
      identity,
      isAuthenticated: true,
      rateLimiter: limiter,
      cacheStore: new MemoryArenaHttpCacheStore(),
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms);
        now += ms;
      },
      baseFetch: async (_url, init) => {
        calls += 1;
        seenUserAgents.push(new Headers(init?.headers).get("user-agent"));
        if (calls === 1) {
          return new Response(JSON.stringify({ message: "Too Many Requests" }), {
            status: 429,
            headers: {
              "Content-Type": "application/json",
              "X-RateLimit-Limit": "120",
              "X-RateLimit-Remaining": "0",
              "X-RateLimit-Bucket": "read-minute",
              "X-RateLimit-Reset": String(Math.floor((now + 4_000) / 1000)),
            },
          });
        }
        return new Response(JSON.stringify({ status: "ok" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-RateLimit-Limit": "120",
            "X-RateLimit-Remaining": "119",
          },
        });
      },
    });

    const res = await wrappedFetch("https://api.are.na/v3/ping");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok" });
    assert.equal(calls, 2);
    assert.deepEqual(seenUserAgents, [
      DEFAULT_ARENA_USER_AGENT,
      DEFAULT_ARENA_USER_AGENT,
    ]);
    // 4_000ms reset + 250ms safety buffer = 4_250ms
    assert.ok(sleeps.includes(4_250), `Expected 4250ms wait, got ${JSON.stringify(sleeps)}`);
  });

  it("honors Cache-Control: max-age=300, public for guest reads without redundant network hits", async () => {
    let now = 1_750_000_000_000;
    let networkHits = 0;
    const cacheStore = new MemoryArenaHttpCacheStore();
    const limiter = new ArenaDualBucketRateLimiter({
      disableRedis: true,
      now: () => now,
    });

    const cc = parseCacheControlHeader("max-age=300, public");
    assert.equal(cc.maxAgeSeconds, 300);
    assert.equal(cc.isPublic, true);

    const guestIdentity = resolveRateLimitIdentity({
      source: "none",
      hasToken: false,
    });

    const wrappedFetch = createArenaV3Fetch({
      identity: guestIdentity,
      isAuthenticated: false,
      rateLimiter: limiter,
      cacheStore,
      now: () => now,
      baseFetch: async () => {
        networkHits += 1;
        return new Response(JSON.stringify({ id: 42, title: "Public Board" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "max-age=300, public",
            ETag: 'W/"pub-42"',
          },
        });
      },
    });

    const first = await wrappedFetch(
      "https://api.are.na/v3/channels/public-board?per=24&page=1"
    );
    assert.equal(first.status, 200);
    assert.equal(networkHits, 1);

    // 60 seconds later with reordered query params -> still hits local cache!
    now += 60_000;
    const second = await wrappedFetch(
      "https://api.are.na/v3/channels/public-board?page=1&per=24"
    );
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("x-loc-al-cache"), "HIT");
    assert.deepEqual(await second.json(), { id: 42, title: "Public Board" });
    assert.equal(networkHits, 1);
  });

  it("revalidates authenticated GETs via If-None-Match / 304 Not Modified, partitions by identity, and invalidates on write", async () => {
    let now = 1_750_000_000_000;
    const cacheStore = new MemoryArenaHttpCacheStore();
    const limiter = new ArenaDualBucketRateLimiter({
      disableRedis: true,
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    });

    const authIdentity = resolveRateLimitIdentity({
      source: "user",
      arenaUserId: 505,
      hasToken: true,
    });
    const guestIdentity = resolveRateLimitIdentity({
      source: "none",
      hasToken: false,
    });

    // Verify cache keys are strictly partitioned between users and guests
    assert.notEqual(
      buildArenaCacheKey(authIdentity.identityKey, "https://api.are.na/v3/channels/secret"),
      buildArenaCacheKey(guestIdentity.identityKey, "https://api.are.na/v3/channels/secret")
    );

    const seenIfNoneMatch: Array<string | null> = [];
    let getCalls = 0;

    const authFetch = createArenaV3Fetch({
      identity: authIdentity,
      isAuthenticated: true,
      rateLimiter: limiter,
      cacheStore,
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      baseFetch: async (_url, init) => {
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "POST") {
          return new Response(JSON.stringify({ id: 999 }), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          });
        }

        getCalls += 1;
        const inm = new Headers(init?.headers).get("if-none-match");
        seenIfNoneMatch.push(inm);

        if (inm === '"etag-v1"') {
          return new Response(null, {
            status: 304,
            headers: {
              ETag: '"etag-v1"',
            },
          });
        }

        return new Response(JSON.stringify({ id: 88, title: "Private Board" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"etag-v1"',
          },
        });
      },
    });

    // 1. Cold GET stores ETag and SWR record
    const first = await authFetch("https://api.are.na/v3/channels/private-board");
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { id: 88, title: "Private Board" });
    assert.equal(seenIfNoneMatch[0], null);

    // 2a. Immediate repeat within fresh SWR TTL returns 0ms scope-partitioned HIT
    const freshHit = await authFetch("https://api.are.na/v3/channels/private-board");
    assert.equal(freshHit.status, 200);
    assert.equal(freshHit.headers.get("x-loc-al-cache"), "HIT");
    assert.deepEqual(await freshHit.json(), { id: 88, title: "Private Board" });
    assert.equal(getCalls, 1);

    // 2b. Once expired, GET sends If-None-Match and converts 304 -> 200 cached JSON body
    now += 60 * 60 * 1000 + 1_000;
    const second = await authFetch("https://api.are.na/v3/channels/private-board");
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("x-loc-al-cache"), "REVALIDATED");
    assert.deepEqual(await second.json(), { id: 88, title: "Private Board" });
    assert.equal(seenIfNoneMatch[1], '"etag-v1"');

    // 3. Write to /v3/channels invalidates cached channel GET entries
    const created = await authFetch("https://api.are.na/v3/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "New Channel" }),
    });
    assert.equal(created.status, 201);

    // 4. Subsequent GET has no stale If-None-Match after invalidation
    const third = await authFetch("https://api.are.na/v3/channels/private-board");
    assert.equal(third.status, 200);
    assert.equal(getCalls, 3);
    assert.equal(seenIfNoneMatch[2], null);
  });
});

describe("Pass 9 — ArenaV3Client 3-step presigned S3 upload & SSRF / 403 guards", () => {
  it("validates presigned upload URLs strictly against HTTPS S3 / Are.na hosts", () => {
    assert.equal(
      isAllowedArenaUploadUrl(
        "https://s3.amazonaws.com/arena_images-temp/uploads/abc/photo.png?X-Amz-Signature=123"
      ),
      true
    );
    assert.equal(
      isAllowedArenaUploadUrl(
        "https://arena-images-temp.s3.us-east-1.amazonaws.com/uploads/abc/photo.png"
      ),
      true
    );
    assert.equal(
      isAllowedArenaUploadUrl("http://s3.amazonaws.com/arena_images-temp/photo.png"),
      false
    );
    assert.equal(
      isAllowedArenaUploadUrl("https://127.0.0.1/internal"),
      false
    );
    assert.equal(
      isAllowedArenaUploadUrl("https://169.254.169.254/latest/meta-data/"),
      false
    );
    assert.equal(
      isAllowedArenaUploadUrl("https://evil.example.com/upload"),
      false
    );
  });

  it("executes 3-step presign -> S3 PUT (no Authorization header) -> POST /v3/blocks with silent flag", async () => {
    let now = 1_750_000_000_000;
    const apiCalls: Array<{
      url: string;
      method: string;
      auth: string | null;
      ua: string | null;
      body: unknown;
    }> = [];
    const s3Calls: Array<{
      url: string;
      method: string;
      auth: string | null;
      contentType: string | null;
      byteLength: number;
    }> = [];

    const client = createArenaV3Client({
      token: "secret-arena-token",
      userAgent: "loc.al/1.0 (+http://100.78.162.22:3080)",
      rateLimiter: new ArenaDualBucketRateLimiter({
        disableRedis: true,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      }),
      cacheStore: new MemoryArenaHttpCacheStore(),
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      baseFetch: async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = new Headers(init?.headers);
        const bodyText =
          typeof init?.body === "string" ? init.body : undefined;
        const parsedBody = bodyText ? JSON.parse(bodyText) : null;

        apiCalls.push({
          url,
          method,
          auth: headers.get("authorization"),
          ua: headers.get("user-agent"),
          body: parsedBody,
        });

        if (url.endsWith("/v3/uploads/presign")) {
          return new Response(
            JSON.stringify({
              files: [
                {
                  upload_url:
                    "https://s3.amazonaws.com/arena_images-temp/uploads/uuid-1/poster.png?X-Amz-Signature=ok",
                  key: "uploads/uuid-1/poster.png",
                  content_type: "image/png",
                },
              ],
              expires_in: 3600,
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }
          );
        }

        if (url.endsWith("/v3/blocks")) {
          return new Response(
            JSON.stringify({
              id: 777888,
              type: "Image",
              state: "available",
              title: "Swiss Poster",
              created_at: new Date(now).toISOString(),
              updated_at: new Date(now).toISOString(),
            }),
            {
              status: 201,
              headers: { "Content-Type": "application/json" },
            }
          );
        }

        return new Response("Not Found", { status: 404 });
      },
    });

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const block = await client.uploadFileToArena({
      filename: "poster.png",
      contentType: "image/png",
      data: bytes,
      channels: [{ id: "swiss-grid" }],
      title: "Swiss Poster",
      altText: "Minimalist grid poster",
      silent: true,
      s3Fetch: async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const headers = new Headers(init?.headers);
        const payload = init?.body as Uint8Array;
        s3Calls.push({
          url,
          method: (init?.method ?? "PUT").toUpperCase(),
          auth: headers.get("authorization"),
          contentType: headers.get("content-type"),
          byteLength: payload.byteLength,
        });
        return new Response(null, { status: 200 });
      },
    });

    assert.equal(block.id, 777888);
    assert.equal(apiCalls.length, 2);
    assert.equal(s3Calls.length, 1);

    // Step 1: presign had Authorization + User-Agent
    assert.ok(apiCalls[0].url.endsWith("/v3/uploads/presign"));
    assert.equal(apiCalls[0].auth, "Bearer secret-arena-token");
    assert.equal(apiCalls[0].ua, "loc.al/1.0 (+http://100.78.162.22:3080)");

    // Step 2: S3 PUT had exact Content-Type and ZERO Authorization header
    assert.equal(s3Calls[0].method, "PUT");
    assert.equal(s3Calls[0].auth, null);
    assert.equal(s3Calls[0].contentType, "image/png");
    assert.equal(s3Calls[0].byteLength, bytes.byteLength);

    // Step 3: POST /v3/blocks passed canonical temp S3 URL + silent: true
    assert.ok(apiCalls[1].url.endsWith("/v3/blocks"));
    const createPayload = apiCalls[1].body as Record<string, unknown>;
    assert.equal(
      createPayload.value,
      `${ARENA_S3_TEMP_PREFIX}uploads/uuid-1/poster.png`
    );
    assert.equal(createPayload.silent, true);
    assert.equal(createPayload.alt_text, "Minimalist grid poster");
    assert.deepEqual(createPayload.channels, [{ id: "swiss-grid" }]);
  });

  it("handles HTTP 403 on /v3/search gracefully via search.querySafe and supports unread notifications filter", async () => {
    let seenNotificationsUrl = "";
    const client = createArenaV3Client({
      token: "free-tier-token",
      rateLimiter: new ArenaDualBucketRateLimiter({ disableRedis: true }),
      cacheStore: new MemoryArenaHttpCacheStore(),
      baseFetch: async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/v3/search")) {
          return new Response(
            JSON.stringify({ message: "Search requires Are.na Premium" }),
            { status: 403, headers: { "Content-Type": "application/json" } }
          );
        }
        if (url.includes("/v3/me/notifications")) {
          seenNotificationsUrl = url;
          return new Response(
            JSON.stringify({ data: [], meta: { has_more: false } }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const searchResult = await client.search.querySafe({ query: "brutalism" });
    assert.equal(searchResult.restricted, true);
    assert.equal(searchResult.status, 403);
    assert.deepEqual(searchResult.data, []);

    const notifRes = await client.me.notifications({ limit: 10, unread: true });
    assert.deepEqual(notifRes.data, []);
    assert.ok(seenNotificationsUrl.includes("unread=true"));
    assert.ok(seenNotificationsUrl.includes("limit=10"));
  });
});
