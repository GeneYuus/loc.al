import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ArenaRateLimitError } from "@aredotna/sdk";
import { arenaBridgeErrorResponse, parseJsonBody } from "./api-helpers";
import {
  ArenaDualBucketRateLimiter,
  resolveRateLimitIdentity,
} from "./arena-ratelimit";
import {
  createArenaV3Fetch,
  DEFAULT_ARENA_FETCH_TIMEOUT_MS,
  DEFAULT_ARENA_S3_UPLOAD_TIMEOUT_MS,
} from "./arena-v3-client";
import {
  getCachedMediaAuth,
  invalidateMediaAuthCache,
  MEDIA_AUTH_CACHE_MAX_ENTRIES,
  MEDIA_AUTH_CACHE_TTL_MS,
  setCachedMediaAuth,
} from "./media-access";
import { RedisUnavailableError } from "./queue";
import { evaluatePruneSafetyGate } from "./quota-pruner";
import { BLOCK_SUMMARY_COLUMNS } from "./serializers";

const REPO_ROOT = process.cwd();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

test("Pass 34: parseJsonBody returns 400 on malformed JSON and data on valid JSON", async () => {
  const validReq = new Request("http://localhost:3000/api/channels", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Research Notes" }),
  });
  const okResult = await parseJsonBody<{ title: string }>(validReq);
  assert.equal(okResult.ok, true);
  if (okResult.ok) {
    assert.equal(okResult.data.title, "Research Notes");
  }

  const badReq = new Request("http://localhost:3000/api/channels", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not-valid-json",
  });
  const errResult = await parseJsonBody(badReq);
  assert.equal(errResult.ok, false);
  if (!errResult.ok) {
    assert.equal(errResult.response.status, 400);
    const payload = (await errResult.response.json()) as { error?: string };
    assert.ok(payload.error && payload.error.length > 0);
  }
});

test("Pass 34: arenaBridgeErrorResponse forwards 429 Retry-After and 503 Redis unavailable", async () => {
  const rateLimitErr = new ArenaRateLimitError("Too Many Requests", {
    status: 429,
    response: new Response(null, {
      status: 429,
      headers: { "Retry-After": "42" },
    }),
  });
  const res429 = arenaBridgeErrorResponse(rateLimitErr);
  assert.equal(res429.status, 429);
  const retryHeader = Number(res429.headers.get("Retry-After"));
  assert.ok(retryHeader >= 1 && retryHeader <= 45);
  const body429 = (await res429.json()) as {
    error?: string;
    retryAfterSeconds?: number;
  };
  assert.ok(typeof body429.error === "string" && body429.error.length > 0);
  assert.equal(body429.retryAfterSeconds, retryHeader);

  const redisErr = new RedisUnavailableError("Redis offline");
  const res503 = arenaBridgeErrorResponse(redisErr);
  assert.equal(res503.status, 503);
  const body503 = (await res503.json()) as {
    redisUnavailable?: boolean;
    error?: string;
  };
  assert.equal(body503.redisUnavailable, true);
  assert.equal(body503.error, "Redis offline");
});

test("Pass 34: createArenaV3Fetch interactive mode fast-fails 429 with 0 retries and attaches AbortSignal timeout", async () => {
  const identity = resolveRateLimitIdentity({
    source: "user",
    arenaUserId: 9001,
    arenaTier: "free",
  });

  let interactiveCalls = 0;
  let interactiveSleepCalls = 0;
  let observedSignal: AbortSignal | null | undefined;

  const interactiveFetch = createArenaV3Fetch({
    identity,
    isAuthenticated: true,
    mode: "interactive",
    rateLimiter: new ArenaDualBucketRateLimiter({ disableRedis: true }),
    sleep: async () => {
      interactiveSleepCalls += 1;
    },
    baseFetch: async (_input, init) => {
      interactiveCalls += 1;
      observedSignal = init?.signal;
      return new Response(JSON.stringify({ error: "Too Many Requests" }), {
        status: 429,
        headers: { "Retry-After": "15" },
      });
    },
  });

  const interactiveRes = await interactiveFetch("https://api.are.na/v3/me", {
    method: "GET",
  });
  assert.equal(interactiveRes.status, 429);
  assert.equal(interactiveCalls, 1);
  assert.equal(interactiveSleepCalls, 0);
  assert.ok(observedSignal instanceof AbortSignal);

  let backgroundCalls = 0;
  let backgroundSleepCalls = 0;
  const backgroundFetch = createArenaV3Fetch({
    identity,
    isAuthenticated: true,
    mode: "background",
    rateLimiter: new ArenaDualBucketRateLimiter({ disableRedis: true }),
    sleep: async () => {
      backgroundSleepCalls += 1;
    },
    baseFetch: async () => {
      backgroundCalls += 1;
      if (backgroundCalls < 2) {
        return new Response(JSON.stringify({ error: "Too Many Requests" }), {
          status: 429,
          headers: { "Retry-After": "1" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  const bgRes = await backgroundFetch("https://api.are.na/v3/me", {
    method: "GET",
  });
  assert.equal(bgRes.status, 200);
  assert.equal(backgroundCalls, 2);
  assert.equal(backgroundSleepCalls, 1);

  assert.equal(DEFAULT_ARENA_FETCH_TIMEOUT_MS, 20_000);
  assert.equal(DEFAULT_ARENA_S3_UPLOAD_TIMEOUT_MS, 60_000);
});

test("Pass 34: ArenaDualBucketRateLimiter throws ArenaRateLimitError when bucket remains exhausted", async () => {
  const fixedNow = 1_750_000_000_000;
  let sleepCount = 0;
  const limiter = new ArenaDualBucketRateLimiter({
    disableRedis: true,
    now: () => fixedNow,
    sleep: async () => {
      sleepCount += 1;
    },
  });

  const identity = resolveRateLimitIdentity({
    source: "user",
    arenaUserId: 777,
    arenaTier: "free",
  });

  // Record a remote 429 pause window that stays active while our mock clock is frozen
  await limiter.recordResponseHeaders(
    identity,
    new Headers({
      "Retry-After": "30",
      "X-RateLimit-Bucket": "read-minute",
    }),
    "GET",
    429
  );

  await assert.rejects(
    async () => {
      await limiter.acquireSlot(identity, "GET");
    },
    (err: unknown) => {
      assert.ok(err instanceof ArenaRateLimitError);
      assert.equal(err.status, 429);
      assert.ok(err.retryAfter instanceof Date);
      return true;
    }
  );
  assert.equal(sleepCount, 7);
});

test("Pass 34: media auth LRU cache caches public entries, respects TTL, and invalidates cleanly", () => {
  invalidateMediaAuthCache();
  assert.equal(MEDIA_AUTH_CACHE_TTL_MS, 60_000);
  assert.equal(MEDIA_AUTH_CACHE_MAX_ENTRIES, 1000);

  const t0 = 1_000_000;
  setCachedMediaAuth("/2026/04/sample.jpg", { isPublic: true, ownerIds: [] }, t0);

  const hit = getCachedMediaAuth("2026/04/sample.jpg", t0 + 10_000);
  assert.ok(hit);
  assert.equal(hit.isPublic, true);

  const expired = getCachedMediaAuth(
    "2026/04/sample.jpg",
    t0 + MEDIA_AUTH_CACHE_TTL_MS + 1
  );
  assert.equal(expired, null);

  setCachedMediaAuth("2026/04/a.jpg", { isPublic: true, ownerIds: [] }, t0);
  setCachedMediaAuth("2026/04/b.jpg", { isPublic: true, ownerIds: [] }, t0);
  invalidateMediaAuthCache("2026/04/a.jpg");
  assert.equal(getCachedMediaAuth("2026/04/a.jpg", t0 + 1), null);
  assert.ok(getCachedMediaAuth("2026/04/b.jpg", t0 + 1));

  invalidateMediaAuthCache();
  assert.equal(getCachedMediaAuth("2026/04/b.jpg", t0 + 1), null);
});

test("Pass 34: BLOCK_SUMMARY_COLUMNS omits searchTsv and arenaSnapshotJson", () => {
  const keys = Object.keys(BLOCK_SUMMARY_COLUMNS);
  assert.ok(keys.includes("id"));
  assert.ok(keys.includes("title"));
  assert.ok(keys.includes("localFilePath"));
  assert.equal(keys.includes("searchTsv"), false);
  assert.equal(keys.includes("arenaSnapshotJson"), false);
});

test("Pass 34: evaluatePruneSafetyGate honors lightweight boolean snapshot/content flags", () => {
  const result = evaluatePruneSafetyGate({
    candidate: {
      connectionId: "conn-1",
      blockId: "blk-1",
      blockAuthorId: "user-1",
      channelId: "ch-1",
      channelOwnerId: "user-1",
      channelSlug: "archive",
      channelTitle: "Archive",
      channelBridgeSyncMode: "bidirectional",
      channelProtectFromPrune: false,
      ownerUsername: "tester",
      blockTitle: "Note",
      blockType: "Text",
      blockContentMd: null,
      blockHasContentMd: true,
      blockSourceUrl: null,
      blockLocalFilePath: null,
      blockLocalVerifiedSha256: null,
      blockArenaBlockId: 55555,
      blockArenaSnapshotJson: null,
      blockHasArenaSnapshot: true,
      blockProtectFromPrune: false,
      connectionArenaConnectionId: 12345,
      connectionIsPinned: false,
      connectionProtectFromPrune: false,
      connectionLocalVerifiedSha256: null,
      connectedAt: new Date("2025-01-01T00:00:00.000Z"),
      blockHasShieldedOrPinnedPeer: false,
    },
    autoPruneEnabled: true,
    tokenScope: "write",
    liveDiskSha256: null,
    expectedAuthorId: "user-1",
  });

  assert.equal(result.eligible, true);
  assert.equal(result.skipReason, null);
});

test("Pass 34: structural DB pool, advisory migration lock, indexes, media 503, previews CTE, tx chunking & worker hardening", () => {
  const dbIndex = readRepoFile("src/db/index.ts");
  assert.match(dbIndex, /(?:nextPool|pool)\.on\("error"/);
  assert.match(dbIndex, /globalForDb\.__locAlPool\s*=\s*(?:nextPool|pool)/);
  assert.doesNotMatch(dbIndex, /if\s*\(\s*process\.env\.NODE_ENV\s*!==\s*"production"\s*\)/);

  const migrateSrc = readRepoFile("src/db/migrate.ts");
  assert.match(migrateSrc, /pg_advisory_xact_lock\(/);
  for (const idxName of [
    "connections_connected_at_idx",
    "blocks_created_at_idx",
    "users_lower_username_idx",
    "discovery_items_arena_block_id_idx",
    "arena_http_cache_key_prefix_idx",
    "channels_arena_slug_idx",
    "connections_channel_sync_state_idx",
  ]) {
    assert.ok(
      migrateSrc.includes(idxName),
      `Expected migration index ${idxName} in src/db/migrate.ts`
    );
  }

  const mediaRoute = readRepoFile("src/app/api/media/[...key]/route.ts");
  assert.match(mediaRoute, /getCachedMediaAuth/);
  assert.match(mediaRoute, /status:\s*503/);
  assert.match(mediaRoute, /"Retry-After":\s*"2"/);

  const channelsRoute = readRepoFile("src/app/api/channels/route.ts");
  const usersRoute = readRepoFile("src/app/api/users/[username]/route.ts");
  assert.match(channelsRoute, /ROW_NUMBER\(\)\s+OVER/i);
  assert.match(usersRoute, /ROW_NUMBER\(\)\s+OVER/i);

  const followedRoute = readRepoFile("src/app/api/sync/followed/[id]/route.ts");
  assert.match(followedRoute, /db\.transaction\(/);
  assert.match(followedRoute, /chunkArray\(/);

  const queueSrc = readRepoFile("src/lib/queue.ts");
  assert.match(queueSrc, /__locAlHealthRedis/);
  assert.match(queueSrc, /REDIS_HEALTH_TTL_MS/);
  assert.match(queueSrc, /export async function closeQueueConnections/);

  const workerSrc = readRepoFile("src/worker/index.ts");
  assert.match(workerSrc, /lockDuration:\s*120_000/);
  assert.match(workerSrc, /stalledInterval:\s*60_000/);
  assert.match(workerSrc, /closeQueueConnections\(\)/);
  assert.match(workerSrc, /pool\.end\(\)/);

  const quotaRoute = readRepoFile("src/app/api/sync/quota/route.ts");
  assert.match(quotaRoute, /skipRemoteProbe/);
  const settingsWorkspace = readRepoFile("src/components/SettingsWorkspace.tsx");
  assert.match(settingsWorkspace, /skipRemoteProbe=1/);
});
