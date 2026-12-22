import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { evaluateMediaAccessPolicy } from "./media-access";
import {
  getCachedRoute,
  invalidateRouteCache,
  setCachedRoute,
} from "./route-cache";
import { runBoundedQueue, type QueueItemResult } from "./upload-queue";
import {
  subscribeVaultMutation,
  VAULT_BROADCAST_CHANNEL_NAME,
  type VaultMutationEvent,
} from "./vault-events";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("Pass 47 — Security Hardening, Runtime State Races & Upload/Event Bus Integrity", () => {
  it("returns typed discriminated { ok, value | error } results from runBoundedQueue without throwing or casting Error as R", async () => {
    const items = ["a", "b", "c", "d"];
    const results: QueueItemResult<string>[] = await runBoundedQueue(
      items,
      2,
      async (item, idx) => {
        if (item === "b") {
          throw new Error(`boom-${idx}`);
        }
        if (item === "d") {
          throw "string-rejection";
        }
        return item.toUpperCase();
      }
    );

    assert.equal(results.length, 4);
    assert.deepEqual(results[0], { ok: true, value: "A" });
    assert.equal(results[1].ok, false);
    assert.ok(
      !results[1].ok &&
        results[1].error instanceof Error &&
        results[1].error.message === "boom-1"
    );
    assert.deepEqual(results[2], { ok: true, value: "C" });
    assert.deepEqual(results[3], { ok: false, error: "string-rejection" });

    const queueSrc = readRepoFile("src/lib/upload-queue.ts");
    assert.doesNotMatch(
      queueSrc,
      /\bas\s+R\b/,
      "runBoundedQueue must never cast caught errors `as R`"
    );
  });

  it("multiplexes 5 vault-events subscribers onto 1 ref-counted BroadcastChannel, invalidates cache once per cross-tab message, and closes on 5th unsubscribe", () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const prevWindow = g.window;
    const prevBroadcastChannel = g.BroadcastChannel;

    const windowListeners = new Map<string, Set<EventListener>>();
    const fakeWindow = {
      addEventListener(type: string, listener: EventListener) {
        let set = windowListeners.get(type);
        if (!set) {
          set = new Set();
          windowListeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: EventListener) {
        windowListeners.get(type)?.delete(listener);
      },
      dispatchEvent() {
        return true;
      },
    };

    const createdChannels: FakeBroadcastChannel[] = [];

    class FakeBroadcastChannel {
      readonly name: string;
      closed = false;
      readonly listeners = new Set<(ev: MessageEvent) => void>();

      constructor(name: string) {
        this.name = name;
        createdChannels.push(this);
      }

      addEventListener(type: string, listener: (ev: MessageEvent) => void) {
        if (type === "message") {
          this.listeners.add(listener);
        }
      }

      removeEventListener(type: string, listener: (ev: MessageEvent) => void) {
        if (type === "message") {
          this.listeners.delete(listener);
        }
      }

      postMessage() {
        // No-op in single-tab unit harness
      }

      close() {
        this.closed = true;
      }

      deliverFromOtherTab(payload: VaultMutationEvent) {
        for (const listener of Array.from(this.listeners)) {
          listener({ data: payload } as MessageEvent);
        }
      }
    }

    g.window = fakeWindow;
    g.BroadcastChannel = FakeBroadcastChannel;

    try {
      invalidateRouteCache("/api/channels");
      setCachedRoute("/api/channels", { channels: ["stale"] });

      const receivedBySubscriber: number[] = [0, 0, 0, 0, 0];
      let sawPreInvalidationCleared = false;
      let postSub1SeedSurvivedAllListeners = false;

      const unsubscribers = Array.from({ length: 5 }, (_, idx) =>
        subscribeVaultMutation(() => {
          receivedBySubscriber[idx] += 1;
          if (idx === 0) {
            // Cache must already be invalidated before the first subscriber runs
            sawPreInvalidationCleared = getCachedRoute("/api/channels") === null;
            // Re-seed cache inside subscriber 1: if invalidation ran N times,
            // subscribers 2..5 would wipe this fresh entry.
            setCachedRoute("/api/channels", { channels: ["fresh-after-sub1"] });
          }
          if (idx === 4) {
            const entry = getCachedRoute<{ channels: string[] }>("/api/channels");
            postSub1SeedSurvivedAllListeners =
              entry?.data.channels[0] === "fresh-after-sub1";
          }
        })
      );

      assert.equal(
        createdChannels.length,
        1,
        "5 simultaneous subscribers must share exactly 1 BroadcastChannel"
      );
      assert.equal(createdChannels[0].name, VAULT_BROADCAST_CHANNEL_NAME);
      assert.equal(createdChannels[0].closed, false);

      createdChannels[0].deliverFromOtherTab({
        kind: "channel-updated",
        channelId: "ch-1",
        channelSlug: "test-ch",
        timestamp: Date.now(),
        sourceTabId: "remote-tab-id",
      });

      assert.deepEqual(receivedBySubscriber, [1, 1, 1, 1, 1]);
      assert.equal(
        sawPreInvalidationCleared,
        true,
        "Cross-tab message must invalidate route cache before notifying subscribers"
      );
      assert.equal(
        postSub1SeedSurvivedAllListeners,
        true,
        "Cross-tab message must run cache invalidation exactly once (not N times)"
      );

      // Unsubscribing 1..4 must keep the shared BroadcastChannel open
      for (let i = 0; i < 4; i += 1) {
        unsubscribers[i]();
        assert.equal(
          createdChannels[0].closed,
          false,
          `Channel must remain open after ${i + 1}/5 unsubscribes`
        );
      }

      // Unsubscribing the 5th (final) subscriber closes the BroadcastChannel
      unsubscribers[4]();
      assert.equal(
        createdChannels[0].closed,
        true,
        "Channel must close once subscriber count drops to 0"
      );
      assert.equal(createdChannels[0].listeners.size, 0);
    } finally {
      invalidateRouteCache("/api/channels");
      if (prevWindow === undefined) {
        delete g.window;
      } else {
        g.window = prevWindow;
      }
      if (prevBroadcastChannel === undefined) {
        delete g.BroadcastChannel;
      } else {
        g.BroadcastChannel = prevBroadcastChannel;
      }
    }
  });

  it("fails closed on zero block references in media-access unless explicitly matched to a user avatar", () => {
    assert.deepEqual(evaluateMediaAccessPolicy([], null), {
      allowed: false,
      isPrivateOnly: true,
    });
    assert.deepEqual(evaluateMediaAccessPolicy([], "user-123"), {
      allowed: false,
      isPrivateOnly: true,
    });
    assert.deepEqual(
      evaluateMediaAccessPolicy([], null, { isUserAvatar: false }),
      {
        allowed: false,
        isPrivateOnly: true,
      }
    );
    assert.deepEqual(
      evaluateMediaAccessPolicy([], null, { isUserAvatar: true }),
      {
        allowed: true,
        isPrivateOnly: false,
      }
    );
  });

  it("enforces Pass 47 security, API count, upload integrity, and provider state invariants across source files", () => {
    // 1. POST /api/connections enforces visibleBlockSql(owner.id)
    const connectionsRoute = readRepoFile("src/app/api/connections/route.ts");
    assert.match(
      connectionsRoute,
      /visibleBlockSql\(owner\.id\)/,
      "POST /api/connections must enforce visibleBlockSql(owner.id) on targetBlock"
    );

    // 2. DELETE /api/blocks/[id] invalidates media auth cache & reclaims unreferenced files
    const blockIdRoute = readRepoFile("src/app/api/blocks/[id]/route.ts");
    assert.match(blockIdRoute, /invalidateMediaAuthCache/);
    assert.match(blockIdRoute, /reclaimMediaPathsWithDbRecheck/);
    assert.match(blockIdRoute, /localFilePath:\s*blocks\.localFilePath/);
    assert.match(blockIdRoute, /thumbFilePath:\s*blocks\.thumbFilePath/);

    // 3. GET /api/media/[...key] checks users.avatarPath on 0 block references
    const mediaRoute = readRepoFile("src/app/api/media/[...key]/route.ts");
    assert.match(mediaRoute, /users\.avatarPath/);
    assert.match(mediaRoute, /isUserAvatar/);

    // 4. PATCH & DELETE /api/sync/followed/[id] require local owner/admin + synthetic mirror owner
    const followedRoute = readRepoFile("src/app/api/sync/followed/[id]/route.ts");
    assert.match(followedRoute, /session\.user\.isLocalOwner/);
    assert.match(followedRoute, /session\.user\.role\s*!==\s*"admin"/);
    assert.match(
      followedRoute,
      /ownerIsLocalOwner\s*===\s*false\s*&&\s*target\.ownerPasswordHash\s*===\s*null/
    );

    // 5. GET /api/blocks returns total alongside blocks
    const blocksRoute = readRepoFile("src/app/api/blocks/route.ts");
    assert.match(blocksRoute, /count\(\*\)::int/);
    assert.match(blocksRoute, /NextResponse\.json\(\{\s*blocks:\s*result,\s*total\s*\}\)/);
    assert.match(blocksRoute, /total:\s*(?:q\s*\?\s*filtered\.length\s*:\s*)?demo\.total/);

    // 6. ChannelWorkspace accumulates overlapping drops in activeUploadRef & emits emitVaultMutation
    const channelWs = readRepoFile("src/components/ChannelWorkspace.tsx");
    assert.match(channelWs, /activeUploadRef\s*=\s*useRef/);
    assert.match(channelWs, /cancelUploadToastDismiss\(\)/);
    assert.match(channelWs, /emitVaultMutation\(\{[\s\S]*kind:\s*"block-created"/);

    // 7. AddBlockModal tracks session-scoped auto-select & records succeededFileIds before connectExtraChannels
    const addBlockModal = readRepoFile("src/components/AddBlockModal.tsx");
    assert.match(addBlockModal, /lastAutoSelectSessionRef/);
    assert.match(addBlockModal, /setVaultRevision\(0\)/);
    const succeededIdx = addBlockModal.indexOf("succeededFileIds.add(item.id)");
    const extraConnectIdx = addBlockModal.indexOf(
      "await connectExtraChannels(",
      succeededIdx
    );
    assert.ok(
      succeededIdx > 0 && extraConnectIdx > succeededIdx,
      "AddBlockModal must record succeededFileIds before calling connectExtraChannels"
    );

    // 8. LightboxNavProvider cleans history on block-deleted & handles discovery popstate
    const lightboxNav = readRepoFile("src/components/LightboxNavProvider.tsx");
    assert.match(lightboxNav, /state\.kind\s*===\s*"discovery"/);
    assert.match(lightboxNav, /clearLightboxHistoryEntry\(\)/);
    assert.match(lightboxNav, /window\.history\.replaceState/);

    // 9. VaultOverlayProvider uses preferencesRef for concurrent-safe rollback
    const vaultOverlay = readRepoFile("src/components/VaultOverlayProvider.tsx");
    assert.match(vaultOverlay, /preferencesRef\s*=\s*useRef/);
    assert.match(vaultOverlay, /\.\.\.preferencesRef\.current/);
  });
});
