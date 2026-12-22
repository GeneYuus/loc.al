import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  ROUTE_CACHE_MAX_ENTRIES,
  ROUTE_PREFETCH_DEBOUNCE_MS,
  configureRouteCache,
  fetchRouteSWR,
  getCachedRoute,
  getRouteCacheSize,
  invalidateRouteCache,
  prefetchRoute,
  setCachedRoute,
} from "./route-cache";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("Pass 25: route-cache returns fresh hits immediately without invoking fetcher", async () => {
  invalidateRouteCache();
  configureRouteCache({ maxEntries: ROUTE_CACHE_MAX_ENTRIES });

  const now = 1_000_000;
  setCachedRoute("/api/channels/alpha", { title: "Alpha" }, now);

  let fetchCalls = 0;
  const result = await fetchRouteSWR(
    "/api/channels/alpha",
    async () => {
      fetchCalls += 1;
      return { title: "Alpha Refetched" };
    },
    { now: now + 5_000, staleMs: 30_000, maxAgeMs: 300_000 }
  );

  assert.deepEqual(result, { title: "Alpha" });
  assert.equal(fetchCalls, 0);
});

test("Pass 25: route-cache serves stale hit immediately and revalidates in background via onUpdate", async () => {
  invalidateRouteCache();
  configureRouteCache({ maxEntries: ROUTE_CACHE_MAX_ENTRIES });

  const t0 = 2_000_000;
  setCachedRoute("/api/feed?limit=24", { items: ["stale"] }, t0);

  let fetchCalls = 0;
  let resolveBackground!: (val: { items: string[] }) => void;
  const backgroundPromise = new Promise<{ items: string[] }>((resolve) => {
    resolveBackground = resolve;
  });

  const updates: Array<{ items: string[] }> = [];
  const immediate = await fetchRouteSWR(
    "/api/feed?limit=24",
    async () => {
      fetchCalls += 1;
      return backgroundPromise;
    },
    {
      now: t0 + 45_000, // older than 30s staleMs, newer than 300s maxAgeMs
      staleMs: 30_000,
      maxAgeMs: 300_000,
      onUpdate: (fresh) => {
        updates.push(fresh);
      },
    }
  );

  // Returns stale cached value immediately without waiting for network
  assert.deepEqual(immediate, { items: ["stale"] });
  assert.equal(fetchCalls, 1);
  assert.equal(updates.length, 0);

  // Resolve background revalidation
  resolveBackground({ items: ["fresh"] });
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0], { items: ["fresh"] });
  assert.deepEqual(getCachedRoute<{ items: string[] }>("/api/feed?limit=24")?.data, {
    items: ["fresh"],
  });
});

test("Pass 25: route-cache coalesces concurrent fetches (single-flight deduplication)", async () => {
  invalidateRouteCache();
  configureRouteCache({ maxEntries: ROUTE_CACHE_MAX_ENTRIES });

  let fetchCalls = 0;
  let release!: (val: { ok: boolean }) => void;
  const gate = new Promise<{ ok: boolean }>((resolve) => {
    release = resolve;
  });

  const fetcher = async () => {
    fetchCalls += 1;
    return gate;
  };

  const p1 = fetchRouteSWR("/api/users/alice", fetcher);
  const p2 = fetchRouteSWR("/api/users/alice", fetcher);
  const p3 = prefetchRoute("/api/users/alice", fetcher);

  release({ ok: true });
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

  assert.equal(fetchCalls, 1);
  assert.deepEqual(r1, { ok: true });
  assert.deepEqual(r2, { ok: true });
  assert.deepEqual(r3, { ok: true });
});

test("Pass 25: route-cache enforces bounded LRU cap and promotes touched entries", () => {
  invalidateRouteCache();
  configureRouteCache({ maxEntries: 3 });

  const now = Date.now();
  setCachedRoute("/api/k1", 1, now);
  setCachedRoute("/api/k2", 2, now);
  setCachedRoute("/api/k3", 3, now);
  assert.equal(getRouteCacheSize(), 3);

  // Touch /api/k1 so /api/k2 becomes the least-recently-used key
  assert.equal(getCachedRoute<number>("/api/k1", { touch: true })?.data, 1);

  setCachedRoute("/api/k4", 4, now);
  assert.equal(getRouteCacheSize(), 3);
  assert.equal(getCachedRoute<number>("/api/k2"), null);
  assert.equal(getCachedRoute<number>("/api/k1")?.data, 1);
  assert.equal(getCachedRoute<number>("/api/k3")?.data, 3);
  assert.equal(getCachedRoute<number>("/api/k4")?.data, 4);

  // Restore default cap
  configureRouteCache({ maxEntries: ROUTE_CACHE_MAX_ENTRIES });
  assert.equal(ROUTE_PREFETCH_DEBOUNCE_MS, 80);
});

test("Pass 25: route-cache invalidates by prefix and supports full clear", () => {
  invalidateRouteCache();
  const now = Date.now();

  setCachedRoute("/api/channels/one", "c1", now);
  setCachedRoute("/api/channels/two", "c2", now);
  setCachedRoute("/api/users/gene", "u1", now);
  setCachedRoute("/api/feed?limit=24", "f1", now);

  invalidateRouteCache("/api/channels");
  assert.equal(getCachedRoute("/api/channels/one"), null);
  assert.equal(getCachedRoute("/api/channels/two"), null);
  assert.equal(getCachedRoute("/api/users/gene")?.data, "u1");
  assert.equal(getCachedRoute("/api/feed?limit=24")?.data, "f1");

  invalidateRouteCache();
  assert.equal(getRouteCacheSize(), 0);
});

test("Pass 25: TopBar is mounted once in AppChrome / layout.tsx and removed from all workspaces", () => {
  const layout = readSrc("src/app/layout.tsx");
  const appChrome = readSrc("src/components/AppChrome.tsx");

  assert.match(layout, /import\s+\{\s*AppChrome\s*\}\s+from\s+"@\/components\/AppChrome"/);
  assert.match(layout, /<AppChrome>/);
  assert.match(appChrome, /<TopBar\b/);

  const workspacesWithoutTopBar = [
    "src/components/HomeWorkspace.tsx",
    "src/components/ChannelWorkspace.tsx",
    "src/components/ProfileWorkspace.tsx",
    "src/components/OfflineVaultWorkspace.tsx",
    "src/components/ArenaHubWorkspace.tsx",
    "src/components/DiscoveryFeedPanel.tsx",
    "src/components/SearchWorkspace.tsx",
    "src/components/GroupsWorkspace.tsx",
    "src/components/GroupDetailWorkspace.tsx",
    "src/components/FollowingWorkspace.tsx",
    "src/components/NotificationsWorkspace.tsx",
    "src/components/SettingsWorkspace.tsx",
    "src/components/SetupWorkspace.tsx",
    "src/components/LoginWorkspace.tsx",
    "src/app/block/[id]/page.tsx",
  ];

  for (const relPath of workspacesWithoutTopBar) {
    const src = readSrc(relPath);
    assert.doesNotMatch(
      src,
      /<TopBar\b/,
      `${relPath} must not mount a duplicate <TopBar />`
    );
  }
});

test("Pass 25: TopBar caches unread count (60s TTL), dynamically imports modals, and VaultOverlayProvider defers + caches summary (30s)", () => {
  const topBar = readSrc("src/components/TopBar.tsx");
  const vaultProvider = readSrc("src/components/VaultOverlayProvider.tsx");
  const channelWorkspace = readSrc("src/components/ChannelWorkspace.tsx");
  const settingsWorkspace = readSrc("src/components/SettingsWorkspace.tsx");

  // TopBar 60s unread cache + dynamic modal splitting
  assert.match(topBar, /60_000/);
  assert.match(topBar, /unreadCountCache/);
  assert.match(topBar, /next\/dynamic/);
  assert.match(topBar, /AddBlockModal[\s\S]*ssr:\s*false/);
  assert.match(topBar, /NewChannelModal[\s\S]*ssr:\s*false/);
  assert.match(topBar, /ArenaConnectModal[\s\S]*ssr:\s*false/);

  // VaultOverlayProvider defers summary strictly to open===true with 30s TTL
  assert.match(vaultProvider, /30_000/);
  assert.match(vaultProvider, /if\s*\(!open\)\s*return/);

  // ChannelWorkspace dynamically splits PresentationMode; SettingsWorkspace splits DiscoveryCacheSettingsPanel
  assert.match(channelWorkspace, /PresentationMode[\s\S]*ssr:\s*false/);
  assert.match(settingsWorkspace, /DiscoveryCacheSettingsPanel[\s\S]*ssr:\s*false/);
});

test("Pass 25: Grid images use lazy/async decoding, BlockCard uses React.memo, and globals.css enables content-visibility", () => {
  const blockCard = readSrc("src/components/BlockCard.tsx");
  const progressiveImage = readSrc("src/components/ProgressiveBlockImage.tsx");
  const offlineVault = readSrc("src/components/OfflineVaultWorkspace.tsx");
  const homeWorkspace = readSrc("src/components/HomeWorkspace.tsx");
  const discoveryFeed = readSrc("src/components/DiscoveryFeedPanel.tsx");
  const globalsCss = readSrc("src/app/globals.css");

  assert.match(blockCard, /React\.memo/);
  assert.match(blockCard, /<ProgressiveBlockImage\b/);
  assert.match(progressiveImage, /loading=\{priority \? "eager" : "lazy"\}/);
  assert.match(progressiveImage, /decoding="async"/);
  assert.match(progressiveImage, /fetchPriority=\{priority \? "high" : undefined\}/);

  assert.match(offlineVault, /loading="lazy"/);
  assert.match(offlineVault, /<BlockCard[\s\S]*?priority=\{idx < 4\}/);
  assert.match(offlineVault, /decoding="async"/);

  assert.match(homeWorkspace, /<ProgressiveBlockImage\b/);
  assert.match(discoveryFeed, /<ProgressiveBlockImage\b/);

  assert.match(globalsCss, /\.arena-block-grid\s*\{[\s\S]*?contain:\s*layout style;/);
  assert.match(
    globalsCss,
    /\.arena-block-cell\s*\{[\s\S]*?content-visibility:\s*auto;[\s\S]*?contain-intrinsic-size:\s*auto\s+var\(--arena-grid-min-col,\s*315px\);/
  );
});

test("Pass 25: schema.ts and migrate.ts define all 4 new PostgreSQL sort & media lookup indexes", () => {
  const schema = readSrc("src/db/schema.ts");
  const migrate = readSrc("src/db/migrate.ts");

  const requiredIndexes = [
    "channels_owner_updated_idx",
    "blocks_updated_at_idx",
    "blocks_local_file_path_idx",
    "blocks_thumb_file_path_idx",
  ];

  for (const idxName of requiredIndexes) {
    assert.ok(
      schema.includes(idxName),
      `src/db/schema.ts must define index ${idxName}`
    );
    assert.ok(
      migrate.includes(idxName),
      `src/db/migrate.ts must create index ${idxName} idempotently`
    );
  }
});
