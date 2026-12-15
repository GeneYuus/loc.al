import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ArenaV3Client } from "@/lib/arena-v3-client";
import { inspectArenaTarget } from "@/lib/arena-bridge-core";
import {
  resetDemoSyncRunsForTests,
  runDemoArenaSync,
} from "@/lib/demo-arena-sync";
import { connectExistingDemoArenaBlock, listDemoChannels } from "@/lib/demo-store";
import {
  ACTIVE_SYNC_STALE_TTL_MS,
  buildActiveUserSyncJobId,
  buildBlockMirrorJobId,
  buildChannelSyncJobId,
  isActiveSyncRunFresh,
  isBlockSyncUpToDate,
  isChannelSyncUpToDate,
  normalizeChannelSyncLockKey,
} from "@/lib/sync-dedupe";

describe("sync-dedupe pure freshness & lock helpers", () => {
  it("skips unchanged channels and re-fetches only when updated, forceFull, or owner repair", () => {
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: "2026-12-14T10:00:00.000Z",
        localLastSyncedAt: "2026-12-14T10:05:00.000Z",
      }),
      true
    );
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: "2026-12-14T10:05:00.000Z",
        localLastSyncedAt: "2026-12-14T10:05:00.000Z",
      }),
      true
    );
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: "2026-12-14T10:06:00.000Z",
        localLastSyncedAt: "2026-12-14T10:05:00.000Z",
      }),
      false
    );
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: "2026-12-14T10:00:00.000Z",
        localLastSyncedAt: "2026-12-14T10:05:00.000Z",
        forceFull: true,
      }),
      false
    );
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: "2026-12-14T10:00:00.000Z",
        localLastSyncedAt: "2026-12-14T10:05:00.000Z",
        needsOwnerRepair: true,
      }),
      false
    );
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: "2026-12-14T10:00:00.000Z",
        localLastSyncedAt: null,
      }),
      false
    );
  });

  it("gates block reuse on verified local media for Image/Attachment and remote timestamp match", () => {
    // Text block already mirrored, no remote timestamp supplied -> reuse immediately
    assert.equal(
      isBlockSyncUpToDate({
        blockType: "Text",
        hasVerifiedLocalMedia: false,
      }),
      true
    );

    // Image block missing local verified media -> must mirror
    assert.equal(
      isBlockSyncUpToDate({
        blockType: "Image",
        hasVerifiedLocalMedia: false,
        remoteUpdatedAt: "2026-12-14T10:00:00.000Z",
        localSnapshotUpdatedAt: "2026-12-14T10:00:00.000Z",
      }),
      false
    );

    // Image block with verified local media & matching timestamp -> reuse (0 CDN/API calls)
    assert.equal(
      isBlockSyncUpToDate({
        blockType: "Image",
        hasVerifiedLocalMedia: true,
        remoteUpdatedAt: "2026-12-14T10:00:00.000Z",
        localSnapshotUpdatedAt: "2026-12-14T10:00:00.000Z",
      }),
      true
    );

    // Remote block was edited after local snapshot -> refresh
    assert.equal(
      isBlockSyncUpToDate({
        blockType: "Image",
        hasVerifiedLocalMedia: true,
        remoteUpdatedAt: "2026-12-14T11:00:00.000Z",
        localSnapshotUpdatedAt: "2026-12-14T10:00:00.000Z",
      }),
      false
    );

    // Explicit forceRefresh bypasses cache
    assert.equal(
      isBlockSyncUpToDate({
        blockType: "Image",
        hasVerifiedLocalMedia: true,
        remoteUpdatedAt: "2026-12-14T10:00:00.000Z",
        localSnapshotUpdatedAt: "2026-12-14T10:00:00.000Z",
        forceRefresh: true,
      }),
      false
    );
  });

  it("detects fresh vs stale active sync runs and normalizes deterministic lock keys", () => {
    const now = new Date("2026-12-14T12:00:00.000Z");
    assert.equal(
      isActiveSyncRunFresh(new Date(now.getTime() - 60_000), now),
      true
    );
    assert.equal(
      isActiveSyncRunFresh(
        new Date(now.getTime() - ACTIVE_SYNC_STALE_TTL_MS - 1_000),
        now
      ),
      false
    );

    assert.equal(
      normalizeChannelSyncLockKey("https://www.are.na/charles/visual-archive?page=2"),
      "visual-archive"
    );
    assert.equal(
      buildChannelSyncJobId("https://are.na/user/My-Board"),
      buildChannelSyncJobId("my-board")
    );
    assert.equal(buildActiveUserSyncJobId("user-1"), "active-sync-user-1");
    assert.equal(buildBlockMirrorJobId(42123), "bridge-block-42123");
  });
});

describe("single-flight sync lock, unchanged channel skip & local-first Hub inspect", () => {
  it("prevents concurrent double sync, skips unchanged channels, and serves synced targets locally with 0 API calls", async () => {
    const prevDemo = process.env.LOCAL_DEMO_MODE;
    process.env.LOCAL_DEMO_MODE = "1";
    resetDemoSyncRunsForTests();

    const nonce = Math.floor(Date.now() % 100_000_000) + Math.floor(Math.random() * 10_000);
    const uniqueChannelId = 900_000_000 + nonce;
    const uniqueBlockId = 800_000_000 + nonce;
    const uniqueSlug = `dedupe-archive-board-${nonce}`;
    const remoteUpdatedAt = "2026-12-14T10:00:00.000Z";

    let contentsCalls = 0;
    let channelGetCalls = 0;
    let blockGetCalls = 0;

    let releaseFirstContents!: () => void;
    const firstContentsGate = new Promise<void>((resolve) => {
      releaseFirstContents = resolve;
    });

    const mockClient = {
      writeEnabled: false,
      me: {
        get: async () => ({
          id: 5001,
          slug: "tester",
          name: "Tester",
        }),
        feed: async () => ({ data: [] }),
      },
      users: {
        contents: async () => ({
          data: [
            {
              id: uniqueChannelId,
              type: "Channel",
              base_type: "Channel",
              slug: uniqueSlug,
              title: "Dedupe Archive Board",
              visibility: "closed",
              updated_at: remoteUpdatedAt,
              created_at: remoteUpdatedAt,
              counts: { contents: 1 },
              owner: { id: 5001, slug: "tester", name: "Tester" },
            },
          ],
          meta: { has_more_pages: false },
        }),
        following: async () => ({ data: [] }),
      },
      channels: {
        get: async () => {
          channelGetCalls += 1;
          return {
            id: uniqueChannelId,
            type: "Channel",
            slug: uniqueSlug,
            title: "Dedupe Archive Board (Refreshed)",
            visibility: "closed",
            updated_at: remoteUpdatedAt,
            created_at: remoteUpdatedAt,
            counts: { contents: 1 },
            owner: { id: 5001, slug: "tester", name: "Tester" },
          };
        },
        contents: async () => {
          contentsCalls += 1;
          if (contentsCalls === 1) {
            await firstContentsGate;
          }
          return {
            data: [
              {
                id: uniqueBlockId,
                type: "Text",
                base_type: "Block",
                title: "Cached Note",
                content: { markdown: "Never double-fetched." },
                updated_at: remoteUpdatedAt,
                created_at: remoteUpdatedAt,
                user: { id: 5001, slug: "tester", name: "Tester" },
                connection: { id: 7001, position: 1, pinned: false },
              },
            ],
            meta: {
              current_page: 1,
              per_page: 24,
              total_count: 1,
              has_more_pages: false,
            },
          };
        },
      },
      blocks: {
        get: async () => {
          blockGetCalls += 1;
          return {
            id: uniqueBlockId,
            type: "Text",
            title: "Cached Note (Refreshed)",
            content: { markdown: "Refreshed explicitly." },
            updated_at: remoteUpdatedAt,
            user: { id: 5001, slug: "tester", name: "Tester" },
          };
        },
        connections: async () => ({ data: [] }),
      },
    } as unknown as ArenaV3Client;

    try {
      // 1. Fire two concurrent syncs -> second MUST coalesce immediately without a second API call
      const firstPromise = runDemoArenaSync("pull", { client: mockClient });
      const secondResult = await runDemoArenaSync("pull", { client: mockClient });
      assert.equal(secondResult.coalesced, true);
      assert.match(secondResult.notice, /already in progress/i);

      releaseFirstContents();
      const firstResult = await firstPromise;
      assert.equal(firstResult.coalesced, false);
      assert.equal(firstResult.run.status, "completed");
      assert.equal(contentsCalls, 1);

      // 2. Run a second sequential sync when channel is unchanged -> MUST skip contents API completely
      const thirdResult = await runDemoArenaSync("pull", { client: mockClient });
      assert.equal(thirdResult.coalesced, false);
      assert.equal(contentsCalls, 1);
      assert.ok(thirdResult.channelsSkippedUnchanged >= 1);

      // 3. Explicit forceFull=true bypasses the unchanged skip
      const fourthResult = await runDemoArenaSync("pull", {
        client: mockClient,
        forceFull: true,
      });
      assert.equal(fourthResult.coalesced, false);
      assert.equal(contentsCalls, 2);

      // 4. Local-first Hub inspect serves synced channel & block with ZERO Are.na API calls
      const cachedChannelInspect = await inspectArenaTarget(uniqueSlug, {
        clientOverride: mockClient,
      });
      assert.equal(cachedChannelInspect.kind, "channel");
      assert.equal(cachedChannelInspect.servedFromLocalCache, true);
      assert.equal(cachedChannelInspect.channel?.arenaChannelId, uniqueChannelId);
      assert.equal(channelGetCalls, 0);
      assert.equal(contentsCalls, 2);

      const cachedBlockInspect = await inspectArenaTarget(
        `https://www.are.na/block/${uniqueBlockId}`,
        { clientOverride: mockClient }
      );
      assert.equal(cachedBlockInspect.kind, "block");
      assert.equal(cachedBlockInspect.servedFromLocalCache, true);
      assert.equal(cachedBlockInspect.blocks[0]?.arenaBlockId, uniqueBlockId);
      assert.equal(blockGetCalls, 0);

      // 5. Explicit refresh=true calls Are.na API for live updates
      const refreshedBlockInspect = await inspectArenaTarget(
        `https://www.are.na/block/${uniqueBlockId}`,
        { clientOverride: mockClient, refresh: true }
      );
      assert.equal(refreshedBlockInspect.servedFromLocalCache, undefined);
      assert.equal(blockGetCalls, 1);

      // 6. Connecting an already-synced block into another local channel requires 0 Are.na calls
      const { channels: localChs } = await listDemoChannels({ includePreviews: false });
      const ownedLocal = localChs.find((c) => c.isOwnChannel);
      assert.ok(ownedLocal);
      const zeroApiConnect = await connectExistingDemoArenaBlock(
        uniqueBlockId,
        [ownedLocal.id]
      );
      assert.ok(zeroApiConnect);
      assert.equal(zeroApiConnect.connectedChannelIds.includes(ownedLocal.id), true);
      assert.equal(blockGetCalls, 1);
    } finally {
      resetDemoSyncRunsForTests();
      if (prevDemo === undefined) {
        delete process.env.LOCAL_DEMO_MODE;
      } else {
        process.env.LOCAL_DEMO_MODE = prevDemo;
      }
    }
  });
});
