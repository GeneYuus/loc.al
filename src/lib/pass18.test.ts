import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import {
  canConnectToChannel,
  canMutateOwnedResource,
  computeBlockOwnershipAndCapabilities,
} from "./auth-policy";
import {
  DEMO_OWNER_ID,
  connectDemoBridgedBlock,
  createDemoChannel,
  ensureDemoStoreLoaded,
  getDemoBlockDetail,
  getDemoChannelDetail,
  getDemoDiscoveryFeed,
  getDemoProfile,
  getDemoSyncStatsAndChannels,
  repairDemoSyncedOwnership,
  resetDemoStoreCacheForTests,
  upsertDemoArenaChannelAndBlocks,
} from "./demo-store";
import {
  evaluatePruneSafetyGate,
  executeAutoPrunePlan,
  type PruneCandidateRecord,
} from "./quota-pruner";
import type {
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
} from "./types";
import {
  DELETE as deleteBlockRoute,
  PATCH as patchBlockRoute,
} from "@/app/api/blocks/[id]/route";
import {
  DELETE as deleteChannelRoute,
  PATCH as patchChannelRoute,
} from "@/app/api/channels/[slug]/route";
import {
  DELETE as deleteConnectionRoute,
  POST as postConnectionRoute,
} from "@/app/api/connections/route";
import { GET as getDiscoveryRoute } from "@/app/api/feed/discovery/route";
import { GET as getQuotaRoute } from "@/app/api/sync/quota/route";
import { GET as getUserProfileRoute } from "@/app/api/users/[username]/route";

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
    ownerArenaUserId: null,
    ownerSlug: "remote-user",
    ownerName: "Remote User",
    blockCount: 1,
    totalContents: 1,
    updatedAt: now,
    arenaUrl: `https://www.are.na/remote-user/${overrides.slug}`,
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
    contentMd: "Remote text content",
    sourceUrl: null,
    embedHtml: null,
    thumbnailUrl: null,
    previewImageUrl: null,
    attachmentFilename: null,
    attachmentContentType: null,
    attachmentFileSize: null,
    arenaAuthorId: null,
    authorName: "Remote Author",
    authorSlug: "remote-author",
    state: "available",
    position: 1,
    pinned: false,
    updatedAt: now,
    arenaUrl: `https://www.are.na/block/${overrides.arenaBlockId}`,
    ...overrides,
  };
}

function makePruneCandidate(
  overrides: Partial<PruneCandidateRecord> = {}
): PruneCandidateRecord {
  return {
    connectionId: "conn-1",
    blockId: "block-1",
    blockAuthorId: "user-me",
    channelId: "chan-1",
    channelSlug: "my-board",
    channelTitle: "My Board",
    channelBridgeSyncMode: "bidirectional",
    channelProtectFromPrune: false,
    ownerUsername: "me",
    blockTitle: "Note",
    blockType: "Text",
    blockContentMd: "Local text archive",
    blockSourceUrl: null,
    blockLocalFilePath: null,
    blockLocalVerifiedSha256: null,
    blockArenaBlockId: 8801,
    blockArenaSnapshotJson: { id: 8801, type: "Text", title: "Note" },
    blockProtectFromPrune: false,
    connectionArenaConnectionId: 9901,
    connectionIsPinned: false,
    connectionProtectFromPrune: false,
    connectionLocalVerifiedSha256: null,
    connectedAt: new Date("2025-01-01T00:00:00.000Z"),
    blockHasShieldedOrPinnedPeer: false,
    ...overrides,
  };
}

describe("Pass 18 — Account-Owned Sync, Ownership Repair, Quota Fix & Usability Separation", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    "DATABASE_URL",
    "PGHOST",
    "LOC_AL_DB_PASSWORD",
    "ARENA_DB_PASSWORD",
    "MEDIA_ROOT",
    "DEMO_DATA_DIR",
    "LOCAL_DEMO_MODE",
  ];
  let tempDemoDir = "";

  beforeEach(async () => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    tempDemoDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "loc-al-pass18-test-")
    );
    process.env.DEMO_DATA_DIR = tempDemoDir;
    process.env.LOCAL_DEMO_MODE = "1";
    resetDemoStoreCacheForTests();
  });

  afterEach(async () => {
    resetDemoStoreCacheForTests();
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    if (tempDemoDir) {
      await fs.rm(tempDemoDir, { recursive: true, force: true });
    }
  });

  it("attributes external Are.na channels & blocks to remote users while preserving own synced items", async () => {
    // 1. External followed channel owned by @ada-lovelace
    const extResult = await upsertDemoArenaChannelAndBlocks({
      channel: makeRemoteChannel({
        arenaChannelId: 50001,
        slug: "brutalist-posters",
        title: "Brutalist Posters",
        descriptionMd: "External curated board",
        visibility: "open",
        ownerArenaUserId: 77701,
        ownerSlug: "ada-lovelace",
        ownerName: "Ada Lovelace",
      }),
      blocks: [
        makeRemoteBlock({
          arenaBlockId: 60001,
          title: "Grid Systems Note",
          contentMd: "Swiss typography manifesto",
          arenaAuthorId: 77701,
          authorSlug: "ada-lovelace",
          authorName: "Ada Lovelace",
        }),
      ],
      myArenaUserId: 1001,
      myArenaSlug: "my-arena",
    });

    const extChannel = await getDemoChannelDetail(extResult.channel.slug);
    assert.ok(extChannel);
    assert.notEqual(extChannel.ownerId, DEMO_OWNER_ID);
    assert.equal(extChannel.ownerUsername, "ada-lovelace");
    assert.equal(extChannel.bridgeSyncMode, "pull_mirror");
    assert.equal(extChannel.isOwnChannel, false);

    assert.equal(extChannel.connections.length, 1);
    const extBlock = extChannel.connections[0]!.block;
    assert.notEqual(extBlock.authorId, DEMO_OWNER_ID);
    assert.equal(extBlock.authorUsername, "ada-lovelace");
    assert.equal(extBlock.ownership, "external_arena");
    assert.equal(extBlock.canEdit, false);
    assert.equal(extBlock.canDelete, false);
    assert.equal(extBlock.canShield, false);
    assert.equal(extBlock.canPushToArena, false);

    // 2. My own synced channel containing both my own block and someone else's block
    const ownResult = await upsertDemoArenaChannelAndBlocks({
      channel: makeRemoteChannel({
        arenaChannelId: 50002,
        slug: "my-research",
        title: "My Research",
        visibility: "closed",
        ownerArenaUserId: 1001,
        ownerSlug: "my-arena",
        ownerName: "My Account",
      }),
      blocks: [
        makeRemoteBlock({
          arenaBlockId: 60002,
          title: "My Own Field Note",
          contentMd: "Authored by me on Are.na",
          arenaAuthorId: 1001,
          authorSlug: "my-arena",
          authorName: "My Account",
        }),
        makeRemoteBlock({
          arenaBlockId: 60003,
          title: "Collected External Quote",
          contentMd: "Authored by @grace-hopper on Are.na",
          arenaAuthorId: 77702,
          authorSlug: "grace-hopper",
          authorName: "Grace Hopper",
        }),
      ],
      myArenaUserId: 1001,
      myArenaSlug: "my-arena",
    });

    const ownChannel = await getDemoChannelDetail(ownResult.channel.slug);
    assert.ok(ownChannel);
    assert.equal(ownChannel.ownerId, DEMO_OWNER_ID);
    assert.equal(ownChannel.isOwnChannel, true);

    const ownBlockConn = ownChannel.connections.find(
      (c) => c.block.arenaBlockId === 60002
    );
    const collectedBlockConn = ownChannel.connections.find(
      (c) => c.block.arenaBlockId === 60003
    );
    assert.ok(ownBlockConn);
    assert.ok(collectedBlockConn);

    assert.equal(ownBlockConn.block.authorId, DEMO_OWNER_ID);
    assert.equal(ownBlockConn.block.ownership, "mine");
    assert.equal(ownBlockConn.block.canEdit, true);
    assert.equal(ownBlockConn.block.canDelete, true);
    assert.equal(ownBlockConn.block.canShield, true);

    assert.notEqual(collectedBlockConn.block.authorId, DEMO_OWNER_ID);
    assert.equal(collectedBlockConn.block.authorUsername, "grace-hopper");
    assert.equal(collectedBlockConn.block.ownership, "external_arena");
    assert.equal(collectedBlockConn.block.canEdit, false);
    assert.equal(collectedBlockConn.block.canDelete, false);

    // 3. Bridging another external block into a local channel keeps external attribution
    const localCh = await createDemoChannel({
      title: "Local Moodboard",
      visibility: "closed",
    });
    const bridged = await connectDemoBridgedBlock({
      block: makeRemoteBlock({
        arenaBlockId: 60004,
        title: "Bridged External Block",
        contentMd: "From @dieter-rams",
        arenaAuthorId: 77703,
        authorSlug: "dieter-rams",
        authorName: "Dieter Rams",
      }),
      myArenaUserId: 1001,
      myArenaSlug: "my-arena",
      channelIds: [localCh.id],
    });
    const bridgedDetail = await getDemoBlockDetail(bridged.block.id);
    assert.ok(bridgedDetail);
    assert.notEqual(bridgedDetail.authorId, DEMO_OWNER_ID);
    assert.equal(bridgedDetail.authorUsername, "dieter-rams");
    assert.equal(bridgedDetail.ownership, "external_arena");
    assert.equal(bridgedDetail.canEdit, false);
  });

  it("idempotently repairs already-misattributed external channels and blocks", async () => {
    const store = await ensureDemoStoreLoaded();
    const now = new Date().toISOString();

    // Simulate legacy Pass 16/17 records erroneously saved under DEMO_OWNER_ID
    store.channels.push({
      id: "chan-legacy-misattributed",
      ownerId: DEMO_OWNER_ID,
      ownerUsername: "charles-eames",
      ownerFullName: "Charles Eames",
      ownerArenaUserId: 99101,
      slug: "legacy-external-board",
      title: "Legacy External Board",
      descriptionMd: "Previously saved under local owner",
      visibility: "open",
      arenaChannelId: 80001,
      arenaSlug: "legacy-external-board",
      bridgeSyncMode: "bidirectional",
      lastSyncedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    store.blocks.push({
      id: "block-legacy-misattributed",
      authorId: DEMO_OWNER_ID,
      authorUsername: "charles-eames",
      authorFullName: "Charles Eames",
      arenaAuthorId: 99101,
      type: "Text",
      origin: "arena_bridged",
      title: "Legacy External Block",
      descriptionMd: null,
      contentMd: "Design is a plan for arranging elements",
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
      arenaBlockId: 80002,
      arenaSourceUrl: "https://www.are.na/block/80002",
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: now,
      updatedAt: now,
    });

    const firstRepair = await repairDemoSyncedOwnership();
    assert.equal(firstRepair.channelsRepaired, 1);
    assert.equal(firstRepair.blocksRepaired, 1);
    assert.ok(firstRepair.remoteUsersCreated >= 1);

    const repairedChannel = await getDemoChannelDetail("legacy-external-board");
    assert.ok(repairedChannel);
    assert.notEqual(repairedChannel.ownerId, DEMO_OWNER_ID);
    assert.equal(repairedChannel.ownerUsername, "charles-eames");
    assert.equal(repairedChannel.bridgeSyncMode, "pull_mirror");
    assert.equal(repairedChannel.isOwnChannel, false);

    const repairedBlock = await getDemoBlockDetail("block-legacy-misattributed");
    assert.ok(repairedBlock);
    assert.notEqual(repairedBlock.authorId, DEMO_OWNER_ID);
    assert.equal(repairedBlock.authorUsername, "charles-eames");
    assert.equal(repairedBlock.ownership, "external_arena");
    assert.equal(repairedBlock.canEdit, false);

    // Second invocation must be a pure no-op
    const secondRepair = await repairDemoSyncedOwnership();
    assert.deepEqual(secondRepair, {
      channelsRepaired: 0,
      blocksRepaired: 0,
      remoteUsersCreated: 0,
    });
  });

  it("strictly excludes external Are.na blocks from quota calculation and auto-prune eligibility", async () => {
    // 1. Prune safety gate refuses any block not authored by expectedAuthorId
    const externalCandidate = makePruneCandidate({
      connectionId: "conn-ext",
      blockId: "block-ext",
      blockAuthorId: "remote-user-42",
    });
    const gate = evaluatePruneSafetyGate({
      candidate: externalCandidate,
      autoPruneEnabled: true,
      tokenScope: "write",
      liveDiskSha256: null,
      expectedAuthorId: "user-me",
    });
    assert.equal(gate.eligible, false);
    assert.equal(gate.skipReason, "not_authored_by_user");

    // 2. executeAutoPrunePlan skips external blocks without deleting on Are.na
    const deletedIds: number[] = [];
    const planResult = await executeAutoPrunePlan({
      autoPruneEnabled: true,
      tokenScope: "write",
      expectedAuthorId: "user-me",
      activeOnlineCount: 195,
      pruneHighWater: 185,
      pruneLowWater: 160,
      candidatesOrderedOldestFirst: [externalCandidate],
      verifyDiskSha256: async () => null,
      deleteRemoteConnection: async (id) => {
        deletedIds.push(id);
      },
      recordPrunedConnection: async () => ({ auditLogId: "a-1" }),
    });
    assert.equal(deletedIds.length, 0);
    assert.equal(planResult.prunedCount, 0);
    assert.equal(planResult.skippedItems[0]?.reason, "not_authored_by_user");

    // 3. Demo sync stats & /api/sync/quota exclude external blocks from owned quota count
    await upsertDemoArenaChannelAndBlocks({
      channel: makeRemoteChannel({
        arenaChannelId: 71001,
        slug: "my-own-synced",
        title: "My Own Synced",
        visibility: "closed",
        ownerArenaUserId: 1001,
        ownerSlug: "my-arena",
        ownerName: "Me",
      }),
      blocks: [
        makeRemoteBlock({
          arenaBlockId: 72001,
          title: "My Authored Synced Block",
          contentMd: "Counts toward my quota",
          arenaAuthorId: 1001,
          authorSlug: "my-arena",
          authorName: "Me",
        }),
        makeRemoteBlock({
          arenaBlockId: 72002,
          title: "Someone Else Block Connected Here",
          contentMd: "Must NOT count toward my quota",
          arenaAuthorId: 88801,
          authorSlug: "other-author",
          authorName: "Other Author",
        }),
      ],
      myArenaUserId: 1001,
      myArenaSlug: "my-arena",
    });

    await upsertDemoArenaChannelAndBlocks({
      channel: makeRemoteChannel({
        arenaChannelId: 71002,
        slug: "followed-network-board",
        title: "Followed Network Board",
        visibility: "open",
        ownerArenaUserId: 88801,
        ownerSlug: "other-author",
        ownerName: "Other Author",
      }),
      blocks: [
        makeRemoteBlock({
          arenaBlockId: 72003,
          title: "Followed Channel Block 1",
          contentMd: "External block",
          arenaAuthorId: 88801,
          authorSlug: "other-author",
          authorName: "Other Author",
        }),
      ],
      myArenaUserId: 1001,
      myArenaSlug: "my-arena",
    });

    const syncStats = await getDemoSyncStatsAndChannels();
    assert.equal(syncStats.stats.ownedSyncedBlocks, 1);
    assert.equal(syncStats.stats.externalSyncedBlocks, 2);
    assert.equal(syncStats.stats.followedNetworkChannels, 1);
    assert.ok(
      syncStats.channels.every((c) => c.ownerId === DEMO_OWNER_ID),
      "My Synced Channels must contain only user-owned channels"
    );
    assert.equal(syncStats.followedChannels.length, 1);
    assert.equal(
      syncStats.followedChannels[0]?.ownerUsername,
      "other-author"
    );

    const quotaRes = await getQuotaRoute(
      new NextRequest("http://localhost:3000/api/sync/quota")
    );
    assert.equal(quotaRes.status, 200);
    const quotaJson = (await quotaRes.json()) as {
      activeOnlineLocalCount: number;
      externalSyncedBlockCount: number;
    };
    assert.equal(quotaJson.activeOnlineLocalCount, 1);
    assert.equal(quotaJson.externalSyncedBlockCount, 2);
  });

  it("enforces strict 403 guards against editing/deleting external blocks & channels while allowing connects to own channels", async () => {
    // Unit policy assertions
    assert.equal(
      canMutateOwnedResource("remote-user-1", { id: "me-1" }),
      false
    );
    assert.equal(canMutateOwnedResource("me-1", { id: "me-1" }), true);
    assert.equal(
      canConnectToChannel(
        {
          ownerId: "remote-user-1",
          visibility: "open",
          arenaChannelId: 9090,
        },
        { id: "me-1", role: "admin" }
      ),
      false
    );
    const extCaps = computeBlockOwnershipAndCapabilities({
      authorId: "remote-user-1",
      origin: "arena_bridged",
      arenaBlockId: 555,
      blockType: "Image",
      viewerId: "me-1",
    });
    assert.equal(extCaps.ownership, "external_arena");
    assert.equal(extCaps.canEdit, false);
    assert.equal(extCaps.canDelete, false);
    assert.equal(extCaps.canShield, false);
    assert.equal(extCaps.canPushToArena, false);

    // Route-level 403 checks in Demo Mode
    const extSynced = await upsertDemoArenaChannelAndBlocks({
      channel: makeRemoteChannel({
        arenaChannelId: 91001,
        slug: "external-readonly",
        title: "External Read-Only",
        visibility: "open",
        ownerArenaUserId: 99201,
        ownerSlug: "josef-muller",
        ownerName: "Josef Muller",
      }),
      blocks: [
        makeRemoteBlock({
          arenaBlockId: 92001,
          title: "External Block",
          contentMd: "Cannot be edited locally",
          arenaAuthorId: 99201,
          authorSlug: "josef-muller",
          authorName: "Josef Muller",
        }),
      ],
      myArenaUserId: 1001,
      myArenaSlug: "my-arena",
    });
    const extDetail = await getDemoChannelDetail(extSynced.channel.slug);
    assert.ok(extDetail);
    const extBlockId = extDetail.connections[0]!.blockId;
    const extConnectionId = extDetail.connections[0]!.connectionId;

    // PATCH /api/blocks/[id] -> 403
    const patchBlockRes = await patchBlockRoute(
      new NextRequest(`http://localhost:3000/api/blocks/${extBlockId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Hijacked Title" }),
      }),
      { params: Promise.resolve({ id: extBlockId }) }
    );
    assert.equal(patchBlockRes.status, 403);

    // DELETE /api/blocks/[id] -> 403
    const deleteBlockRes = await deleteBlockRoute(
      new NextRequest(`http://localhost:3000/api/blocks/${extBlockId}`, {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: extBlockId }) }
    );
    assert.equal(deleteBlockRes.status, 403);

    // PATCH /api/channels/[slug] -> 403
    const patchChanRes = await patchChannelRoute(
      new NextRequest(
        `http://localhost:3000/api/channels/${extDetail.slug}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Hijacked Channel" }),
        }
      ),
      { params: Promise.resolve({ slug: extDetail.slug }) }
    );
    assert.equal(patchChanRes.status, 403);

    // DELETE /api/channels/[slug] -> 403
    const deleteChanRes = await deleteChannelRoute(
      new NextRequest(
        `http://localhost:3000/api/channels/${extDetail.slug}`,
        {
          method: "DELETE",
        }
      ),
      { params: Promise.resolve({ slug: extDetail.slug }) }
    );
    assert.equal(deleteChanRes.status, 403);

    // POST /api/connections into external channel -> 403
    const connectExtRes = await postConnectionRoute(
      new NextRequest("http://localhost:3000/api/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelId: extDetail.id,
          blockId: extBlockId,
        }),
      })
    );
    assert.equal(connectExtRes.status, 403);

    // DELETE /api/connections on external channel -> 403
    const disconnectExtRes = await deleteConnectionRoute(
      new NextRequest(
        `http://localhost:3000/api/connections?connectionId=${encodeURIComponent(extConnectionId)}`,
        { method: "DELETE" }
      )
    );
    assert.equal(disconnectExtRes.status, 403);

    // POST & DELETE /api/connections of external block onto YOUR OWN channel -> succeeds!
    const myChannel = await createDemoChannel({
      title: "My Curated Channel",
      visibility: "closed",
    });
    const connectOwnRes = await postConnectionRoute(
      new NextRequest("http://localhost:3000/api/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelId: myChannel.id,
          blockId: extBlockId,
        }),
      })
    );
    assert.equal(connectOwnRes.status, 201);

    const disconnectOwnRes = await deleteConnectionRoute(
      new NextRequest(
        `http://localhost:3000/api/connections?channelId=${encodeURIComponent(myChannel.id)}&blockId=${encodeURIComponent(extBlockId)}`,
        { method: "DELETE" }
      )
    );
    assert.equal(disconnectOwnRes.status, 200);
  });

  it("separates Explore network scope from own blocks and separates Profile My Blocks from Collected", async () => {
    const extSynced = await upsertDemoArenaChannelAndBlocks({
      channel: makeRemoteChannel({
        arenaChannelId: 95001,
        slug: "network-archive",
        title: "Network Archive",
        visibility: "open",
        ownerArenaUserId: 99301,
        ownerSlug: "muriel-cooper",
        ownerName: "Muriel Cooper",
      }),
      blocks: [
        makeRemoteBlock({
          arenaBlockId: 96001,
          title: "Visual Language Workshop",
          contentMd: "External network block",
          arenaAuthorId: 99301,
          authorSlug: "muriel-cooper",
          authorName: "Muriel Cooper",
        }),
      ],
      myArenaUserId: 1001,
      myArenaSlug: "my-arena",
    });
    const extChan = await getDemoChannelDetail(extSynced.channel.slug);
    assert.ok(extChan);
    const extBlockId = extChan.connections[0]!.blockId;

    // Collect the external block into one of our own channels
    const ownChannel = await createDemoChannel({
      title: "My Collected References",
      visibility: "open",
    });
    await postConnectionRoute(
      new NextRequest("http://localhost:3000/api/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelId: ownChannel.id,
          blockId: extBlockId,
        }),
      })
    );

    // 1. Explore defaults to scope=network (excludes local owner's own authored blocks)
    const networkFeed = await getDemoDiscoveryFeed({
      seed: 12345,
      limit: 50,
      scope: "network",
    });
    assert.equal(networkFeed.scope, "network");
    assert.ok(
      networkFeed.items.some((item) => item.localBlockId === extBlockId),
      "Network scope must include external Are.na blocks"
    );
    assert.ok(
      networkFeed.items.every((item) => item.authorSlug !== "local"),
      "Network scope must exclude the viewer's own authored blocks"
    );

    // Via HTTP route: default scope is network; scope=all includes own blocks too
    const defaultRouteRes = await getDiscoveryRoute(
      new NextRequest("http://localhost:3000/api/feed/discovery?seed=12345&limit=50")
    );
    assert.equal(defaultRouteRes.status, 200);
    const defaultRouteJson = (await defaultRouteRes.json()) as {
      scope: string;
      items: Array<{ authorSlug: string | null }>;
    };
    assert.equal(defaultRouteJson.scope, "network");
    assert.ok(
      defaultRouteJson.items.every((item) => item.authorSlug !== "local")
    );

    const allRouteRes = await getDiscoveryRoute(
      new NextRequest(
        "http://localhost:3000/api/feed/discovery?seed=12345&limit=50&scope=all"
      )
    );
    assert.equal(allRouteRes.status, 200);
    const allRouteJson = (await allRouteRes.json()) as {
      scope: string;
      items: Array<{ authorSlug: string | null }>;
    };
    assert.equal(allRouteJson.scope, "all");
    assert.ok(allRouteJson.items.some((item) => item.authorSlug === "local"));

    // 2. Profile /api/users/local separates authored blocks from collected external blocks
    const profileRes = await getUserProfileRoute(
      new NextRequest("http://localhost:3000/api/users/local"),
      { params: Promise.resolve({ username: "local" }) }
    );
    assert.equal(profileRes.status, 200);
    const profileJson = (await profileRes.json()) as {
      blocks: Array<{ id: string; authorId: string }>;
      collectedBlocks: Array<{ id: string; authorId: string; authorUsername: string }>;
      counts: { blocks: number; collectedBlocks?: number };
    };
    assert.ok(
      profileJson.blocks.every((b) => b.authorId === DEMO_OWNER_ID),
      "My Blocks must only contain blocks authored by local"
    );
    assert.ok(
      profileJson.collectedBlocks.some((b) => b.id === extBlockId),
      "Collected tab must contain external blocks connected into local's channels"
    );
    assert.equal(
      profileJson.counts.collectedBlocks,
      profileJson.collectedBlocks.length
    );

    // Remote user profile resolves cleanly too
    const remoteProfile = await getDemoProfile("muriel-cooper");
    assert.ok(remoteProfile);
    assert.equal(remoteProfile.user.username, "muriel-cooper");
    assert.equal(remoteProfile.channels.length, 1);
    assert.equal(remoteProfile.blocks.length, 1);
  });
});
