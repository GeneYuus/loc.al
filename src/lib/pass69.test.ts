import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildArenaCacheKey,
  invalidateArenaHttpCacheForScope,
  MemoryArenaHttpCacheStore,
} from "./arena-http-cache";
import {
  ArenaDualBucketRateLimiter,
  resolveRateLimitIdentity,
} from "./arena-ratelimit";
import { createArenaV3Fetch } from "./arena-v3-client";
import {
  ensureDemoStoreLoaded,
  getDemoChannelDetail,
  updateDemoConnection,
  upsertDemoArenaChannelAndBlocks,
} from "./demo-store";
import {
  CANONICAL_POSITION_ORDER_VERSION,
  isChannelSyncUpToDate,
  mapArenaPositionToLocalPosition,
} from "./sync-dedupe";
import type { BridgeRemoteBlockPreview } from "./types";

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function makeRemoteTextBlock(params: {
  arenaBlockId: number;
  title: string;
  contentMd: string;
  position: number;
  connectedAt: string;
}): BridgeRemoteBlockPreview {
  return {
    arenaBlockId: params.arenaBlockId,
    type: "Text",
    rawArenaType: "Text",
    title: params.title,
    descriptionMd: null,
    contentMd: params.contentMd,
    sourceUrl: null,
    previewImageUrl: null,
    thumbnailUrl: null,
    smallImageUrl: null,
    squareImageUrl: null,
    imageContentType: null,
    attachmentUrl: null,
    attachmentFilename: null,
    attachmentContentType: null,
    attachmentFileSize: null,
    embedHtml: null,
    authorName: "Tester",
    authorSlug: "tester",
    arenaAuthorId: 777,
    arenaUrl: `https://www.are.na/block/${params.arenaBlockId}`,
    state: "available",
    position: params.position,
    pinned: false,
    createdAt: params.connectedAt,
    updatedAt: params.connectedAt,
    connectedAt: params.connectedAt,
  };
}

describe("Pass 69 — Instant Are.na Board Refresh & Canonical Top-to-Bottom Positions", () => {
  it("bypasses fresh and stale SWR cache entries when bypassCache is true and repopulates cache with fresh data", async () => {
    const now = 1_770_000_000_000;
    const cacheStore = new MemoryArenaHttpCacheStore();
    const limiter = new ArenaDualBucketRateLimiter({
      disableRedis: true,
      now: () => now,
    });
    const identity = resolveRateLimitIdentity({
      source: "user",
      arenaUserId: 9001,
      hasToken: true,
    });

    let upstreamCalls = 0;
    const seenIfNoneMatch: Array<string | null> = [];
    const baseFetch: typeof fetch = async (input, init) => {
      upstreamCalls += 1;
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined)
      );
      seenIfNoneMatch.push(headers.get("if-none-match"));
      return new Response(
        JSON.stringify({
          data: [{ id: upstreamCalls, title: `Block v${upstreamCalls}` }],
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            etag: `"v${upstreamCalls}"`,
          },
        }
      );
    };

    const cachedFetch = createArenaV3Fetch({
      identity,
      isAuthenticated: true,
      cacheStore,
      rateLimiter: limiter,
      baseFetch,
      now: () => now,
      bypassCache: false,
    });

    const liveFetch = createArenaV3Fetch({
      identity,
      isAuthenticated: true,
      cacheStore,
      rateLimiter: limiter,
      baseFetch,
      now: () => now,
      bypassCache: true,
    });

    const url = "https://api.are.na/v3/channels/design-refs/contents?sort=position_desc";

    // 1. Prime cache
    const res1 = await cachedFetch(url);
    const json1 = (await res1.json()) as { data: Array<{ id: number }> };
    assert.equal(json1.data[0]?.id, 1);
    assert.equal(upstreamCalls, 1);

    // 2. Normal cached fetch returns HIT without hitting upstream
    const res2 = await cachedFetch(url);
    assert.equal(res2.headers.get("x-loc-al-cache"), "HIT");
    assert.equal(upstreamCalls, 1);

    // 3. Explicit refresh (bypassCache: true) skips fresh HIT, strips If-None-Match, hits upstream live
    const res3 = await liveFetch(url);
    const json3 = (await res3.json()) as { data: Array<{ id: number }> };
    assert.equal(json3.data[0]?.id, 2);
    assert.notEqual(res3.headers.get("x-loc-al-cache"), "HIT");
    assert.equal(upstreamCalls, 2);
    assert.equal(seenIfNoneMatch[1], null);

    // 4. Subsequent normal cached fetch serves the newly refreshed v2 payload
    const res4 = await cachedFetch(url);
    const json4 = (await res4.json()) as { data: Array<{ id: number }> };
    assert.equal(json4.data[0]?.id, 2);
    assert.equal(upstreamCalls, 2);
  });

  it("purges scope-partitioned cache entries via invalidateArenaHttpCacheForScope without touching other scopes", async () => {
    const store = new MemoryArenaHttpCacheStore();
    const now = Date.now();
    const expiresAt = new Date(now + 60_000);
    const updatedAt = new Date(now);

    const userKey = buildArenaCacheKey("user-1", "https://api.are.na/v3/channels/alpha/contents");
    const otherKey = buildArenaCacheKey("user-2", "https://api.are.na/v3/channels/alpha/contents");
    const userUnrelated = buildArenaCacheKey("user-1", "https://api.are.na/v3/blocks/42");

    await store.set({
      cacheKey: userKey,
      etag: '"a"',
      statusCode: 200,
      bodyJson: {},
      expiresAt,
      updatedAt,
    });
    await store.set({
      cacheKey: otherKey,
      etag: '"b"',
      statusCode: 200,
      bodyJson: {},
      expiresAt,
      updatedAt,
    });
    await store.set({
      cacheKey: userUnrelated,
      etag: '"c"',
      statusCode: 200,
      bodyJson: {},
      expiresAt,
      updatedAt,
    });

    await invalidateArenaHttpCacheForScope("user-1", ["/v3/channels/"], store);

    assert.equal(await store.get(userKey), null);
    assert.notEqual(await store.get(otherKey), null);
    assert.notEqual(await store.get(userUnrelated), null);
  });

  it("maps Are.na positive bottom-up positions into canonical ascending top-to-bottom order", () => {
    assert.equal(CANONICAL_POSITION_ORDER_VERSION, 2);

    // Are.na assigns 1 to oldest/bottom and 50 to newest/top.
    // Negating places 50 (-50) strictly before 49 (-49) and 1 (-1) under ASC sort.
    const rawArenaPositions = [1, 25, 50, 51];
    const mapped = rawArenaPositions.map((p, i) =>
      mapArenaPositionToLocalPosition(p, i + 1)
    );
    assert.deepEqual(mapped, [-1, -25, -50, -51]);

    const sortedTopToBottom = [...mapped].sort((a, b) => a - b);
    assert.deepEqual(sortedTopToBottom, [-51, -50, -25, -1]);

    // Idempotent on already-negative positions
    assert.equal(mapArenaPositionToLocalPosition(-50, 1), -50);

    // Fallback visual rank (from position_desc) stays ascending
    assert.equal(mapArenaPositionToLocalPosition(null, 0), 0);
    assert.equal(mapArenaPositionToLocalPosition(undefined, 3), 3);
  });

  it("never skips channel re-sync when block count drifted or positions need repair", () => {
    const t1 = "2026-04-01T10:00:00.000Z";
    const t2 = "2026-04-01T12:00:00.000Z";

    // Matching counts and timestamps -> up to date
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: t1,
        localLastSyncedAt: t2,
        remoteBlockCount: 12,
        localBlockCount: 12,
        needsPositionRepair: false,
      }),
      true
    );

    // Block count changed even though updated_at didn't advance -> must sync
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: t1,
        localLastSyncedAt: t2,
        remoteBlockCount: 13,
        localBlockCount: 12,
        needsPositionRepair: false,
      }),
      false
    );

    // Legacy inverted positions -> must repair
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: t1,
        localLastSyncedAt: t2,
        remoteBlockCount: 12,
        localBlockCount: 12,
        needsPositionRepair: true,
      }),
      false
    );
  });

  it("aligns positions top-to-bottom on initial and repeated Demo Mode syncs and preserves negative/float positions", async () => {
    const store = await ensureDemoStoreLoaded();
    const uniqueSlug = `pass69-pos-test-${Date.now()}`;
    const uniqueArenaChannelId = 990_000_000 + Math.floor(Math.random() * 100_000);

    // Initial sync with Are.na position_desc payload (newest block at position 3, oldest at 1)
    const first = await upsertDemoArenaChannelAndBlocks({
      channel: {
        arenaChannelId: uniqueArenaChannelId,
        slug: uniqueSlug,
        title: "Pass 69 Position Order Test",
        descriptionMd: null,
        visibility: "closed",
        ownerName: "Tester",
        ownerSlug: "tester",
        ownerArenaUserId: 777,
        blockCount: 3,
        totalContents: 3,
        updatedAt: new Date().toISOString(),
        arenaUrl: `https://www.are.na/tester/${uniqueSlug}`,
      },
      blocks: [
        makeRemoteTextBlock({
          arenaBlockId: uniqueArenaChannelId + 3,
          title: "Top Block (#3)",
          contentMd: "Newest on Are.na",
          position: 3,
          connectedAt: "2026-04-01T12:00:00.000Z",
        }),
        makeRemoteTextBlock({
          arenaBlockId: uniqueArenaChannelId + 2,
          title: "Middle Block (#2)",
          contentMd: "Middle on Are.na",
          position: 2,
          connectedAt: "2026-04-01T11:00:00.000Z",
        }),
        makeRemoteTextBlock({
          arenaBlockId: uniqueArenaChannelId + 1,
          title: "Bottom Block (#1)",
          contentMd: "Oldest on Are.na",
          position: 1,
          connectedAt: "2026-04-01T10:00:00.000Z",
        }),
      ],
      syncMode: "pull_mirror",
      myArenaUserId: 777,
      myArenaSlug: "tester",
    });

    const rawChannel = store.channels.find((c) => c.id === first.channel.id);
    assert.equal(rawChannel?.positionOrderVersion, CANONICAL_POSITION_ORDER_VERSION);

    const detail1 = await getDemoChannelDetail(first.channel.slug, "manual", "asc");
    assert.ok(detail1);
    assert.deepEqual(
      detail1.connections.map((c) => c.block.title),
      ["Top Block (#3)", "Middle Block (#2)", "Bottom Block (#1)"]
    );
    assert.deepEqual(
      detail1.connections.map((c) => c.position),
      [-3, -2, -1]
    );

    // Re-sync after user adds block #4 and promotes #1 to top (position 5) on Are.na
    const second = await upsertDemoArenaChannelAndBlocks({
      channel: {
        arenaChannelId: uniqueArenaChannelId,
        slug: uniqueSlug,
        title: "Pass 69 Position Order Test",
        descriptionMd: null,
        visibility: "closed",
        ownerName: "Tester",
        ownerSlug: "tester",
        ownerArenaUserId: 777,
        blockCount: 4,
        totalContents: 4,
        updatedAt: new Date().toISOString(),
        arenaUrl: `https://www.are.na/tester/${uniqueSlug}`,
      },
      blocks: [
        makeRemoteTextBlock({
          arenaBlockId: uniqueArenaChannelId + 1,
          title: "Bottom Block (#1)",
          contentMd: "Promoted to top on Are.na",
          position: 5,
          connectedAt: "2026-04-01T10:00:00.000Z",
        }),
        makeRemoteTextBlock({
          arenaBlockId: uniqueArenaChannelId + 4,
          title: "Fresh Block (#4)",
          contentMd: "Added on Are.na",
          position: 4,
          connectedAt: "2026-04-01T13:00:00.000Z",
        }),
        makeRemoteTextBlock({
          arenaBlockId: uniqueArenaChannelId + 3,
          title: "Top Block (#3)",
          contentMd: "Newest on Are.na",
          position: 3,
          connectedAt: "2026-04-01T12:00:00.000Z",
        }),
      ],
      syncMode: "pull_mirror",
      myArenaUserId: 777,
      myArenaSlug: "tester",
    });

    assert.equal(second.newConnectionsCount, 1);
    assert.equal(second.updatedPositionsCount, 1);

    const detail2 = await getDemoChannelDetail(first.channel.slug, "manual", "asc");
    assert.ok(detail2);
    assert.deepEqual(
      detail2.connections.map((c) => c.block.title),
      [
        "Bottom Block (#1)",
        "Fresh Block (#4)",
        "Top Block (#3)",
        "Middle Block (#2)",
      ]
    );

    // Drag-and-drop midpoint reorder preserves negative fractional positions in Demo Mode
    const movedConnId = detail2.connections[3]!.connectionId;
    const updated = await updateDemoConnection({
      connectionId: movedConnId,
      position: -4.5,
    });
    assert.equal(updated.updated, true);

    const detail3 = await getDemoChannelDetail(first.channel.slug, "manual", "asc");
    assert.ok(detail3);
    assert.equal(detail3.connections[1]?.block.title, "Middle Block (#2)");
    assert.equal(detail3.connections[1]?.position, -4.5);
  });

  it("enforces migration repair, worker safety, CSRF-protected refresh route, and UI refresh/polling contracts", () => {
    const migrateSrc = readSource("src/db/migrate.ts");
    assert.match(migrateSrc, /position_order_version/);
    assert.match(migrateSrc, /SET position = -c\.position/);

    const refreshRouteSrc = readSource("src/app/api/channels/[slug]/refresh/route.ts");
    assert.match(refreshRouteSrc, /isAllowedCookieOrigin/);
    assert.match(refreshRouteSrc, /bypassCache:\s*true/);
    assert.match(refreshRouteSrc, /forceChannelRefresh:\s*true/);
    assert.match(refreshRouteSrc, /refreshDemoArenaChannel/);

    const discoveryConnectSrc = readSource("src/app/api/discovery/connect/route.ts");
    assert.match(discoveryConnectSrc, /minPos/);

    const headerSrc = readSource("src/components/ChannelHeader.tsx");
    assert.match(headerSrc, /onRefreshFromArena/);
    assert.match(headerSrc, /canRefreshFromArena/);
    assert.match(headerSrc, /Refresh from Are\.na/);

    const workspaceSrc = readSource("src/components/ChannelWorkspace.tsx");
    assert.match(workspaceSrc, /\/refresh/);
    assert.match(workspaceSrc, /handleRefreshFromArena/);
    assert.match(workspaceSrc, /suppressSelfVaultReloadRef/);

    const connectModalSrc = readSource("src/components/ArenaConnectModal.tsx");
    assert.match(connectModalSrc, /bypassCache:\s*true/);
    assert.match(connectModalSrc, /waitForSyncRunCompletion/);
    assert.match(connectModalSrc, /\/api\/sync\/status/);

    const settingsSyncSrc = readSource("src/components/settings/ArenaConnectionSection.tsx");
    assert.match(settingsSyncSrc, /bypassCache:\s*true/);
    assert.match(settingsSyncSrc, /waitForSyncRunCompletion/);
    assert.match(settingsSyncSrc, /emitVaultMutation\(\{\s*kind:\s*"sync-completed"\s*\}\)/);

    // Worker-imported modules must stay free of next/* and server-only
    for (const rel of [
      "src/lib/arena-http-cache.ts",
      "src/lib/arena-v3-client.ts",
      "src/lib/sync-dedupe.ts",
      "src/lib/arena-bridge-core.ts",
      "src/lib/sync-engine.ts",
      "src/lib/queue.ts",
    ]) {
      const src = readSource(rel);
      assert.doesNotMatch(src, /from\s+["']next\//, `${rel} must not import next/*`);
      assert.doesNotMatch(src, /["']server-only["']/, `${rel} must not import server-only`);
    }
  });
});
