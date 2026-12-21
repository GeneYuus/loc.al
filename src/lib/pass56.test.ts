import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sanitizeServerError } from "./api-helpers";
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
