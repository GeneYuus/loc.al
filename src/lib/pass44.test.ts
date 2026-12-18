import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  isTransientDeadlockError,
  sanitizeWriteThroughErrorReason,
  withArenaConnectionRetry,
  withPerKeyMutex,
} from "./arena-deadlock-retry";
import {
  clearBlockCache,
  getCachedBlockDetail,
  getCachedBlockPreview,
  invalidateCachedBlockDetail,
  setCachedBlockDetail,
  setCachedBlockPreview,
} from "./block-cache";
import {
  chunkItems,
  INLINE_MEDIA_RECLAIM_LIMIT,
  normalizeMediaRelPath,
} from "./media-reclaim";
import {
  getCachedRoute,
  invalidateRouteCache,
  setCachedRoute,
} from "./route-cache";
import { reclaimUnreferencedMediaFiles } from "./storage";
import {
  applyVaultMutationCacheInvalidation,
  emitVaultMutation,
} from "./vault-events";
import type { BlockDetail, BlockSummary } from "./types";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("Pass 44: 10k+ mirrored channel deletion, Are.na deadlock retry & cross-modal live indexing", () => {
  it("detects PG::TRDeadlockDetected / SQLSTATE 40P01 and sanitizes raw SQL traces", () => {
    const exactRailsDeadlock = new Error(
      `PG::TRDeadlockDetected: ERROR:  deadlock detected\nDETAIL:  Process 270112 waits for ShareLock on transaction 801091928; blocked by process 272520.\nProcess 272520 waits for ShareLock on transaction 801091927; blocked by process 270112.\nHINT:  See server log for query details.\nCONTEXT:  while updating tuple (1227631,7) in relation "connections"`
    );

    assert.equal(isTransientDeadlockError(exactRailsDeadlock), true);
    assert.equal(
      isTransientDeadlockError(Object.assign(new Error("boom"), { code: "40P01" })),
      true
    );
    assert.equal(
      isTransientDeadlockError(
        Object.assign(new Error("wrapped"), { cause: { code: "40001" } })
      ),
      true
    );
    assert.equal(isTransientDeadlockError(new Error("429 Too Many Requests")), false);
    assert.equal(isTransientDeadlockError(new Error("404 Not Found")), false);

    const sanitized = sanitizeWriteThroughErrorReason(exactRailsDeadlock);
    assert.doesNotMatch(sanitized, /PG::TRDeadlockDetected|DETAIL:|CONTEXT:|tuple/i);
    assert.match(sanitized, /temporarily busy/i);

    const nonDeadlock = sanitizeWriteThroughErrorReason(
      new Error("429 Too Many Requests")
    );
    assert.match(nonDeadlock, /429/);
  });

  it("serializes concurrent operations per channel lock key and retries transient deadlocks with backoff", async () => {
    const events: string[] = [];

    // 1. Per-key mutex enforces strict non-overlapping execution
    await Promise.all([
      withPerKeyMutex("user-1:ch:999", async () => {
        events.push("a:start");
        await new Promise((r) => setTimeout(r, 20));
        events.push("a:end");
      }),
      withPerKeyMutex("user-1:ch:999", async () => {
        events.push("b:start");
        await new Promise((r) => setTimeout(r, 5));
        events.push("b:end");
      }),
    ]);
    assert.deepEqual(events, ["a:start", "a:end", "b:start", "b:end"]);

    // 2. Retries PG::TRDeadlockDetected and succeeds on attempt 3
    let attempts = 0;
    const sleeps: number[] = [];
    const result = await withArenaConnectionRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error(
            'PG::TRDeadlockDetected: ERROR: deadlock detected while updating tuple (1227631,7) in relation "connections"'
          );
        }
        return { ok: true, attempt: attempts };
      },
      {
        lockKey: "user-1:ch:1001",
        maxAttempts: 3,
        baseDelayMs: 10,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }
    );
    assert.deepEqual(result, { ok: true, attempt: 3 });
    assert.equal(sleeps.length, 2);

    // 3. Fails fast on non-deadlock errors (e.g. 429) without retrying
    let nonDeadlockAttempts = 0;
    await assert.rejects(
      () =>
        withArenaConnectionRetry(
          async () => {
            nonDeadlockAttempts += 1;
            throw new Error("429 Too Many Requests");
          },
          {
            lockKey: "user-1:ch:1002",
            maxAttempts: 3,
            baseDelayMs: 10,
            sleep: async () => undefined,
          }
        ),
      /429/
    );
    assert.equal(nonDeadlockAttempts, 1);
  });

  it("reclaims unreferenced files concurrently in bounded worker pools without touching referenced files", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-pass44-"));
    const prevMediaRoot = process.env.MEDIA_ROOT;
    process.env.MEDIA_ROOT = tmpRoot;
    try {
      const candidatePaths: string[] = [];
      for (let i = 0; i < 40; i++) {
        const rel = `sha256/file-${i}.bin`;
        const full = path.join(tmpRoot, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, Buffer.alloc(128, i));
        candidatePaths.push(rel);
      }

      const keptPath = "sha256/file-0.bin";
      const result = await reclaimUnreferencedMediaFiles({
        candidatePaths,
        stillReferencedPaths: new Set([keptPath]),
        concurrency: 8,
      });

      assert.equal(result.removedFiles, 39);
      assert.equal(result.freedBytes, 39 * 128);
      assert.equal(fs.existsSync(path.join(tmpRoot, keptPath)), true);
      assert.equal(fs.existsSync(path.join(tmpRoot, "sha256/file-39.bin")), false);
    } finally {
      if (prevMediaRoot === undefined) {
        delete process.env.MEDIA_ROOT;
      } else {
        process.env.MEDIA_ROOT = prevMediaRoot;
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("chunks 12,500+ items into <=1000 batches and normalizes media relative paths", () => {
    const ids = Array.from({ length: 12_500 }, (_, i) => `id-${i}`);
    const batches = chunkItems(ids, 1000);
    assert.equal(batches.length, 13);
    assert.equal(batches[0].length, 1000);
    assert.equal(batches[12].length, 500);
    assert.equal(INLINE_MEDIA_RECLAIM_LIMIT, 100);
    assert.equal(normalizeMediaRelPath("\\sha256\\abc.jpg"), "sha256/abc.jpg");
    assert.equal(normalizeMediaRelPath("///sha256/abc.jpg"), "sha256/abc.jpg");
  });

  it("invalidates route-cache prefixes and block-cache cleanly across vault mutations without breaking Pass 19 preview semantics", () => {
    clearBlockCache();
    invalidateRouteCache();

    const sampleSummary: BlockSummary = {
      id: "blk-pass44-1",
      authorId: "user-1",
      authorUsername: "local",
      authorFullName: "Local",
      type: "Text",
      origin: "local",
      title: "Sample",
      descriptionMd: null,
      contentMd: "Hello",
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
      linkedChannel: null,
      arenaBlockId: 777111,
      arenaSourceUrl: null,
      syncState: "local_only",
      connectionCount: 1,
      commentCount: 0,
      localAddedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const sampleDetail: BlockDetail = {
      ...sampleSummary,
      connections: [],
      comments: [],
    };

    // Seed caches
    setCachedRoute("/api/channels", { channels: [] });
    setCachedRoute("/api/channels/large-mirror", { channel: null });
    setCachedRoute("/api/feed", { items: [] });
    setCachedRoute("/api/search?q=test", { channels: [], blocks: [] });
    setCachedRoute("/api/sync/status", { connected: true });
    setCachedBlockPreview(sampleSummary);
    setCachedBlockDetail(sampleDetail);

    // Default invalidateCachedBlockDetail preserves preview (Pass 19 contract)
    invalidateCachedBlockDetail(sampleSummary.id);
    assert.equal(getCachedBlockDetail(sampleSummary.id), null);
    assert.notEqual(getCachedBlockPreview(sampleSummary.id), null);

    // Block-deleted vault mutation clears BOTH detail & preview plus all route prefixes
    setCachedBlockDetail(sampleDetail);
    applyVaultMutationCacheInvalidation({
      kind: "block-deleted",
      blockId: sampleSummary.id,
    });
    assert.equal(getCachedBlockDetail(sampleSummary.id), null);
    assert.equal(getCachedBlockPreview(sampleSummary.id), null);
    assert.equal(getCachedRoute("/api/channels"), null);
    assert.equal(getCachedRoute("/api/feed"), null);
    assert.equal(getCachedRoute("/api/search?q=test"), null);
    assert.equal(getCachedRoute("/api/sync/status"), null);

    // Mirror-removed clears entire block cache and target channel route key
    setCachedRoute("/api/channels/large-mirror", { channel: {} });
    setCachedBlockPreview(sampleSummary);
    const ev = emitVaultMutation({
      kind: "mirror-removed",
      channelId: "ch-huge",
      channelSlug: "large-mirror",
    });
    assert.equal(ev.kind, "mirror-removed");
    assert.equal(getCachedRoute("/api/channels/large-mirror"), null);
    assert.equal(getCachedBlockPreview(sampleSummary.id), null);
  });

  it("verifies schema, worker, API routes, and modal wiring invariants statically", () => {
    const schemaSrc = readRepoFile("src/db/schema.ts");
    assert.match(schemaSrc, /dismissed_followed_channels/);
    assert.match(schemaSrc, /users_avatar_path_idx/);
    assert.match(schemaSrc, /prune_audit_log_channel_id_idx/);

    const migrateSrc = readRepoFile("src/db/migrate.ts");
    assert.match(migrateSrc, /dismissed_followed_channels/);
    assert.match(migrateSrc, /users_avatar_path_idx/);
    assert.match(migrateSrc, /prune_audit_log_channel_id_idx/);

    const followedRoute = readRepoFile("src/app/api/sync/followed/[id]/route.ts");
    assert.match(followedRoute, /dismissedFollowedChannels/);
    assert.match(followedRoute, /cancelQueuedSyncChannelJobs/);
    assert.match(followedRoute, /enqueueReclaimMedia/);
    assert.match(followedRoute, /backgroundMediaCleanup/);
    assert.doesNotMatch(followedRoute, /deleteArenaChannel|deleteConnection|arenaClient/i);

    const syncEngineSrc = readRepoFile("src/lib/sync-engine.ts");
    assert.match(syncEngineSrc, /dismissedFollowedChannels/);
    assert.match(syncEngineSrc, /withArenaConnectionRetry/);
    assert.match(syncEngineSrc, /sanitizeWriteThroughErrorReason/);

    const bridgeCoreSrc = readRepoFile("src/lib/arena-bridge-core.ts");
    assert.match(bridgeCoreSrc, /dismissedFollowedChannels/);
    assert.match(bridgeCoreSrc, /channelDeletedMidSync/);

    const connectionsRoute = readRepoFile("src/app/api/connections/route.ts");
    assert.match(connectionsRoute, /onConflictDoNothing/);
    assert.match(connectionsRoute, /withArenaConnectionRetry/);

    const workerSrc = readRepoFile("src/worker/index.ts");
    assert.match(workerSrc, /case "reclaim-media":/);
    assert.match(workerSrc, /reclaimMediaPathsWithDbRecheck/);

    // Ensure worker ESM dependency chain stays free of next/* and server-only
    for (const file of [
      "src/lib/media-reclaim.ts",
      "src/lib/arena-deadlock-retry.ts",
      "src/lib/queue.ts",
      "src/worker/index.ts",
    ]) {
      const src = readRepoFile(file);
      assert.doesNotMatch(src, /from ["']next\//, `${file} must not import next/*`);
      assert.doesNotMatch(src, /["']server-only["']/, `${file} must not import server-only`);
    }

    // Verify all key modals & workspaces subscribe/emit on the unified vault bus
    for (const file of [
      "src/components/VaultOverlayProvider.tsx",
      "src/components/LightboxNavProvider.tsx",
      "src/components/BlockLightbox.tsx",
      "src/components/TopBar.tsx",
      "src/components/ConnectPopover.tsx",
      "src/components/BridgeConnectPopover.tsx",
      "src/components/AddBlockModal.tsx",
      "src/components/NewChannelModal.tsx",
      "src/components/ChannelHeader.tsx",
      "src/components/ChannelWorkspace.tsx",
      "src/components/SettingsWorkspace.tsx",
      "src/components/settings/AutopilotChannelsSection.tsx",
      "src/components/HomeWorkspace.tsx",
      "src/components/ProfileWorkspace.tsx",
      "src/components/OfflineVaultWorkspace.tsx",
      "src/components/SearchWorkspace.tsx",
      "src/components/FollowingWorkspace.tsx",
    ]) {
      const src = readRepoFile(file);
      assert.match(src, /@\/lib\/vault-events/, `${file} must wire @/lib/vault-events`);
    }
  });
});
