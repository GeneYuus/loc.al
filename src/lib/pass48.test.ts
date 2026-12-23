import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { withArenaConnectionRetry } from "./arena-deadlock-retry";
import {
  getCachedMediaSessionUserId,
  hashMediaSessionToken,
  invalidateMediaAuthCache,
  MEDIA_SESSION_CACHE_TTL_MS,
  setCachedMediaSessionUserId,
} from "./media-access";
import { expandMediaPathVariants, normalizeMediaRelPath } from "./media-reclaim";
import { mediaFileExistsAndNonEmpty, verifyMediaFileSha256 } from "./storage";

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

describe("Pass 48: 60/120fps render isolation, streaming sync I/O & split worker queues", () => {
  it("streams SHA-256 verification on multi-chunk files (>256 KB) and rejects missing or 0-byte files", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-pass48-hash-"));
    const prevMediaRoot = process.env.MEDIA_ROOT;
    process.env.MEDIA_ROOT = tmpRoot;

    try {
      const payload = Buffer.alloc(320 * 1024);
      for (let i = 0; i < payload.length; i++) {
        payload[i] = (i * 31 + 17) & 0xff;
      }
      const expectedDigest = createHash("sha256").update(payload).digest("hex");

      const relPath = "sha256/multi-chunk-test.bin";
      const fullPath = path.join(tmpRoot, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, payload);

      const streamedDigest = await verifyMediaFileSha256(relPath);
      assert.equal(streamedDigest, expectedDigest);
      assert.equal(await mediaFileExistsAndNonEmpty(relPath), true);

      // 0-byte file must return null / false
      const emptyRel = "sha256/empty.bin";
      fs.writeFileSync(path.join(tmpRoot, emptyRel), Buffer.alloc(0));
      assert.equal(await verifyMediaFileSha256(emptyRel), null);
      assert.equal(await mediaFileExistsAndNonEmpty(emptyRel), false);

      // Missing file must return null / false
      assert.equal(await verifyMediaFileSha256("sha256/does-not-exist.bin"), null);
      assert.equal(await mediaFileExistsAndNonEmpty("sha256/does-not-exist.bin"), false);
    } finally {
      if (prevMediaRoot === undefined) {
        delete process.env.MEDIA_ROOT;
      } else {
        process.env.MEDIA_ROOT = prevMediaRoot;
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("releases the per-channel lock BEFORE retry backoff sleep so concurrent operations proceed unblocked", async () => {
    const events: string[] = [];
    let releaseFirstSleep!: () => void;
    let firstSleepEntered!: () => void;
    const firstSleepStarted = new Promise<void>((resolve) => {
      firstSleepEntered = resolve;
    });
    const allowFirstRetry = new Promise<void>((resolve) => {
      releaseFirstSleep = resolve;
    });

    let firstAttempts = 0;
    const firstPromise = withArenaConnectionRetry(
      async () => {
        firstAttempts += 1;
        events.push(`first:attempt-${firstAttempts}`);
        if (firstAttempts === 1) {
          throw new Error("PG::TRDeadlockDetected: deadlock detected");
        }
        return "first-ok";
      },
      {
        lockKey: "user-pass48:ch:4242",
        maxAttempts: 2,
        baseDelayMs: 5,
        sleep: async () => {
          events.push("first:sleep-start");
          firstSleepEntered();
          await allowFirstRetry;
          events.push("first:sleep-end");
        },
      }
    );

    // Wait until caller 1 fails attempt 1 and enters retry sleep
    await firstSleepStarted;

    // Caller 2 on the EXACT SAME lockKey must run while caller 1 is sleeping
    const secondResult = await withArenaConnectionRetry(
      async () => {
        events.push("second:run");
        return "second-ok";
      },
      {
        lockKey: "user-pass48:ch:4242",
        maxAttempts: 1,
        baseDelayMs: 0,
      }
    );

    assert.equal(secondResult, "second-ok");
    releaseFirstSleep();
    const firstResult = await firstPromise;
    assert.equal(firstResult, "first-ok");

    assert.deepEqual(events, [
      "first:attempt-1",
      "first:sleep-start",
      "second:run",
      "first:sleep-end",
      "first:attempt-2",
    ]);
  });

  it("expands bare and leading-slash media path variants consistently for reclaim checks", () => {
    const variants = expandMediaPathVariants([
      "sha256/abc.jpg",
      "/sha256/abc.jpg",
      "///sha256/def.png",
      "\\sha256\\ghi.webp",
    ]);

    assert.deepEqual(variants.sort(), [
      "/sha256/abc.jpg",
      "/sha256/def.png",
      "/sha256/ghi.webp",
      "sha256/abc.jpg",
      "sha256/def.png",
      "sha256/ghi.webp",
    ]);
    assert.equal(normalizeMediaRelPath("/sha256/abc.jpg"), "sha256/abc.jpg");
  });

  it("caches SHA-256 hashed media session lookups for 15s and clears on global media auth invalidation", () => {
    invalidateMediaAuthCache();
    const hash = hashMediaSessionToken("raw-cookie-token-pass48");
    assert.equal(hash.length, 64);
    assert.equal(MEDIA_SESSION_CACHE_TTL_MS, 15_000);

    const t0 = 1_000_000;
    assert.deepEqual(getCachedMediaSessionUserId(hash, t0), { hit: false });

    setCachedMediaSessionUserId(hash, "user-abc", t0);
    assert.deepEqual(getCachedMediaSessionUserId(hash, t0 + 10_000), {
      hit: true,
      userId: "user-abc",
    });
    assert.deepEqual(getCachedMediaSessionUserId(hash, t0 + 15_001), {
      hit: false,
    });

    setCachedMediaSessionUserId(hash, "user-abc", t0 + 20_000);
    invalidateMediaAuthCache();
    assert.deepEqual(getCachedMediaSessionUserId(hash, t0 + 21_000), {
      hit: false,
    });
  });

  it("verifies Pass 48 render isolation, sync I/O, split worker queues, DB index, and media stream invariants statically", () => {
    // 1. Channel pagination + memoized cards + stable routing
    const channelWs = readRepoFile("src/components/ChannelWorkspace.tsx");
    assert.match(channelWs, /CHANNEL_PAGE_SIZE\s*=\s*48/);
    assert.match(channelWs, /\?page=1&per=/);
    assert.match(channelWs, /sort=\$\{effectiveSort\}&dir=\$\{effectiveDir\}/);

    const blockCard = readRepoFile("src/components/BlockCard.tsx");
    assert.doesNotMatch(blockCard, /\buseRouter\b/);
    assert.match(blockCard, /onNavigateChannel/);

    const markdownProse = readRepoFile("src/components/MarkdownProse.tsx");
    assert.match(markdownProse, /React\.memo|memo\(/);

    const homeWs = readRepoFile("src/components/HomeWorkspace.tsx");
    assert.match(homeWs, /const FeedLocalBlockCard = React\.memo\(/);
    assert.match(homeWs, /const FeedArenaBlockCard = React\.memo\(/);

    // 2. Context isolation, AbortController search, Lightbox/Profile modal isolation, CSS grid var
    const appChrome = readRepoFile("src/components/AppChrome.tsx");
    assert.match(appChrome, /AppChromeSearchContext/);
    assert.match(appChrome, /export function useAppChromeSearch/);

    const topBar = readRepoFile("src/components/TopBar.tsx");
    assert.match(topBar, /useAppChromeSearch/);
    assert.match(topBar, /new AbortController\(\)/);
    assert.match(topBar, /controller\.abort\(\)/);

    const lightbox = readRepoFile("src/components/BlockLightbox.tsx");
    assert.match(lightbox, /BlockLightboxEditModal/);
    assert.match(lightbox, /BlockLightboxCommentComposer/);
    assert.match(lightbox, /fetchPriority="high"|<ProgressiveBlockImage[\s\S]*?\bpriority\b/);

    const profileWs = readRepoFile("src/components/ProfileWorkspace.tsx");
    assert.match(profileWs, /ProfileEditModal/);

    const globalsCss = readRepoFile("src/app/globals.css");
    assert.match(globalsCss, /contain-intrinsic-size:\s*auto var\(--arena-grid-min-col,\s*315px\)/);

    // 3. Streaming hash, Sharp concurrency cap, sync batching & per-channel locks
    const storageSrc = readRepoFile("src/lib/storage.ts");
    assert.match(storageSrc, /sharp\.concurrency\(2\)/);
    assert.match(storageSrc, /createReadStream/);

    const syncEngineSrc = readRepoFile("src/lib/sync-engine.ts");
    assert.match(syncEngineSrc, /mediaFileExistsAndNonEmpty/);
    assert.match(syncEngineSrc, /pendingCommentsByBlockId/);
    assert.match(syncEngineSrc, /NOT EXISTS/);

    // 4. Redis distributed locking & split BullMQ queues/workers
    const deadlockSrc = readRepoFile("src/lib/arena-deadlock-retry.ts");
    assert.match(deadlockSrc, /RELEASE_LOCK_LUA/);
    assert.match(deadlockSrc, /"NX"/);
    assert.match(deadlockSrc, /closeArenaLockRedis/);

    const queueSrc = readRepoFile("src/lib/queue.ts");
    assert.match(queueSrc, /ARENA_INTERACTIVE_QUEUE_NAME\s*=\s*"arena-interactive"/);
    assert.match(queueSrc, /ARENA_SYNC_QUEUE_NAME\s*=\s*"arena-sync"/);
    assert.match(queueSrc, /debounced-push-/);
    assert.match(queueSrc, /"prioritized"/);

    const workerSrc = readRepoFile("src/worker/index.ts");
    assert.match(workerSrc, /createArenaInteractiveWorker/);
    assert.match(workerSrc, /createArenaSyncWorker/);
    assert.match(workerSrc, /concurrency:\s*4/);
    assert.match(workerSrc, /concurrency:\s*2/);
    assert.match(workerSrc, /GRACEFUL_SHUTDOWN_TIMEOUT_MS/);

    // 5. Composite DB index, bounded channel chunks, channel delete cleanup, split media OR + abort destroy
    const schemaSrc = readRepoFile("src/db/schema.ts");
    assert.match(schemaSrc, /connections_channel_pin_pos_idx/);

    const migrateSrc = readRepoFile("src/db/migrate.ts");
    assert.match(migrateSrc, /connections_channel_pin_pos_idx/);

    const channelSlugRoute = readRepoFile("src/app/api/channels/[slug]/route.ts");
    assert.match(channelSlugRoute, /CHUNK_DB_CONCURRENCY\s*=\s*3/);
    assert.match(channelSlugRoute, /cancelQueuedSyncChannelJobs/);
    assert.match(channelSlugRoute, /enqueueReclaimMedia/);
    assert.match(channelSlugRoute, /reclaimMediaPathsWithDbRecheck/);

    const mediaRoute = readRepoFile("src/app/api/media/[...key]/route.ts");
    assert.doesNotMatch(mediaRoute, /\bor\(/);
    assert.match(mediaRoute, /inArray\(blocks\.localFilePath/);
    assert.match(mediaRoute, /inArray\(blocks\.thumbFilePath/);
    assert.match(mediaRoute, /getCachedMediaSessionUserId/);
    assert.match(mediaRoute, /request\.signal/);
    assert.match(mediaRoute, /nodeStream\.destroy\(\)/);
  });
});
