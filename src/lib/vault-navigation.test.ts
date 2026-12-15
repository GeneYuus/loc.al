import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatCompactSyncAge,
  normalizeOfflineView,
  resolveHomeNavigationFromQuery,
  shouldAutoOpenLandingSplash,
  summarizeSyncBridgeStatus,
} from "./vault-navigation";
import { DEFAULT_USER_PREFERENCES } from "./auth";
import { ensureDemoStoreLoaded, updateDemoPreferences } from "./demo-store";
import type { SyncStatusResponse } from "./types";

describe("vault-navigation helpers", () => {
  it("normalizes Offline view tabs safely", () => {
    assert.equal(normalizeOfflineView(undefined), "all");
    assert.equal(normalizeOfflineView("channels"), "channels");
    assert.equal(normalizeOfflineView("blocks"), "blocks");
    assert.equal(normalizeOfflineView("pruned"), "pruned");
    assert.equal(normalizeOfflineView("unknown-tab"), "all");
  });

  it("maps legacy Channels top-nav links cleanly into Explore -> Channels", () => {
    assert.deepEqual(resolveHomeNavigationFromQuery({ tab: "channels" }), {
      view: "explore",
      exploreKind: "channels",
      wasLegacyChannelsRoute: true,
    });
    assert.deepEqual(resolveHomeNavigationFromQuery({ view: "channels" }), {
      view: "explore",
      exploreKind: "channels",
      wasLegacyChannelsRoute: true,
    });
    assert.deepEqual(
      resolveHomeNavigationFromQuery({ view: "explore", explore: "blocks" }),
      {
        view: "explore",
        exploreKind: "blocks",
        wasLegacyChannelsRoute: false,
      }
    );
    assert.deepEqual(resolveHomeNavigationFromQuery({}), {
      view: "feed",
      wasLegacyChannelsRoute: false,
    });
  });

  it("formats compact sync timestamps deterministically", () => {
    const now = Date.parse("2026-12-14T12:00:00.000Z");
    assert.equal(formatCompactSyncAge(null, now), null);
    assert.equal(
      formatCompactSyncAge("2026-12-14T11:59:40.000Z", now),
      "Just now"
    );
    assert.equal(
      formatCompactSyncAge("2026-12-14T11:45:00.000Z", now),
      "15m ago"
    );
    assert.equal(
      formatCompactSyncAge("2026-12-14T09:00:00.000Z", now),
      "3h ago"
    );
  });

  it("summarizes Sync Bridge status accurately for landing overlay and drawer", () => {
    const now = Date.parse("2026-12-14T12:00:00.000Z");

    const guestSummary = summarizeSyncBridgeStatus(null, now);
    assert.equal(guestSummary.isConnected, false);
    assert.equal(guestSummary.prunedCount, 0);

    const activeStatus: SyncStatusResponse = {
      connected: true,
      credential: {
        connected: true,
        authMethod: "pat",
        scope: "write",
        arenaUserId: 123,
        arenaUsername: "archivist",
        arenaTier: "free",
        connectedAt: "2026-12-14T08:00:00.000Z",
        lastVerifiedAt: "2026-12-14T11:50:00.000Z",
      },
      writeEnabled: true,
      readOnlyNotice: null,
      userAgent: "loc.al/1.0",
      rateLimit: {
        identityKey: "user:123",
        source: "user",
        arenaUserId: 123,
        arenaUsername: "archivist",
        tier: "free",
        redisConnected: false,
        buckets: {
          "read-minute": {
            bucket: "read-minute",
            limit: 120,
            remaining: 118,
            resetAt: null,
            pausedUntil: null,
            source: "header",
            updatedAt: "2026-12-14T11:50:00.000Z",
          },
          "write-minute": {
            bucket: "write-minute",
            limit: 60,
            remaining: 60,
            resetAt: null,
            pausedUntil: null,
            source: "default",
            updatedAt: "2026-12-14T11:50:00.000Z",
          },
          "write-hour": {
            bucket: "write-hour",
            limit: 600,
            remaining: 600,
            resetAt: null,
            pausedUntil: null,
            source: "default",
            updatedAt: "2026-12-14T11:50:00.000Z",
          },
        },
      },
      stats: {
        totalChannels: 10,
        bidirectionalChannels: 2,
        pullMirrorChannels: 4,
        syncedBlocks: 42,
        pendingPushCount: 0,
        archivedLocalOnlyCount: 3,
        conflictCount: 0,
        verifiedMediaCount: 40,
      },
      channels: [],
      followedChannels: [],
      runs: [
        {
          id: "run-1",
          userId: "user-1",
          direction: "bidirectional",
          status: "completed",
          channelsSynced: 6,
          blocksPulled: 12,
          blocksPushed: 1,
          mediaArchived: 8,
          errorSummary: null,
          startedAt: "2026-12-14T11:50:00.000Z",
          finishedAt: "2026-12-14T11:52:00.000Z",
        },
      ],
      conflicts: [],
      archivedConnections: [
        {
          connectionId: "c1",
          channelId: "ch1",
          channelSlug: "research",
          channelTitle: "Research",
          channelBridgeSyncMode: "bidirectional",
          ownerUsername: "archivist",
          blockId: "b1",
          blockTitle: "Old Scan",
          blockType: "Image",
          arenaBlockId: 55,
          localFilePath: "ab/hash.jpg",
          thumbFilePath: "ab/hash.webp",
          localVerifiedSha256: "abcdef123456",
          onlinePrunedAt: "2026-12-14T11:00:00.000Z",
          protectFromPrune: false,
          connectedAt: "2026-12-10T11:00:00.000Z",
        },
      ],
      autopilot: {
        syncIntervalMinutes: 15,
        pruneIntervalMinutes: 60,
        autoSyncNewChannels: false,
        autoPruneEnabled: true,
        writeScopeReady: true,
        lastAutoSyncAt: "2026-12-14T11:52:00.000Z",
        nextAutoSyncAt: "2026-12-14T12:07:00.000Z",
        lastAutoPruneAt: null,
        nextAutoPruneAt: null,
      },
    };

    const summary = summarizeSyncBridgeStatus(activeStatus, now);
    assert.equal(summary.isConnected, true);
    assert.equal(summary.isRunning, false);
    assert.equal(summary.headline, "Synced 8m ago");
    assert.match(summary.detail, /@archivist/);
    assert.match(summary.detail, /Autopilot Every 15m/);
    assert.equal(summary.prunedCount, 1);
    assert.equal(summary.syncedChannelCount, 6);
  });

  it("evaluates per-account home splash screen auto-open rules accurately", () => {
    assert.equal(DEFAULT_USER_PREFERENCES.showLandingSplash, true);
    assert.equal(
      shouldAutoOpenLandingSplash({
        pathname: "/",
        search: "",
        showLandingSplash: true,
      }),
      true
    );
    assert.equal(
      shouldAutoOpenLandingSplash({
        pathname: "/",
        search: "",
        showLandingSplash: false,
      }),
      false
    );
    assert.equal(
      shouldAutoOpenLandingSplash({
        pathname: "/",
        search: "?view=explore",
        showLandingSplash: true,
      }),
      false
    );
    assert.equal(
      shouldAutoOpenLandingSplash({
        pathname: "/offline",
        search: "",
        showLandingSplash: true,
      }),
      false
    );
  });

  it("persists showLandingSplash toggle cleanly in demo preferences", async () => {
    const store = await ensureDemoStoreLoaded();
    const original = store.preferences.showLandingSplash;
    try {
      const disabled = await updateDemoPreferences({
        ...store.preferences,
        showLandingSplash: false,
      });
      assert.equal(disabled.showLandingSplash, false);

      const enabled = await updateDemoPreferences({
        ...disabled,
        showLandingSplash: true,
      });
      assert.equal(enabled.showLandingSplash, true);
    } finally {
      await updateDemoPreferences({
        ...store.preferences,
        showLandingSplash: original ?? true,
      });
    }
  });
});
