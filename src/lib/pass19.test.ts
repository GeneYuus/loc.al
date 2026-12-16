import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import {
  invalidateCachedBlockDetail,
  resolveInstantBlockDetail,
  seedBlockPreviews,
  setCachedBlockDetail,
} from "./block-cache";
import {
  connectDemoBridgedBlock,
  createDemoChannel,
  ensureDemoStoreLoaded,
  getDemoBlockDetail,
  getDemoChannelDetail,
  getDemoSyncStatsAndChannels,
  removeDemoFollowedChannelMirror,
  resetDemoStoreCacheForTests,
  updateDemoFollowedChannelMirror,
  upsertDemoArenaChannelAndBlocks,
} from "./demo-store";
import {
  buildCanonicalBlockId,
  buildPageRange,
  buildUrlWithParams,
  paginateItems,
  parseArenaBlockPermalinkId,
  parsePageParam,
} from "./pagination";
import type {
  BlockDetail,
  BlockSummary,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
} from "./types";
import { GET as getBlockRoute } from "@/app/api/blocks/[id]/route";
import {
  DELETE as deleteFollowedRoute,
  PATCH as patchFollowedRoute,
} from "@/app/api/sync/followed/[id]/route";

function makeRemoteChannel(
  overrides: Partial<BridgeRemoteChannelPreview> & {
    arenaChannelId: number;
    slug: string;
    title: string;
  }
): BridgeRemoteChannelPreview {
  const now = new Date().toISOString();
  return {
    descriptionMd: null,
    visibility: "open",
    ownerArenaUserId: 999111,
    ownerSlug: "other-curator",
    ownerName: "Other Curator",
    blockCount: 2,
    totalContents: 2,
    updatedAt: now,
    arenaUrl: `https://www.are.na/other-curator/${overrides.slug}`,
    ...overrides,
  };
}

function makeRemoteBlock(
  overrides: Partial<BridgeRemoteBlockPreview> & {
    arenaBlockId: number;
    title: string;
  }
): BridgeRemoteBlockPreview {
  const now = new Date().toISOString();
  return {
    type: "Text",
    rawArenaType: "Text",
    descriptionMd: null,
    contentMd: `Notes for ${overrides.title}`,
    sourceUrl: null,
    thumbnailUrl: null,
    previewImageUrl: null,
    attachmentFilename: null,
    attachmentContentType: null,
    attachmentFileSize: null,
    embedHtml: null,
    arenaAuthorId: 999111,
    authorName: "Other Curator",
    authorSlug: "other-curator",
    arenaUrl: `https://www.are.na/block/${overrides.arenaBlockId}`,
    state: "available",
    position: 1,
    pinned: false,
    updatedAt: now,
    ...overrides,
  };
}

function makeSampleSummary(overrides?: Partial<BlockSummary>): BlockSummary {
  const now = new Date().toISOString();
  return {
    id: "blk-instant-1",
    authorId: "00000000-0000-4000-8000-000000000001",
    type: "Image",
    title: "Instant Preview Block",
    descriptionMd: "Fast render",
    contentMd: null,
    sourceUrl: "https://example.com",
    embedHtml: null,
    localFilePath: "images/sample.jpg",
    thumbFilePath: "thumbs/sample.jpg",
    mimeType: "image/jpeg",
    fileSizeBytes: 12000,
    width: 800,
    height: 600,
    linkedChannelId: null,
    linkedChannel: null,
    altText: "Sample",
    origin: "local",
    arenaBlockId: 777123,
    authorUsername: "local",
    authorFullName: "Local Archivist",
    ownership: "mine",
    connectionCount: 1,
    commentCount: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("Pass 19 — Enumerated URL Pagination & Canonical Block IDs", () => {
  it("parses page params safely and clamps invalid values to 1", () => {
    assert.equal(parsePageParam(null), 1);
    assert.equal(parsePageParam(""), 1);
    assert.equal(parsePageParam("0"), 1);
    assert.equal(parsePageParam("-5"), 1);
    assert.equal(parsePageParam("abc"), 1);
    assert.equal(parsePageParam("3"), 3);
    assert.equal(parsePageParam("12"), 12);
  });

  it("paginates slices deterministically and clamps out-of-range page numbers", () => {
    const items = Array.from({ length: 55 }, (_, i) => i + 1);
    const page1 = paginateItems(items, 1, 24);
    assert.equal(page1.page, 1);
    assert.equal(page1.totalPages, 3);
    assert.equal(page1.items.length, 24);
    assert.equal(page1.items[0], 1);
    assert.equal(page1.items[23], 24);

    const page3 = paginateItems(items, 99, 24);
    assert.equal(page3.page, 3);
    assert.equal(page3.items.length, 7);
    assert.equal(page3.items[0], 49);
  });

  it("builds compact page ranges with ellipses", () => {
    assert.deepEqual(buildPageRange(1, 5), [1, 2, 3, 4, 5]);
    assert.deepEqual(buildPageRange(1, 10), [1, 2, "ellipsis", 10]);
    assert.deepEqual(buildPageRange(5, 10), [
      1,
      "ellipsis",
      4,
      5,
      6,
      "ellipsis",
      10,
    ]);
    assert.deepEqual(buildPageRange(10, 10), [1, "ellipsis", 9, 10]);
  });

  it("builds clean query URLs omitting empty/null params", () => {
    assert.equal(
      buildUrlWithParams("/bridge", {
        tab: "sync",
        q: undefined,
        page: null,
      }),
      "/bridge?tab=sync"
    );
    assert.equal(buildUrlWithParams("/", { page: undefined }), "/");
    assert.equal(
      buildUrlWithParams("/local", new URLSearchParams("tab=channels"), {
        tab: "collected",
        page: "2",
      }),
      "/local?tab=collected&page=2"
    );
  });

  it("produces canonical block IDs and parses arena-<id> permalinks", () => {
    assert.equal(
      buildCanonicalBlockId({ localBlockId: "uuid-123", arenaBlockId: 456 }),
      "uuid-123"
    );
    assert.equal(
      buildCanonicalBlockId({ localBlockId: null, arenaBlockId: 456 }),
      "arena-456"
    );
    assert.equal(
      buildCanonicalBlockId({ localBlockId: null, arenaBlockId: null }),
      null
    );
    assert.equal(parseArenaBlockPermalinkId("arena-98765"), 98765);
    assert.equal(parseArenaBlockPermalinkId("arena-0"), null);
    assert.equal(parseArenaBlockPermalinkId("not-arena"), null);
  });
});

describe("Pass 19 — Instant 0ms Block Preview & Detail Cache", () => {
  it("resolves optimistic BlockDetail synchronously from seeded previews and upgrades to full detail", () => {
    const summary = makeSampleSummary({
      id: "blk-cache-test-1",
      arenaBlockId: 888444,
    });
    invalidateCachedBlockDetail(summary.id);
    seedBlockPreviews([summary]);

    const optimistic = resolveInstantBlockDetail(summary.id);
    assert.equal(optimistic.isOptimistic, true);
    assert.equal(optimistic.detail?.id, summary.id);
    assert.equal(optimistic.detail?.title, "Instant Preview Block");

    // Also resolves by arena-<id> permalink alias
    const byArenaAlias = resolveInstantBlockDetail("arena-888444");
    assert.equal(byArenaAlias.isOptimistic, true);
    assert.equal(byArenaAlias.detail?.id, summary.id);

    const fullDetail: BlockDetail = {
      ...summary,
      connections: [],
      comments: [],
    };
    setCachedBlockDetail(fullDetail);

    const warm = resolveInstantBlockDetail(summary.id);
    assert.equal(warm.isOptimistic, false);
    assert.equal(warm.detail?.id, summary.id);

    invalidateCachedBlockDetail(summary.id);
    const afterInvalidate = resolveInstantBlockDetail(summary.id);
    assert.equal(afterInvalidate.isOptimistic, true);
  });
});

describe("Pass 19 — Followed-Channel Mirror Pause/Resume & Remove Preserving Collected Blocks", () => {
  let tempDir = "";
  let prevDemoDir: string | undefined;
  let prevDbUrl: string | undefined;

  beforeEach(async () => {
    prevDemoDir = process.env.LOC_AL_DEMO_DIR;
    prevDbUrl = process.env.DATABASE_URL;
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "loc-al-pass19-"));
    process.env.LOC_AL_DEMO_DIR = tempDir;
    delete process.env.DATABASE_URL;
    resetDemoStoreCacheForTests();
    await ensureDemoStoreLoaded();
  });

  afterEach(async () => {
    resetDemoStoreCacheForTests();
    if (prevDemoDir === undefined) delete process.env.LOC_AL_DEMO_DIR;
    else process.env.LOC_AL_DEMO_DIR = prevDemoDir;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("pauses and resumes a followed external channel mirror without affecting own channels", async () => {
    const ownChannel = await createDemoChannel({
      title: "My Own Studio Board",
      visibility: "closed",
    });

    const mirrored = await upsertDemoArenaChannelAndBlocks({
      channel: makeRemoteChannel({
        arenaChannelId: 505001,
        slug: "followed-architecture",
        title: "Followed Architecture",
      }),
      blocks: [
        makeRemoteBlock({ arenaBlockId: 606001, title: "Brutalist Courtyard" }),
      ],
      syncMode: "pull_mirror",
      myArenaUserId: 12345,
      myArenaSlug: "my-own-handle",
    });

    // Attempting to pause own channel via followed helper returns null
    const ownPause = await updateDemoFollowedChannelMirror(ownChannel.id, true);
    assert.equal(ownPause, null);

    // Pause followed channel -> syncMode becomes "none"
    const paused = await updateDemoFollowedChannelMirror(
      mirrored.channel.id,
      true
    );
    assert.ok(paused);
    assert.equal(paused?.bridgeSyncMode, "none");

    // Resume followed channel -> syncMode returns to "pull_mirror"
    const resumed = await updateDemoFollowedChannelMirror(
      mirrored.channel.id,
      false
    );
    assert.ok(resumed);
    assert.equal(resumed?.bridgeSyncMode, "pull_mirror");
  });

  it("removes a followed channel mirror and prunes orphan blocks while preserving blocks collected into user's own channels", async () => {
    const myBoard = await createDemoChannel({
      title: "My Collected Research",
      visibility: "closed",
    });

    const mirrored = await upsertDemoArenaChannelAndBlocks({
      channel: makeRemoteChannel({
        arenaChannelId: 505002,
        slug: "followed-typography",
        title: "Followed Typography",
      }),
      blocks: [
        makeRemoteBlock({
          arenaBlockId: 606010,
          title: "Collected Type Specimen",
        }),
        makeRemoteBlock({
          arenaBlockId: 606011,
          title: "Uncollected Orphan Block",
        }),
      ],
      syncMode: "pull_mirror",
      myArenaUserId: 12345,
      myArenaSlug: "my-own-handle",
    });

    // Collect the first external block into the user's own channel
    const collected = await connectDemoBridgedBlock({
      block: makeRemoteBlock({
        arenaBlockId: 606010,
        title: "Collected Type Specimen",
      }),
      channelIds: [myBoard.id],
      myArenaUserId: 12345,
      myArenaSlug: "my-own-handle",
    });
    assert.ok(collected.block.id);

    // Verify canonical arena-<id> lookup resolves before removal
    const byPermalink = await getDemoBlockDetail("arena-606010");
    assert.ok(byPermalink);
    assert.equal(byPermalink?.id, collected.block.id);

    // Remove the followed channel mirror
    const removal = await removeDemoFollowedChannelMirror(mirrored.channel.id);
    assert.equal(removal.removed, true);
    assert.equal(removal.removedOrphanBlocks, 1);
    assert.equal(removal.preservedCollectedBlocks, 1);

    // Mirrored channel is gone
    const goneChannel = await getDemoChannelDetail("followed-typography");
    assert.equal(goneChannel, null);

    // Orphan block (606011) is gone
    const orphanAfter = await getDemoBlockDetail("arena-606011");
    assert.equal(orphanAfter, null);

    // Collected block (606010) is STILL intact in user's own channel!
    const preservedAfter = await getDemoBlockDetail(collected.block.id);
    assert.ok(preservedAfter);
    assert.equal(preservedAfter?.title, "Collected Type Specimen");
    assert.equal(
      preservedAfter?.connections.some((c) => c.channelId === myBoard.id),
      true
    );

    // Sync stats no longer list the removed followed channel
    const syncState = await getDemoSyncStatsAndChannels();
    assert.equal(
      syncState.followedChannels.some((c) => c.id === mirrored.channel.id),
      false
    );
  });

  it("enforces route auth/ownership on PATCH & DELETE /api/sync/followed/[id] and resolves GET /api/blocks/arena-[id]", async () => {
    const mirrored = await upsertDemoArenaChannelAndBlocks({
      channel: makeRemoteChannel({
        arenaChannelId: 505003,
        slug: "route-followed-test",
        title: "Route Followed Test",
      }),
      blocks: [
        makeRemoteBlock({
          arenaBlockId: 606099,
          title: "Permalink Route Block",
        }),
      ],
      syncMode: "pull_mirror",
      myArenaUserId: 12345,
      myArenaSlug: "my-own-handle",
    });

    // GET /api/blocks/arena-606099 resolves the local mirrored block cleanly
    const getBlockRes = await getBlockRoute(
      new NextRequest("http://localhost:3000/api/blocks/arena-606099"),
      { params: Promise.resolve({ id: "arena-606099" }) }
    );
    assert.equal(getBlockRes.status, 200);
    const getBlockJson = (await getBlockRes.json()) as {
      block?: BlockDetail;
    };
    assert.equal(getBlockJson.block?.arenaBlockId, 606099);

    // PATCH /api/sync/followed/[id] rejects cross-origin requests
    const badOriginRes = await patchFollowedRoute(
      new NextRequest(
        `http://localhost:3000/api/sync/followed/${mirrored.channel.id}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            origin: "https://evil.example",
          },
          body: JSON.stringify({ paused: true }),
        }
      ),
      { params: Promise.resolve({ id: mirrored.channel.id }) }
    );
    assert.equal(badOriginRes.status, 403);

    // PATCH /api/sync/followed/[id] pauses in demo mode when same-origin
    const patchRes = await patchFollowedRoute(
      new NextRequest(
        `http://localhost:3000/api/sync/followed/${mirrored.channel.id}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            origin: "http://localhost:3000",
          },
          body: JSON.stringify({ paused: true }),
        }
      ),
      { params: Promise.resolve({ id: mirrored.channel.id }) }
    );
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as {
      paused?: boolean;
      channel?: { bridgeSyncMode?: string };
    };
    assert.equal(patchJson.paused, true);
    assert.equal(patchJson.channel?.bridgeSyncMode, "none");

    // DELETE /api/sync/followed/[id] drops the mirrored channel
    const deleteRes = await deleteFollowedRoute(
      new NextRequest(
        `http://localhost:3000/api/sync/followed/${mirrored.channel.id}`,
        {
          method: "DELETE",
          headers: { origin: "http://localhost:3000" },
        }
      ),
      { params: Promise.resolve({ id: mirrored.channel.id }) }
    );
    assert.equal(deleteRes.status, 200);
    const deleteJson = (await deleteRes.json()) as {
      removed?: boolean;
      removedOrphanBlocks?: number;
    };
    assert.equal(deleteJson.removed, true);
    assert.equal(deleteJson.removedOrphanBlocks, 1);
  });
});

describe("Pass 19 — Unified Hub Routing Hygiene", () => {
  it("contains zero /settings/sync references in UI components and redirects /settings/sync to /settings#autopilot", async () => {
    const componentsDir = path.join(process.cwd(), "src", "components");
    const files = await fs.readdir(componentsDir);
    for (const file of files) {
      if (!file.endsWith(".tsx") && !file.endsWith(".ts")) continue;
      const content = await fs.readFile(path.join(componentsDir, file), "utf8");
      assert.equal(
        content.includes("/settings/sync"),
        false,
        `Found stale /settings/sync reference in src/components/${file}`
      );
    }

    const redirectPage = await fs.readFile(
      path.join(process.cwd(), "src", "app", "settings", "sync", "page.tsx"),
      "utf8"
    );
    assert.equal(redirectPage.includes('redirect("/settings#autopilot")'), true);
  });
});
