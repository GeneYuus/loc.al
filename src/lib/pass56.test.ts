import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sanitizeServerError } from "./api-helpers";
import {
  createDemoBlock,
  createDemoChannel,
  createDemoConnection,
  getDemoChannelDetail,
  getDemoProfile,
  listDemoBlocks,
  listDemoChannels,
  resetDemoStoreCacheForTests,
} from "./demo-store";
import { mergeUnifiedFeedItems } from "./unified-feed";
import type {
  ArenaFeedActivityItem,
  BlockSummary,
  BridgeRemoteBlockPreview,
  FeedGroupItem,
} from "./types";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function makeLocalBlock(
  id: string,
  arenaBlockId: number | null,
  title = "Film screenshot"
): BlockSummary {
  return {
    id,
    authorId: "author-1",
    authorUsername: "pawel-glazkow",
    authorFullName: "Pawel Glazkow",
    type: "Image",
    origin: "arena_bridged",
    title,
    descriptionMd: null,
    contentMd: null,
    sourceUrl: null,
    embedHtml: null,
    altText: null,
    localFilePath: "/api/media/local.webp",
    thumbFilePath: "/api/media/thumb.webp",
    mimeType: "image/webp",
    fileSizeBytes: 12000,
    width: 1200,
    height: 800,
    linkedChannelId: null,
    linkedChannel: null,
    arenaBlockId,
    arenaSourceUrl: null,
    localAddedAt: "2026-12-21T16:40:00.000Z",
    createdAt: "2026-12-21T16:40:00.000Z",
    updatedAt: "2026-12-21T16:40:00.000Z",
    connectionCount: 1,
    commentCount: 0,
  };
}

function makeRemoteBlock(
  arenaBlockId: number,
  title = "Film screenshot"
): BridgeRemoteBlockPreview {
  return {
    arenaBlockId,
    type: "Image",
    rawArenaType: "Image",
    title,
    descriptionMd: null,
    contentMd: null,
    sourceUrl: null,
    embedHtml: null,
    previewImageUrl: "https://images.are.na/test.jpg",
    thumbnailUrl: "https://images.are.na/test-thumb.jpg",
    imageContentType: "image/jpeg",
    attachmentUrl: null,
    attachmentFilename: null,
    attachmentContentType: null,
    attachmentFileSize: null,
    authorName: "Pawel Glazkow",
    authorSlug: "pawel-glazkow",
    arenaUrl: `https://www.are.na/block/${arenaBlockId}`,
    state: "available",
    position: 1,
    pinned: false,
    updatedAt: "2026-12-21T16:40:00.000Z",
  };
}

function makeArenaActivity(
  id: number,
  arenaBlockId: number,
  createdAt: string,
  channelId = 777,
  ownerSlug = "pawel-glazkow",
  slug = "3-random-film-screenshots"
): ArenaFeedActivityItem {
  return {
    id,
    kind: "connected",
    actionLabel: "connected to",
    createdAt,
    actor: {
      id: 99,
      name: "Pawel Glazkow",
      slug: ownerSlug,
      avatarUrl: null,
      initials: "PG",
    },
    targetChannel: {
      arenaChannelId: channelId,
      slug,
      title: "3 random film screenshots",
      visibility: "closed",
      descriptionMd: null,
      ownerName: "Pawel Glazkow",
      ownerSlug,
      blockCount: 42,
      totalContents: 42,
      updatedAt: createdAt,
      arenaUrl: `https://www.are.na/${ownerSlug}/${slug}`,
    },
    parentChannel: null,
    block: makeRemoteBlock(arenaBlockId),
    commentBody: null,
    subjectLabel: "Film screenshot",
    arenaUrl: `https://www.are.na/block/${arenaBlockId}`,
  };
}

describe("Pass 56 — Search Empty-Query Fix, Mirrored Attribution, Feed Deduplication & Refresh Responsiveness", () => {
  it("never puts a literal numeric 0 column ordinal into PostgreSQL ORDER BY in /api/search", () => {
    const searchRoute = readSrc("src/app/api/search/route.ts");
    assert.ok(
      !searchRoute.includes("sql<number>`0`"),
      "Search route must not use sql<number>`0` which PostgreSQL rejects as ORDER BY position 0"
    );
    assert.match(
      searchRoute,
      /\.orderBy\(\s*\.\.\.\(channelRankSql\s*\?\s*\[desc\(channelRankSql\),\s*desc\(channels\.updatedAt\)\]\s*:\s*\[desc\(channels\.updatedAt\)\]\)/
    );
    assert.match(
      searchRoute,
      /\.orderBy\(\s*\.\.\.\(blockRankSql\s*\?\s*\[desc\(blockRankSql\),\s*desc\(blocks\.createdAt\)\]\s*:\s*\[desc\(blocks\.createdAt\)\]\)/
    );
    assert.match(
      searchRoute,
      /\.orderBy\(\s*\.\.\.\(commentRankSql\s*\?\s*\[desc\(commentRankSql\),\s*desc\(comments\.createdAt\)\]\s*:\s*\[desc\(comments\.createdAt\)\]\)/
    );
  });

  it("redacts raw Drizzle 'Failed query:' SQL errors in sanitizeServerError instead of leaking queries to the UI", () => {
    const rawSqlErr = new Error(
      'Failed query: select "channels"."id", 0 from "channels" where "visibility" <> $1 order by 0 desc params: private,abc-123'
    );
    const prevError = console.error;
    console.error = () => {};
    try {
      const sanitized = sanitizeServerError(rawSqlErr);
      assert.equal(sanitized.status, 500);
      assert.equal(sanitized.isDbUnavailable, false);
      assert.ok(
        !sanitized.message.includes("Failed query"),
        "Sanitized error must not leak raw SQL query text"
      );
      assert.ok(
        !sanitized.message.includes("params:"),
        "Sanitized error must not leak query parameters"
      );
    } finally {
      console.error = prevError;
    }
  });

  it("attributes mirrored external channel connections to the remote Are.na connector or external channel owner and repairs historical rows at startup", () => {
    const syncEngine = readSrc("src/lib/sync-engine.ts");
    const bridgeCore = readSrc("src/lib/arena-bridge-core.ts");
    const migrate = readSrc("src/db/migrate.ts");

    assert.match(
      syncEngine,
      /remoteBlock\.connection\?\.connected_by/,
      "sync-engine must inspect remoteBlock.connection?.connected_by when pulling remote blocks"
    );
    assert.match(
      syncEngine,
      /connectedById,/,
      "sync-engine must persist resolved connectedById rather than blindly stamping actorUserId"
    );
    assert.match(
      bridgeCore,
      /connection\?\.connected_by/,
      "arena-bridge-core must resolve remote connector when mirroring external channel connections"
    );
    assert.match(
      bridgeCore,
      /connectedById:\s*(?:fast|full)ConnectionActorId/,
      "arena-bridge-core must write resolved fast/fullConnectionActorId onto mirrored connections"
    );
    assert.match(
      migrate,
      /UPDATE connections AS c\s+SET connected_by_id = ch\.owner_id/i,
      "migrate.ts must include idempotent startup SQL to repair historical misattributed mirrored connections"
    );
  });

  it("deduplicates overlapping mirrored local Feed groups against live Are.na Feed activities when viewing All", () => {
    const localGroup: FeedGroupItem = {
      id: "ch-1:conn-1",
      actorUsername: "pawel-glazkow",
      actorFullName: "Pawel Glazkow",
      latestConnectedAt: "2026-12-21T16:40:00.000Z",
      connectedCount: 1,
      channel: {
        id: "ch-1",
        slug: "3-random-film-screenshots",
        title: "3 random film screenshots",
        visibility: "closed",
        ownerUsername: "pawel-glazkow",
        blockCount: 42,
        arenaChannelId: 777,
        isOwnChannel: false,
      },
      blocks: [makeLocalBlock("blk-local-1", 55501)],
    };

    // Case 1: Exact duplicate block in same mirrored channel -> live Arena entry dropped
    const exactDupArena = [
      makeArenaActivity(1001, 55501, "2026-12-21T16:41:00.000Z", 777),
    ];
    const mergedExact = mergeUnifiedFeedItems([localGroup], exactDupArena, "all");
    assert.equal(mergedExact.length, 1);
    assert.equal(mergedExact[0].source, "local");

    // Case 2: Partial overlap (2 remote blocks in burst, 1 already mirrored locally) -> keep only the unmirrored block
    const partialOverlapArena = [
      makeArenaActivity(2002, 55502, "2026-12-21T16:42:00.000Z", 777),
      makeArenaActivity(2001, 55501, "2026-12-21T16:41:00.000Z", 777),
    ];
    const mergedPartial = mergeUnifiedFeedItems(
      [localGroup],
      partialOverlapArena,
      "all"
    );
    assert.equal(mergedPartial.length, 2);
    const arenaEntry = mergedPartial.find((e) => e.source === "arena");
    assert.ok(arenaEntry && arenaEntry.source === "arena");
    assert.equal(arenaEntry.arenaGroup.blocks.length, 1);
    assert.equal(arenaEntry.arenaGroup.blocks[0].arenaBlockId, 55502);
    assert.equal(arenaEntry.arenaGroup.connectedCount, 1);

    // Case 3: Arena-only filter preserves live Arena entry without local deduplication
    const arenaOnly = mergeUnifiedFeedItems([localGroup], exactDupArena, "arena");
    assert.equal(arenaOnly.length, 1);
    assert.equal(arenaOnly[0].source, "arena");
  });

  it("defers discovery caching after flushing /api/arena/feed and avoids eager Feed popover portals or /api/channels blocking on refresh", () => {
    const arenaFeedRoute = readSrc("src/app/api/arena/feed/route.ts");
    const homeWorkspace = readSrc("src/components/HomeWorkspace.tsx");

    assert.match(
      arenaFeedRoute,
      /import\s*\{[^}]*\bafter\b[^}]*\}\s*from\s*["']next\/server["']/,
      "/api/arena/feed must schedule discovery caching via Next.js after() rather than blocking the HTTP response"
    );
    assert.match(
      arenaFeedRoute,
      /scheduleAfterResponse\(/,
      "/api/arena/feed must offload cacheViewedArenaBlocks into scheduleAfterResponse"
    );
    assert.match(
      homeWorkspace,
      /\{\(connectOpen \|\| popoverMounted\) && \(\s*<ConnectPopover/,
      "FeedLocalBlockCard must lazily mount ConnectPopover on first interaction"
    );
    assert.match(
      homeWorkspace,
      /\{\(isConnectOpen \|\| popoverMounted\) && \(\s*<BridgeConnectPopover/,
      "FeedArenaBlockCard must lazily mount BridgeConnectPopover on first interaction"
    );
    assert.ok(
      !homeWorkspace.includes("Promise.all([\n      fetchRouteSWR<HomeFeedFetchPayload>"),
      "HomeWorkspace must not block initial Feed paint behind Promise.all with /api/channels"
    );
  });
});

async function withTempDemoDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const prevDemoDir = process.env.DEMO_DATA_DIR;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-pass56-sort-"));
  process.env.DEMO_DATA_DIR = tempDir;
  resetDemoStoreCacheForTests();
  try {
    return await fn(tempDir);
  } finally {
    resetDemoStoreCacheForTests();
    if (prevDemoDir === undefined) {
      delete process.env.DEMO_DATA_DIR;
    } else {
      process.env.DEMO_DATA_DIR = prevDemoDir;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

describe("Pass 56 — Server-Side Global Sorting & Pagination Integrity", () => {
  it("globally sorts large channels (>50 blocks) before page-1 slicing across all 7 sort fields and keeps pinned-first only in manual mode", async () => {
    await withTempDemoDir(async (tempDir) => {
      const ch = await createDemoChannel({
        title: "Sort Verification Channel",
        visibility: "closed",
      });
      const aux1 = await createDemoChannel({ title: "Aux Alpha", visibility: "open" });
      const aux2 = await createDemoChannel({ title: "Aux Beta", visibility: "open" });

      const createdBlockIds: string[] = [];
      for (let i = 0; i < 54; i++) {
        const title =
          i === 53
            ? "AAA-First-Title"
            : i === 2
              ? "ZZZ-Last-Title"
              : `Block ${String(i).padStart(3, "0")}`;
        const created = await createDemoBlock({
          type: i === 51 ? "Link" : "Text",
          title,
          contentMd: i === 51 ? null : `Content for item ${i}`,
          sourceUrl: i === 51 ? "https://example.com/item-51" : null,
          channelId: ch.id,
        });
        createdBlockIds.push(created.block.id);
      }

      // Connect block #50 to two extra channels so it has the highest connectionCount (3)
      const highConnBlockId = createdBlockIds[50];
      await createDemoConnection({ blockId: highConnBlockId, channelId: aux1.id });
      await createDemoConnection({ blockId: highConnBlockId, channelId: aux2.id });

      // Mutate store.json timestamps, pin flag, and origin directly to verify deterministic global sort order
      const storePath = path.join(tempDir, "store.json");
      const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
        blocks: Array<{
          id: string;
          createdAt: string;
          updatedAt: string;
          origin: string;
        }>;
        connections: Array<{
          channelId: string;
          blockId: string;
          position: number;
          isPinned: boolean;
          connectedAt: string;
        }>;
      };

      const baseMs = Date.parse("2025-01-01T00:00:00.000Z");
      const blockIndexById = new Map(createdBlockIds.map((id, idx) => [id, idx]));
      for (const b of raw.blocks) {
        const idx = blockIndexById.get(b.id);
        if (idx === undefined) continue;
        // idx 0 is newest; idx 53 is oldest (so oldest sits past page-1 boundary 48 in default newest/manual order)
        const ts = new Date(baseMs + (60 - idx) * 60_000).toISOString();
        b.createdAt = ts;
        b.updatedAt = ts;
        if (idx === 52) {
          b.origin = "arena_bridged";
        }
      }

      const pinnedBlockId = createdBlockIds[25];
      for (const c of raw.connections) {
        if (c.channelId !== ch.id) continue;
        const idx = blockIndexById.get(c.blockId);
        if (idx === undefined) continue;
        c.position = (idx + 1) * 1000;
        c.connectedAt = new Date(baseMs + (60 - idx) * 60_000).toISOString();
        c.isPinned = c.blockId === pinnedBlockId;
      }
      fs.writeFileSync(storePath, JSON.stringify(raw), "utf8");
      resetDemoStoreCacheForTests();

      // 1. manual: pinned block comes first, then position ascending
      const manual = await getDemoChannelDetail(ch.slug, "manual");
      assert.ok(manual);
      assert.equal(manual.connections.length, 54);
      assert.equal(manual.connections[0].blockId, pinnedBlockId);
      assert.equal(manual.connections[1].blockId, createdBlockIds[0]);

      // 2. oldest: strict global oldest (idx 53, beyond page 1 of 48) surfaces at index 0, NOT pinned block
      const oldest = await getDemoChannelDetail(ch.slug, "oldest");
      assert.ok(oldest);
      assert.equal(oldest.connections[0].blockId, createdBlockIds[53]);
      assert.notEqual(oldest.connections[0].blockId, pinnedBlockId);

      // 3. newest: strict global newest (idx 0) surfaces at index 0, NOT pinned block
      const newest = await getDemoChannelDetail(ch.slug, "newest");
      assert.ok(newest);
      assert.equal(newest.connections[0].blockId, createdBlockIds[0]);

      // 4. title asc & desc: AAA-First-Title (idx 53) surfaces on page 1 asc; ZZZ-Last-Title on desc
      const titleAsc = await getDemoChannelDetail(ch.slug, "title", "asc");
      assert.ok(titleAsc);
      assert.equal(titleAsc.connections[0].block.title, "AAA-First-Title");

      const titleDesc = await getDemoChannelDetail(ch.slug, "title", "desc");
      assert.ok(titleDesc);
      assert.equal(titleDesc.connections[0].block.title, "ZZZ-Last-Title");

      // 5. type asc: "link" sorts before "text" -> idx 51 surfaces at index 0
      const typeAsc = await getDemoChannelDetail(ch.slug, "type", "asc");
      assert.ok(typeAsc);
      assert.equal(typeAsc.connections[0].block.type, "Link");
      assert.equal(typeAsc.connections[0].blockId, createdBlockIds[51]);

      // 6. origin asc: "arena_bridged" sorts before "local" -> idx 52 surfaces at index 0
      const originAsc = await getDemoChannelDetail(ch.slug, "origin", "asc");
      assert.ok(originAsc);
      assert.equal(originAsc.connections[0].block.origin, "arena_bridged");
      assert.equal(originAsc.connections[0].blockId, createdBlockIds[52]);

      // 7. connections desc: highConnBlockId (idx 50, 3 connections) surfaces at index 0
      const connDesc = await getDemoChannelDetail(ch.slug, "connections", "desc");
      assert.ok(connDesc);
      assert.equal(connDesc.connections[0].blockId, highConnBlockId);
      assert.equal(connDesc.connections[0].block.connectionCount, 3);
    });
  });

  it("globally sorts and paginates Profile blocks and collectedBlocks before slicing with true totals", async () => {
    await withTempDemoDir(async (tempDir) => {
      const ch1 = await createDemoChannel({ title: "Channel One", visibility: "open" });
      const ch2 = await createDemoChannel({ title: "Channel Two", visibility: "open" });

      const authoredIds: string[] = [];
      for (let i = 0; i < 52; i++) {
        const created = await createDemoBlock({
          type: "Text",
          title: i === 51 ? "000-Earliest-Alpha" : `Note ${String(i).padStart(3, "0")}`,
          contentMd: `Body ${i}`,
          channelId: ch1.id,
        });
        authoredIds.push(created.block.id);
      }

      // Give authored block #50 an extra connection so it ranks #1 for sort=connections
      const mostConnectedAuthoredId = authoredIds[50];
      await createDemoConnection({ blockId: mostConnectedAuthoredId, channelId: ch2.id });

      // Inject an external user + 2 collected blocks (one connected to both channels to verify dedup)
      const storePath = path.join(tempDir, "store.json");
      const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
        user: { id: string; username: string };
        remoteUsers?: Array<Record<string, unknown>>;
        blocks: Array<Record<string, unknown>>;
        connections: Array<Record<string, unknown>>;
      };
      const extUserId = "ext-user-pass56";
      raw.remoteUsers = raw.remoteUsers ?? [];
      raw.remoteUsers.push({
        id: extUserId,
        username: "external-curator",
        fullName: "External Curator",
        avatarPath: null,
        isLocalOwner: false,
        role: "member",
        createdAt: "2024-01-01T00:00:00.000Z",
      });
      raw.blocks.push(
        {
          id: "ext-blk-alpha",
          authorId: extUserId,
          authorUsername: "external-curator",
          authorFullName: "External Curator",
          type: "Text",
          origin: "arena_bridged",
          title: "000-Collected-Alpha",
          descriptionMd: null,
          contentMd: "Collected alpha",
          sourceUrl: null,
          embedHtml: null,
          altText: null,
          localFilePath: null,
          thumbFilePath: null,
          mimeType: null,
          fileSizeBytes: null,
          width: null,
          height: null,
          linkedChannelId: null,
          arenaBlockId: 90001,
          arenaSourceUrl: null,
          createdAt: "2024-01-02T00:00:00.000Z",
          updatedAt: "2024-01-02T00:00:00.000Z",
        },
        {
          id: "ext-blk-recent",
          authorId: extUserId,
          authorUsername: "external-curator",
          authorFullName: "External Curator",
          type: "Text",
          origin: "arena_bridged",
          title: "ZZZ-Collected-Recent",
          descriptionMd: null,
          contentMd: "Collected recent",
          sourceUrl: null,
          embedHtml: null,
          altText: null,
          localFilePath: null,
          thumbFilePath: null,
          mimeType: null,
          fileSizeBytes: null,
          width: null,
          height: null,
          linkedChannelId: null,
          arenaBlockId: 90002,
          arenaSourceUrl: null,
          createdAt: "2026-06-01T00:00:00.000Z",
          updatedAt: "2026-06-01T00:00:00.000Z",
        }
      );
      // Connect ext-blk-alpha to BOTH ch1 and ch2 (2 connections, must dedupe to 1 collected row)
      raw.connections.push(
        {
          id: "conn-ext-1",
          channelId: ch1.id,
          blockId: "ext-blk-alpha",
          connectedById: raw.user.id,
          position: 90000,
          isPinned: false,
          connectedAt: "2025-02-01T00:00:00.000Z",
        },
        {
          id: "conn-ext-2",
          channelId: ch2.id,
          blockId: "ext-blk-alpha",
          connectedById: raw.user.id,
          position: 90001,
          isPinned: false,
          connectedAt: "2025-03-01T00:00:00.000Z",
        },
        {
          id: "conn-ext-3",
          channelId: ch1.id,
          blockId: "ext-blk-recent",
          connectedById: raw.user.id,
          position: 90002,
          isPinned: false,
          connectedAt: "2026-06-02T00:00:00.000Z",
        }
      );
      fs.writeFileSync(storePath, JSON.stringify(raw), "utf8");
      resetDemoStoreCacheForTests();

      // Alpha sort page 1 (per=24): 000-Earliest-Alpha surfaces at index 0, true count preserved
      const page1Alpha = await getDemoProfile(raw.user.username, "alpha", {
        blocksPage: 1,
        blocksPer: 24,
      });
      assert.ok(page1Alpha);
      assert.equal(page1Alpha.blocks.length, 24);
      assert.ok(page1Alpha.counts.blocks >= 52);
      assert.equal(page1Alpha.blocks[0].title, "000-Earliest-Alpha");
      assert.equal(page1Alpha.counts.collectedBlocks, 2);
      assert.equal(page1Alpha.collectedBlocks?.[0]?.id, "ext-blk-alpha");

      // Page 2 returns non-overlapping subsequent slice
      const page2Alpha = await getDemoProfile(raw.user.username, "alpha", {
        blocksPage: 2,
        blocksPer: 24,
      });
      assert.ok(page2Alpha);
      assert.equal(page2Alpha.blocks.length, 24);
      const p1Ids = new Set(page1Alpha.blocks.map((b) => b.id));
      for (const blk of page2Alpha.blocks) {
        assert.ok(!p1Ids.has(blk.id), "Profile page 2 must not overlap page 1");
      }

      // Connections sort: mostConnectedAuthoredId & ext-blk-alpha (2 conns) rank #1 on page 1
      const page1Conn = await getDemoProfile(raw.user.username, "connections", {
        blocksPage: 1,
        blocksPer: 24,
      });
      assert.ok(page1Conn);
      assert.equal(page1Conn.blocks[0].id, mostConnectedAuthoredId);
      assert.equal(page1Conn.collectedBlocks?.[0]?.id, "ext-blk-alpha");
    });
  });

  it("filters listDemoBlocks by q across the full dataset before slicing and honors server sort modes in listDemoBlocks & listDemoChannels", async () => {
    await withTempDemoDir(async (tempDir) => {
      const chZ = await createDemoChannel({ title: "Zebra Archive", visibility: "open" });
      const chA = await createDemoChannel({ title: "Alpha Archive", visibility: "open" });

      let needleBlockId = "";
      for (let i = 0; i < 105; i++) {
        const created = await createDemoBlock({
          type: "Text",
          title:
            i === 104
              ? "000-Needle-Beyond-100"
              : `Vault Item ${String(i).padStart(3, "0")}`,
          contentMd: i === 104 ? "deep-archive-needle-token" : `Item ${i}`,
          channelId: chZ.id,
        });
        if (i === 104) needleBlockId = created.block.id;
      }

      // Make needleBlockId strictly oldest so it sits beyond offset 100 in default newest order
      const storePath = path.join(tempDir, "store.json");
      const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
        blocks: Array<{ id: string; createdAt: string; updatedAt: string }>;
      };
      for (const b of raw.blocks) {
        if (b.id === needleBlockId) {
          b.createdAt = "2020-01-01T00:00:00.000Z";
          b.updatedAt = "2020-01-01T00:00:00.000Z";
        }
      }
      fs.writeFileSync(storePath, JSON.stringify(raw), "utf8");
      resetDemoStoreCacheForTests();

      // Search q must match beyond the first 100 blocks before slicing
      const searchResult = await listDemoBlocks({
        q: "deep-archive-needle-token",
        limit: 24,
        offset: 0,
        sort: "newest",
      });
      assert.equal(searchResult.total, 1);
      assert.equal(searchResult.blocks.length, 1);
      assert.equal(searchResult.blocks[0].id, needleBlockId);

      // sort=oldest surfaces the 2020 block on page 1 (limit 24)
      const oldestPage1 = await listDemoBlocks({
        limit: 24,
        offset: 0,
        sort: "oldest",
      });
      assert.equal(oldestPage1.blocks[0].id, needleBlockId);

      // sort=alpha surfaces 000-Needle-Beyond-100 on page 1
      const alphaPage1 = await listDemoBlocks({
        limit: 24,
        offset: 0,
        sort: "alpha",
      });
      assert.equal(alphaPage1.blocks[0].id, needleBlockId);

      // listDemoChannels respects alpha and connections sorts
      const alphaChannels = await listDemoChannels({ sort: "alpha" });
      const idxAlpha = alphaChannels.channels.findIndex((c) => c.id === chA.id);
      const idxZebra = alphaChannels.channels.findIndex((c) => c.id === chZ.id);
      assert.ok(idxAlpha >= 0 && idxZebra >= 0 && idxAlpha < idxZebra);

      const connChannels = await listDemoChannels({ sort: "connections" });
      assert.equal(connChannels.channels[0].id, chZ.id);
    });
  });

  it("enforces server-first sorting invariants across Channel, Profile, Vault, and Discovery routes and UI workspaces", () => {
    const channelApi = readSrc("src/app/api/channels/[slug]/route.ts");
    const channelWorkspace = readSrc("src/components/ChannelWorkspace.tsx");
    const channelTable = readSrc("src/components/ChannelTableView.tsx");
    const profileApi = readSrc("src/app/api/users/[username]/route.ts");
    const profileWorkspace = readSrc("src/components/ProfileWorkspace.tsx");
    const blocksApi = readSrc("src/app/api/blocks/route.ts");
    const channelsApi = readSrc("src/app/api/channels/route.ts");
    const offlineVault = readSrc("src/components/OfflineVaultWorkspace.tsx");
    const discoveryApi = readSrc("src/app/api/feed/discovery/route.ts");
    const discoveryPanel = readSrc("src/components/DiscoveryFeedPanel.tsx");

    // 1. Channel API + Workspace + TableView
    assert.match(channelApi, /function parseChannelSort/);
    assert.match(channelApi, /\.orderBy\(\.\.\.orderByClauses\)/);
    assert.match(channelApi, /baseConnQuery\.limit\(per\)\.offset/);
    assert.match(
      channelWorkspace,
      /sort=\$\{effectiveSort\}&dir=\$\{effectiveDir\}/,
      "ChannelWorkspace must include sort and dir in server requests and cacheKey"
    );
    assert.ok(
      !/\.sort\s*\(/.test(channelWorkspace),
      "ChannelWorkspace must never client-side .sort() connections"
    );
    assert.ok(
      !/\.sort\s*\(/.test(channelTable),
      "ChannelTableView must never client-side .sort() connections"
    );

    // 2. Profile API + Workspace
    assert.match(profileApi, /collectedSubquery/);
    assert.match(profileApi, /\.orderBy\(\.\.\.blockOrder\)\s*\.limit\(blocksPer\)\s*\.offset\(blocksOffset\)/);
    assert.ok(
      !profileApi.includes("hydratedBlocks.sort("),
      "Profile API must sort authored blocks in SQL before LIMIT, never JS-sorting hydratedBlocks"
    );
    assert.match(profileWorkspace, /blocksPage:/);
    assert.match(profileWorkspace, /handleLoadMoreBlocks/);
    assert.match(profileWorkspace, /handleLoadMoreCollected/);

    // 3. Blocks API + Channels API + Offline Vault
    assert.match(blocksApi, /function parseBlockListSort/);
    assert.match(blocksApi, /\.orderBy\(\.\.\.orderByCols\)\s*\.limit\(limit\)\s*\.offset\(offset\)/);
    assert.match(channelsApi, /function parseChannelListSort/);
    assert.ok(
      !offlineVault.includes('"/api/blocks?limit=100"'),
      "OfflineVaultWorkspace must paginate /api/blocks instead of hardcoding limit=100"
    );
    assert.match(offlineVault, /offset=0&sort=newest/);

    // 4. Discovery API + Panel
    assert.match(discoveryApi, /connectedVaultRows/);
    assert.match(discoveryApi, /connectedEphemeralRows/);
    assert.ok(
      !discoveryPanel.includes("deterministicShuffle(combined"),
      "DiscoveryFeedPanel must not re-shuffle server-ordered blocks in buildInitialSegment"
    );
    assert.ok(
      !discoveryPanel.includes("combined.sort("),
      "DiscoveryFeedPanel must not re-sort server-ordered blocks in buildInitialSegment"
    );
    assert.match(
      discoveryPanel,
      /sort:\s*apiSort,\s*asOf:\s*String\(activeAsOf\)/,
      "DiscoveryFeedPanel load-more must preserve active apiSort and asOf snapshot"
    );
  });
});

