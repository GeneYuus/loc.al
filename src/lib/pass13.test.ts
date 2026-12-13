import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  computeDiscoveryCacheGcPlan,
  executeEphemeralFileEviction,
  isEphemeralDiscoveryThumbPath,
  resolveEphemeralCachePath,
  type DiscoveryCacheGcCandidate,
} from "./cache-budget";
import { validateMinifluxBaseUrl } from "./discovery-miniflux";
import {
  computeNoveltyFactor,
  computeRecencyDecay,
  paginateRankedCandidates,
  rankDiscoveryCandidates,
  type DiscoveryRankCandidate,
} from "./feed-ranker";
import { SsrfBlockedError } from "./scraper";

const DAY_MS = 24 * 60 * 60 * 1000;

function makeCandidate(
  id: string,
  daysOld: number,
  opts?: {
    connectionsCount?: number;
    lastShownHoursAgo?: number | null;
    seenCount?: number;
    nowMs?: number;
  }
): DiscoveryRankCandidate {
  const nowMs = opts?.nowMs ?? Date.UTC(2026, 5, 1, 12, 0, 0);
  const publishedAt = new Date(nowMs - daysOld * DAY_MS);
  const lastShownAt =
    opts?.lastShownHoursAgo != null
      ? new Date(nowMs - opts.lastShownHoursAgo * 60 * 60 * 1000)
      : null;

  return {
    id,
    publishedAt,
    connectionsCount: opts?.connectionsCount ?? 1,
    lastShownAt,
    seenCount: opts?.seenCount ?? (lastShownAt ? 1 : 0),
  };
}

describe("Pass 13: Recency-skewed Discovery ranker", () => {
  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const nowDate = new Date(nowMs);

  it("favors newer items on average while preserving seeded serendipity and deterministic cursor pagination", () => {
    const candidates: DiscoveryRankCandidate[] = [];
    for (let i = 0; i < 30; i++) {
      candidates.push(makeCandidate(`fresh-${i}`, 1 + (i % 4), { nowMs }));
      candidates.push(makeCandidate(`archive-${i}`, 45 + (i % 30), { nowMs }));
    }

    const rankedA = rankDiscoveryCandidates(candidates, {
      seed: 20260601,
      halfLifeDays: 14,
      now: nowDate,
    });
    const rankedB = rankDiscoveryCandidates(candidates, {
      seed: 20260601,
      halfLifeDays: 14,
      now: nowDate,
    });
    const rankedC = rankDiscoveryCandidates(candidates, {
      seed: 20260602,
      halfLifeDays: 14,
      now: nowDate,
    });

    // Deterministic for identical seed
    assert.deepEqual(
      rankedA.map((r) => r.item.id),
      rankedB.map((r) => r.item.id)
    );
    // Different seed produces distinct ordering (serendipity)
    assert.notDeepEqual(
      rankedA.map((r) => r.item.id),
      rankedC.map((r) => r.item.id)
    );

    // Top 20 should heavily skew toward fresh items on average
    const freshInTop20 = rankedA
      .slice(0, 20)
      .filter((r) => r.item.id.startsWith("fresh-")).length;
    assert.ok(freshInTop20 >= 15, `expected >= 15 fresh items, got ${freshInTop20}`);

    // Recency decay curve checks
    assert.ok(Math.abs(computeRecencyDecay(new Date(nowMs), 14, nowMs) - 1) < 1e-5);
    assert.ok(
      Math.abs(computeRecencyDecay(new Date(nowMs - 14 * DAY_MS), 14, nowMs) - 0.5) <
        1e-5
    );
    assert.ok(
      Math.abs(computeRecencyDecay(new Date(nowMs - 28 * DAY_MS), 14, nowMs) - 0.25) <
        1e-5
    );

    // Stable cursor pagination with zero duplicates across pages
    const page1 = paginateRankedCandidates(rankedA, 0, 24);
    assert.equal(page1.items.length, 24);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.nextCursor, 24);

    const page2 = paginateRankedCandidates(rankedA, page1.nextCursor!, 24);
    assert.equal(page2.items.length, 24);
    assert.equal(page2.hasMore, true);
    assert.equal(page2.nextCursor, 48);

    const page3 = paginateRankedCandidates(rankedA, page2.nextCursor!, 24);
    assert.equal(page3.items.length, 12);
    assert.equal(page3.hasMore, false);
    assert.equal(page3.nextCursor, null);

    const allIds = [...page1.items, ...page2.items, ...page3.items].map(
      (entry) => entry.item.id
    );
    assert.equal(new Set(allIds).size, 60);
  });

  it("applies novelty cooldown to demote items shown within 24h and 72h", () => {
    const unseenFactor = computeNoveltyFactor(null, 0, nowMs);
    const shown6hFactor = computeNoveltyFactor(
      new Date(nowMs - 6 * 60 * 60 * 1000),
      1,
      nowMs
    );
    const shown48hFactor = computeNoveltyFactor(
      new Date(nowMs - 48 * 60 * 60 * 1000),
      1,
      nowMs
    );
    const shown5dFactor = computeNoveltyFactor(
      new Date(nowMs - 120 * 60 * 60 * 1000),
      1,
      nowMs
    );

    assert.equal(unseenFactor, 1);
    assert.ok(shown6hFactor < 0.2, `expected shown6hFactor < 0.2, got ${shown6hFactor}`);
    assert.ok(
      shown48hFactor > shown6hFactor && shown48hFactor < 0.6,
      `expected shown48hFactor in (${shown6hFactor}, 0.6), got ${shown48hFactor}`
    );
    assert.ok(
      shown5dFactor > shown48hFactor && shown5dFactor <= 1,
      `expected shown5dFactor > shown48hFactor, got ${shown5dFactor}`
    );

    const recentSeen = makeCandidate("seen-just-now", 1, {
      lastShownHoursAgo: 2,
      seenCount: 1,
      nowMs,
    });
    const unseenPeer = makeCandidate("unseen-peer", 1, {
      lastShownHoursAgo: null,
      seenCount: 0,
      nowMs,
    });

    const ranked = rankDiscoveryCandidates([recentSeen, unseenPeer], {
      seed: 424242,
      halfLifeDays: 14,
      now: nowDate,
    });

    assert.equal(ranked[0]?.item.id, "unseen-peer");
    assert.equal(ranked[1]?.item.id, "seen-just-now");
  });
});

describe("Pass 13: Bounded ephemeral cache LRU GC & permanent vault isolation", () => {
  it("triggers GC only above 95% and evicts oldest least-recently-shown thumbnails down to 85%", () => {
    const maxBytes = 1000;
    const baseEntries: DiscoveryCacheGcCandidate[] = [
      {
        id: "1",
        thumbPath: "discovery-cache/aa/item-1.webp",
        thumbBytes: 300,
        lastShownAt: new Date("2026-01-01T00:00:00Z"),
        fetchedAt: new Date("2026-01-01T00:00:00Z"),
      },
      {
        id: "2",
        thumbPath: "discovery-cache/bb/item-2.webp",
        thumbBytes: 300,
        lastShownAt: new Date("2026-02-01T00:00:00Z"),
        fetchedAt: new Date("2026-02-01T00:00:00Z"),
      },
      {
        id: "3",
        thumbPath: "discovery-cache/cc/item-3.webp",
        thumbBytes: 300,
        lastShownAt: new Date("2026-03-01T00:00:00Z"),
        fetchedAt: new Date("2026-03-01T00:00:00Z"),
      },
    ];

    // 900 / 1000 = 90% (< 95%) -> should NOT trigger
    const belowPlan = computeDiscoveryCacheGcPlan(baseEntries, maxBytes);
    assert.equal(belowPlan.triggered, false);
    assert.deepEqual(belowPlan.evictIds, []);

    // 980 / 1000 = 98% (>= 95%) -> should evict oldest down to <= 850
    const overEntries: DiscoveryCacheGcCandidate[] = [
      ...baseEntries,
      {
        id: "4",
        thumbPath: "discovery-cache/dd/item-4.webp",
        thumbBytes: 80,
        lastShownAt: new Date("2026-04-01T00:00:00Z"),
        fetchedAt: new Date("2026-04-01T00:00:00Z"),
      },
    ];
    const overPlan = computeDiscoveryCacheGcPlan(overEntries, maxBytes);
    assert.equal(overPlan.triggered, true);
    assert.deepEqual(overPlan.evictIds, ["1"]);
    assert.ok(
      overPlan.projectedBytesAfter <= 850,
      `expected projectedBytesAfter <= 850, got ${overPlan.projectedBytesAfter}`
    );
  });

  it("strictly protects permanent vault paths (sha256/ and thumbs/) from ephemeral eviction", async () => {
    assert.equal(isEphemeralDiscoveryThumbPath("discovery-cache/ab/foo.webp"), true);
    assert.equal(isEphemeralDiscoveryThumbPath("sha256/ab/permanent.jpg"), false);
    assert.equal(isEphemeralDiscoveryThumbPath("thumbs/ab/permanent.webp"), false);
    assert.equal(
      isEphemeralDiscoveryThumbPath("discovery-cache/../sha256/permanent.jpg"),
      false
    );

    const tmpRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "loc-al-pass13-cache-")
    );
    try {
      const permanentDir = path.join(tmpRoot, "sha256", "aa");
      const ephemeralDir = path.join(tmpRoot, "discovery-cache", "bb");
      await fs.mkdir(permanentDir, { recursive: true });
      await fs.mkdir(ephemeralDir, { recursive: true });

      const permanentFile = path.join(permanentDir, "vault-photo.jpg");
      const ephemeralFile = path.join(ephemeralDir, "ephemeral.webp");
      await fs.writeFile(permanentFile, Buffer.from("permanent-vault-bytes"));
      await fs.writeFile(ephemeralFile, Buffer.from("ephemeral-thumb-bytes"));

      assert.throws(() =>
        resolveEphemeralCachePath("sha256/aa/vault-photo.jpg", tmpRoot)
      );
      assert.equal(
        resolveEphemeralCachePath("discovery-cache/bb/ephemeral.webp", tmpRoot),
        ephemeralFile
      );

      const evicted = await executeEphemeralFileEviction(
        ["sha256/aa/vault-photo.jpg", "discovery-cache/bb/ephemeral.webp"],
        tmpRoot
      );
      assert.equal(evicted.deletedFiles, 1);
      assert.deepEqual(evicted.skippedPaths, ["sha256/aa/vault-photo.jpg"]);

      // Permanent vault asset MUST still exist untouched
      const permStat = await fs.stat(permanentFile);
      assert.equal(permStat.isFile(), true);

      // Ephemeral file MUST be deleted
      let ephemeralExists = true;
      try {
        await fs.stat(ephemeralFile);
      } catch {
        ephemeralExists = false;
      }
      assert.equal(ephemeralExists, false);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("Pass 13: Miniflux SSRF validation & AUP worker compliance", () => {
  it("allows http://miniflux:8080 and blocks loopback/link-local metadata targets", async () => {
    const dockerInternal = await validateMinifluxBaseUrl("http://miniflux:8080");
    assert.equal(dockerInternal, "http://miniflux:8080");

    await assert.rejects(
      () => validateMinifluxBaseUrl("http://169.254.169.254/latest/meta-data/"),
      SsrfBlockedError
    );
    await assert.rejects(
      () => validateMinifluxBaseUrl("http://127.0.0.1:8080"),
      SsrfBlockedError
    );
    await assert.rejects(
      () => validateMinifluxBaseUrl("http://localhost:8080"),
      SsrfBlockedError
    );
    await assert.rejects(
      () => validateMinifluxBaseUrl("file:///etc/passwd"),
      /http:\/\/ or https:\/\//
    );
  });

  it("registers daily discovery-cache-gc and discovery-miniflux-sync jobs with zero background Are.na discovery crawling", async () => {
    const queueSrc = await fs.readFile(
      path.join(process.cwd(), "src/lib/queue.ts"),
      "utf8"
    );
    const workerSrc = await fs.readFile(
      path.join(process.cwd(), "src/worker/index.ts"),
      "utf8"
    );

    assert.ok(queueSrc.includes("discovery-cache-gc"));
    assert.ok(queueSrc.includes("discovery-miniflux-sync"));
    assert.ok(workerSrc.includes("discovery-cache-gc"));
    assert.ok(workerSrc.includes("discovery-miniflux-sync"));

    // Ensure no background Are.na discovery crawler job exists
    assert.ok(!queueSrc.includes("discovery-arena-crawl"));
    assert.ok(!workerSrc.includes("discovery-arena-crawl"));
    assert.ok(!workerSrc.includes("cacheViewedArenaBlocks"));
  });
});
