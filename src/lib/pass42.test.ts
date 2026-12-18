import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  INTERACTIVE_WRITE_THROUGH_TIMEOUT_MS,
  resolveOwnedChannelBridgeSyncMode,
  writeThroughBridgeConnectToArena,
  writeThroughConnectToArena,
  writeThroughCreateBlockToArena,
  writeThroughDisconnectFromArena,
  writeThroughUpdateBlockToArena,
  writeThroughUpdateChannelToArena,
} from "./sync-engine";
import type { ArenaV3Client } from "./arena-v3-client";
import {
  emitArenaSyncToast,
  resetArenaSyncToastBus,
  subscribeArenaSyncToast,
} from "./sync-toast";
import type { ArenaSyncFeedback } from "./types";

const ROOT = process.cwd();

function readFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function createStubClient(overrides: {
  createConnection?: ArenaV3Client["connections"]["create"];
  deleteConnection?: ArenaV3Client["connections"]["delete"];
  createBlock?: ArenaV3Client["blocks"]["create"];
  updateBlock?: ArenaV3Client["blocks"]["update"];
  updateChannel?: ArenaV3Client["channels"]["update"];
}): ArenaV3Client {
  return {
    connections: {
      create:
        overrides.createConnection ??
        (async () => ({ data: [{ id: 9001 }] as never })),
      delete: overrides.deleteConnection ?? (async () => undefined),
    },
    blocks: {
      create:
        overrides.createBlock ??
        (async () => ({ id: 8001, type: "Text", updated_at: new Date().toISOString() }) as never),
      update:
        overrides.updateBlock ??
        (async () => ({ id: 8001, updated_at: new Date().toISOString() }) as never),
    },
    channels: {
      update: overrides.updateChannel ?? (async () => ({}) as never),
    },
  } as unknown as ArenaV3Client;
}

describe("Pass 42: Immediate Are.na Write-Through Sync & Subtle Sync Toast", () => {
  it("defaults newly pulled owned channels to bidirectional with write scope while preserving none opt-outs and external pull_mirror", () => {
    // Owned channel with write scope: newly discovered -> bidirectional
    assert.equal(
      resolveOwnedChannelBridgeSyncMode({
        isExternalChannel: false,
        hasWriteScope: true,
        existingMode: null,
      }),
      "bidirectional"
    );

    // Owned channel with write scope: existing pull_mirror -> upgrades to bidirectional
    assert.equal(
      resolveOwnedChannelBridgeSyncMode({
        isExternalChannel: false,
        hasWriteScope: true,
        existingMode: "pull_mirror",
      }),
      "bidirectional"
    );

    // Owned channel with explicit local-only opt-out ("none") -> strictly preserved
    assert.equal(
      resolveOwnedChannelBridgeSyncMode({
        isExternalChannel: false,
        hasWriteScope: true,
        existingMode: "none",
      }),
      "none"
    );

    // Owned channel with read-only token -> defaults to pull_mirror
    assert.equal(
      resolveOwnedChannelBridgeSyncMode({
        isExternalChannel: false,
        hasWriteScope: false,
        existingMode: null,
      }),
      "pull_mirror"
    );

    // External/followed channel -> always pull_mirror even with write scope
    assert.equal(
      resolveOwnedChannelBridgeSyncMode({
        isExternalChannel: true,
        hasWriteScope: true,
        existingMode: null,
      }),
      "pull_mirror"
    );
    assert.equal(
      resolveOwnedChannelBridgeSyncMode({
        isExternalChannel: true,
        hasWriteScope: true,
        existingMode: "bidirectional",
      }),
      "pull_mirror"
    );

    const syncEngineSrc = readFile("src/lib/sync-engine.ts");
    assert.equal(INTERACTIVE_WRITE_THROUGH_TIMEOUT_MS, 8_000);
    assert.match(
      syncEngineSrc,
      /const hasWriteScope = canRunPushSyncForScope\(cred\?\.scope\)\.allowed;/
    );
    assert.match(
      syncEngineSrc,
      /export async function upgradeOwnedPullMirrorChannelsToBidirectional/
    );
    assert.match(syncEngineSrc, /mode:\s*"interactive"/);
    assert.match(
      syncEngineSrc,
      /timeoutMs:\s*INTERACTIVE_WRITE_THROUGH_TIMEOUT_MS/
    );
  });

  it("upgrades owned pull_mirror Are.na channels to bidirectional on PAT and OAuth connect when scope is write", () => {
    const patRoute = readFile("src/app/api/auth/arena/pat/route.ts");
    const oauthCallbackRoute = readFile(
      "src/app/api/auth/arena/callback/route.ts"
    );

    assert.match(
      patRoute,
      /import\s*\{[^}]*upgradeOwnedPullMirrorChannelsToBidirectional[^}]*\}\s*from\s*"@\/lib\/sync-engine"/
    );
    assert.match(
      patRoute,
      /if\s*\(verified\.scope === "write"\)\s*\{\s*await upgradeOwnedPullMirrorChannelsToBidirectional\(session\.user\.id\);/
    );

    assert.match(
      oauthCallbackRoute,
      /import\s*\{[^}]*upgradeOwnedPullMirrorChannelsToBidirectional[^}]*\}\s*from\s*"@\/lib\/sync-engine"/
    );
    assert.match(
      oauthCallbackRoute,
      /if\s*\(verified\.scope === "write"\)\s*\{\s*await upgradeOwnedPullMirrorChannelsToBidirectional\(pending\.userId\);/
    );
  });

  it("performs immediate write-through disconnect and clean fallback across connections, bridge connect, blocks, and channels", async () => {
    // 1. writeThroughDisconnectFromArena calls client.connections.delete and returns synced
    let deletedArenaConnId: number | null = null;
    const syncedDisconnect = await writeThroughDisconnectFromArena({
      userId: "user-1",
      bridgeSyncMode: "bidirectional",
      arenaConnectionId: 4242,
      syncState: "synced",
      onlinePrunedAt: null,
      channelTitle: "Research",
      clientOverride: createStubClient({
        deleteConnection: async (id) => {
          deletedArenaConnId = id;
        },
      }),
    });
    assert.equal(deletedArenaConnId, 4242);
    assert.deepEqual(syncedDisconnect, {
      status: "synced",
      action: "disconnected",
      channelTitle: "Research",
    });

    // 2. HTTP 404 on remote disconnect is treated idempotently as synced
    const notFoundDisconnect = await writeThroughDisconnectFromArena({
      userId: "user-1",
      bridgeSyncMode: "bidirectional",
      arenaConnectionId: 4243,
      syncState: "synced",
      onlinePrunedAt: null,
      channelTitle: "Research",
      clientOverride: createStubClient({
        deleteConnection: async () => {
          const err = Object.assign(new Error("Not Found"), { status: 404 });
          throw err;
        },
      }),
    });
    assert.equal(notFoundDisconnect.status, "synced");

    // 3. Remote disconnect error returns status: "error" with reason without throwing
    const failedDisconnect = await writeThroughDisconnectFromArena({
      userId: "user-1",
      bridgeSyncMode: "bidirectional",
      arenaConnectionId: 4244,
      syncState: "synced",
      onlinePrunedAt: null,
      channelTitle: "Research",
      clientOverride: createStubClient({
        deleteConnection: async () => {
          throw new Error("Are.na rate limit exceeded");
        },
      }),
    });
    assert.equal(failedDisconnect.status, "error");
    assert.match(failedDisconnect.reason ?? "", /rate limit/i);

    // 4. Local-only / pull_mirror / archived connections return local_only without remote call
    const localDisconnect = await writeThroughDisconnectFromArena({
      userId: "user-1",
      bridgeSyncMode: "pull_mirror",
      arenaConnectionId: 4245,
      syncState: "synced",
      onlinePrunedAt: null,
      channelTitle: "Mirror Only",
    });
    assert.equal(localDisconnect.status, "local_only");

    // 5. writeThroughConnectToArena returns queued when remote block/channel IDs are missing
    const queuedConnect = await writeThroughConnectToArena({
      userId: "user-1",
      connectionId: "conn-1",
      channel: {
        id: "ch-1",
        title: "Notes",
        bridgeSyncMode: "bidirectional",
        arenaChannelId: null,
      },
      connectableId: null,
      connectableType: "Block",
      clientOverride: createStubClient({}),
    });
    assert.equal(queuedConnect.feedback.status, "queued");
    assert.equal(queuedConnect.needsQueue, true);

    // 6. writeThroughConnectToArena falls back cleanly to queued if Are.na call fails
    const failedConnect = await writeThroughConnectToArena({
      userId: "user-1",
      connectionId: "conn-2",
      channel: {
        id: "ch-1",
        title: "Notes",
        bridgeSyncMode: "bidirectional",
        arenaChannelId: 500,
      },
      connectableId: 600,
      connectableType: "Block",
      clientOverride: createStubClient({
        createConnection: async () => {
          throw new Error("429 Too Many Requests");
        },
      }),
    });
    assert.equal(failedConnect.feedback.status, "queued");
    assert.equal(failedConnect.needsQueue, true);
    assert.match(failedConnect.feedback.reason ?? "", /429/);

    // 7. writeThroughBridgeConnectToArena returns local_only for non-bidirectional owned channels
    const localBridge = await writeThroughBridgeConnectToArena({
      userId: "user-1",
      arenaBlockId: 700,
      targetChannels: [
        {
          id: "ch-local",
          ownerId: "user-1",
          title: "Local Board",
          bridgeSyncMode: "none",
          arenaChannelId: null,
        },
      ],
    });
    assert.equal(localBridge.feedback?.status, "local_only");
    assert.deepEqual(localBridge.preSyncedConnections, {});

    // 8. writeThroughCreateBlockToArena queues binary file uploads and unmirrored channels
    const queuedUpload = await writeThroughCreateBlockToArena({
      userId: "user-1",
      block: {
        id: "blk-1",
        type: "Image",
        title: "Scan.png",
        descriptionMd: null,
        contentMd: null,
        sourceUrl: null,
        localFilePath: "sha256/abc.png",
        linkedChannelId: null,
        arenaSnapshotJson: null,
      },
      connectionId: "conn-img",
      channel: {
        id: "ch-1",
        title: "Visuals",
        bridgeSyncMode: "bidirectional",
        arenaChannelId: 501,
      },
      clientOverride: createStubClient({}),
    });
    assert.equal(queuedUpload.feedback.status, "queued");
    assert.equal(queuedUpload.needsQueue, true);

    // 9. writeThroughUpdateBlockToArena & writeThroughUpdateChannelToArena fall back to queued on error
    const queuedBlockUpdate = await writeThroughUpdateBlockToArena({
      userId: "user-1",
      block: {
        id: "blk-2",
        type: "Text",
        arenaBlockId: 801,
        title: "Updated",
        descriptionMd: null,
        contentMd: "Hello",
        altText: null,
        arenaSnapshotJson: null,
      },
      inBidirectional: true,
      clientOverride: createStubClient({
        updateBlock: async () => {
          throw new Error("Network timeout");
        },
      }),
    });
    assert.equal(queuedBlockUpdate.feedback.status, "queued");
    assert.equal(queuedBlockUpdate.needsQueue, true);

    const queuedChannelUpdate = await writeThroughUpdateChannelToArena({
      userId: "user-1",
      channel: {
        id: "ch-2",
        title: "Archive",
        descriptionMd: "Desc",
        visibility: "closed",
        bridgeSyncMode: "bidirectional",
        arenaChannelId: 502,
      },
      clientOverride: createStubClient({
        updateChannel: async () => {
          throw new Error("Timeout");
        },
      }),
    });
    assert.equal(queuedChannelUpdate.feedback.status, "queued");
    assert.equal(queuedChannelUpdate.needsQueue, true);

    // Route & worker source verification
    const connectionsRoute = readFile("src/app/api/connections/route.ts");
    assert.match(connectionsRoute, /writeThroughConnectToArena/);
    assert.match(connectionsRoute, /writeThroughDisconnectFromArena/);
    assert.match(connectionsRoute, /targetChannel\.ownerId === owner\.id/);
    assert.match(
      connectionsRoute,
      /existingConn\.channelOwnerId === writeAuth\.actor\.id/
    );
    assert.match(connectionsRoute, /arenaSync:\s*writeThrough\.feedback/);
    assert.match(connectionsRoute, /\.\.\.\(arenaSync \? \{ arenaSync \} : \{\}\)/);

    const bridgeConnectRoute = readFile("src/app/api/bridge/connect/route.ts");
    assert.match(bridgeConnectRoute, /writeThroughBridgeConnectToArena/);
    assert.match(bridgeConnectRoute, /bridgeSyncMode:\s*channels\.bridgeSyncMode/);
    assert.match(bridgeConnectRoute, /arenaChannelId:\s*channels\.arenaChannelId/);
    assert.match(bridgeConnectRoute, /preSyncedConnections/);
    assert.match(bridgeConnectRoute, /arenaSync/);

    const workerSrc = readFile("src/worker/index.ts");
    assert.match(workerSrc, /data\.preSyncedConnections/);
    assert.match(workerSrc, /syncState:\s*"synced"/);

    const blocksRoute = readFile("src/app/api/blocks/route.ts");
    assert.match(blocksRoute, /writeThroughCreateBlockToArena/);
    assert.match(blocksRoute, /arenaSync/);

    const blockDetailRoute = readFile("src/app/api/blocks/[id]/route.ts");
    assert.match(blockDetailRoute, /writeThroughUpdateBlockToArena/);
    assert.match(blockDetailRoute, /arenaSync/);

    const channelSlugRoute = readFile("src/app/api/channels/[slug]/route.ts");
    assert.match(channelSlugRoute, /writeThroughUpdateChannelToArena/);
    assert.match(channelSlugRoute, /arenaSync/);
  });

  it("provides a deduplicated sync toast event bus, mounts Liquid Glass SyncToastProvider in AppChrome, and wires all own-content callers", () => {
    resetArenaSyncToastBus();
    const received: ArenaSyncFeedback[] = [];
    const unsubscribe = subscribeArenaSyncToast((fb) => {
      received.push(fb);
    });

    try {
      // Ignores null/undefined
      assert.equal(emitArenaSyncToast(null), false);
      assert.equal(emitArenaSyncToast(undefined), false);
      assert.equal(received.length, 0);

      // Delivers valid feedback and deduplicates identical bursts within 400ms
      const payload: ArenaSyncFeedback = {
        status: "synced",
        action: "connected",
        channelTitle: "Typography",
      };
      assert.equal(emitArenaSyncToast(payload), true);
      assert.equal(emitArenaSyncToast(payload), false);
      assert.equal(received.length, 1);

      // Distinct payload still emits immediately
      assert.equal(
        emitArenaSyncToast({
          status: "queued",
          action: "created",
          channelTitle: "Typography",
        }),
        true
      );
      assert.equal(received.length, 2);
    } finally {
      unsubscribe();
      resetArenaSyncToastBus();
    }

    const appChrome = readFile("src/components/AppChrome.tsx");
    assert.match(appChrome, /import\s*\{\s*SyncToastProvider\s*\}\s*from\s*"@\/components\/SyncToastProvider"/);
    assert.match(appChrome, /<SyncToastProvider(?:\s+embedded)?\s*\/>/);

    const toastProvider = readFile("src/components/SyncToastProvider.tsx");
    assert.match(toastProvider, /arena-spec-pill/);
    assert.match(toastProvider, /z-\[77\]/);
    assert.match(toastProvider, /role="status"/);
    assert.match(toastProvider, /aria-live="polite"/);
    assert.match(toastProvider, /min-\[521px\]:bottom-5\s+min-\[521px\]:right-5/);
    assert.match(toastProvider, /max-\[520px\]:top-\[calc\(env\(safe-area-inset-top\)\+12px\)\]/);
    assert.match(toastProvider, /Synced to Are\.na/);
    assert.match(toastProvider, /Queued for Are\.na/);
    assert.match(toastProvider, /Saved locally/);
    assert.match(toastProvider, /Are\.na sync failed/);
    assert.match(toastProvider, /arenaConnection\.scope === "write"/);

    const callers = [
      "src/components/ConnectPopover.tsx",
      "src/components/BridgeConnectPopover.tsx",
      "src/components/AddBlockCard.tsx",
      "src/components/AddBlockModal.tsx",
      "src/components/BlockLightbox.tsx",
      "src/components/ChannelHeader.tsx",
      "src/components/ChannelWorkspace.tsx",
    ];
    for (const callerPath of callers) {
      const src = readFile(callerPath);
      assert.match(
        src,
        /emitArenaSyncToast\(/,
        `Expected ${callerPath} to invoke emitArenaSyncToast`
      );
    }
  });
});
