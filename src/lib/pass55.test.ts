import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  paginateRankedCandidates,
  rankDiscoveryCandidates,
  type DiscoveryRankCandidate,
} from "./feed-ranker";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Pass 55 — Stable Segmented Explore Scrolling, Gesture Lightbox Zoom & Are.na Alignment", () => {
  it("keeps discovery ranking invariant across paginated cursor requests when sessionStartedAt freezes intra-session impressions", () => {
    const sessionStart = new Date("2026-12-20T12:00:00.000Z");
    const candidates: DiscoveryRankCandidate[] = Array.from({ length: 48 }, (_, i) => ({
      id: `item-${String(i).padStart(2, "0")}`,
      publishedAt: new Date(sessionStart.getTime() - i * 3_600_000).toISOString(),
      connectionsCount: (i % 5) + 1,
      lastShownAt: null,
      seenCount: 0,
    }));

    const page1Ranked = rankDiscoveryCandidates(candidates, {
      seed: 4242,
      halfLifeDays: 14,
      now: sessionStart,
      sessionStartedAt: sessionStart,
    });
    const page1 = paginateRankedCandidates(page1Ranked, 0, 24);
    const shownIds = new Set(page1.items.map((r) => r.item.id));

    // Simulate server marking page 1 items as shown 2 seconds into the same scroll session
    const mutatedAfterPage1 = candidates.map((c) =>
      shownIds.has(c.id)
        ? {
            ...c,
            lastShownAt: new Date(sessionStart.getTime() + 2_000).toISOString(),
            seenCount: c.seenCount + 1,
          }
        : c
    );

    const page2Ranked = rankDiscoveryCandidates(mutatedAfterPage1, {
      seed: 4242,
      halfLifeDays: 14,
      now: sessionStart,
      sessionStartedAt: sessionStart,
    });
    const page2 = paginateRankedCandidates(page2Ranked, 24, 24);

    // Zero overlap and exact 48/48 coverage across page 1 + page 2
    const combinedIds = [
      ...page1.items.map((r) => r.item.id),
      ...page2.items.map((r) => r.item.id),
    ];
    assert.equal(new Set(combinedIds).size, 48);
    assert.deepEqual(
      page1Ranked.map((r) => r.item.id),
      page2Ranked.map((r) => r.item.id)
    );
  });

  it("supports strictly monotonic newest-first sorting when sort=recent", () => {
    const baseMs = Date.parse("2026-12-20T12:00:00.000Z");
    const candidates: DiscoveryRankCandidate[] = [
      { id: "old", publishedAt: new Date(baseMs - 10_000).toISOString(), connectionsCount: 50, lastShownAt: null, seenCount: 0 },
      { id: "newest", publishedAt: new Date(baseMs).toISOString(), connectionsCount: 0, lastShownAt: null, seenCount: 0 },
      { id: "mid", publishedAt: new Date(baseMs - 5_000).toISOString(), connectionsCount: 10, lastShownAt: null, seenCount: 0 },
    ];

    const sorted = rankDiscoveryCandidates(candidates, {
      seed: 99,
      sort: "recent",
    });
    assert.deepEqual(
      sorted.map((r) => r.item.id),
      ["newest", "mid", "old"]
    );
  });

  it("uses append-only Explore segments, stable asOf snapshots, non-destructive Are.na appends, and quiet single-line Are.na captions", () => {
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");
    const route = readSrc("src/app/api/feed/discovery/route.ts");

    assert.match(discovery, /sessionAsOfRef/);
    assert.match(discovery, /inFlightPageRef/);
    assert.match(discovery, /orderedEntries/);
    assert.match(discovery, /asOf:\s*String\(/);
    assert.match(discovery, /BlockHoverOverlay/);
    assert.match(discovery, /arena-block-grid/);
    assert.doesNotMatch(discovery, /setReloadTick/);

    assert.match(route, /searchParams\.get\("asOf"\)/);
    assert.match(route, /searchParams\.get\("sort"\)/);
    assert.match(route, /sessionStartedAt:/);
  });

  it("replaces Lightbox zoom & Pixels buttons with desktop scroll-to-zoom, mobile pinch-to-zoom, and click-to-reset zoom readout", () => {
    const zoomStage = readSrc("src/components/viewers/ZoomPanImageStage.tsx");
    const lightbox = readSrc("src/components/BlockLightbox.tsx");

    // Removed toolbar buttons & Pixels toggle
    assert.doesNotMatch(zoomStage, /aria-label="Image zoom controls"/);
    assert.doesNotMatch(zoomStage, /<span>Pixels<\/span>/);
    assert.doesNotMatch(zoomStage, /aria-label="Zoom in"/);
    assert.doesNotMatch(zoomStage, /aria-label="Zoom out"/);

    // Direct non-passive desktop wheel + mobile two-finger pinch
    assert.match(zoomStage, /addEventListener\("wheel",\s*handleNativeWheel,\s*\{\s*passive:\s*false\s*\}/);
    assert.match(zoomStage, /addEventListener\("touchstart",\s*handleTouchStart,\s*\{\s*passive:\s*false\s*\}/);
    assert.match(zoomStage, /addEventListener\("touchmove",\s*handleTouchMove,\s*\{\s*passive:\s*false\s*\}/);
    assert.match(zoomStage, /getTouchDistance/);
    assert.match(zoomStage, /getTouchMidpoint/);

    // Quiet inline zoom readout with click-to-reset
    assert.match(zoomStage, /\{displayPercent\}%/);
    assert.match(zoomStage, /title="Reset zoom to fit"/);

    // Multi-touch guard in BlockLightbox so pinch never triggers prev/next swipe
    assert.match(lightbox, /e\.touches\.length > 1/);
  });

  it("locks TopBar search axis to fluid .arena-page-shell margins and aligns Are.na breadcrumb & filter rail proportions", () => {
    const css = readSrc("src/app/globals.css");
    const topBar = readSrc("src/components/TopBar.tsx");
    const home = readSrc("src/components/HomeWorkspace.tsx");
    const rail = readSrc("src/components/ArenaFilterRail.tsx");

    const shellBlock = css.slice(
      css.indexOf(".arena-page-shell {"),
      css.indexOf("}", css.indexOf(".arena-page-shell {")) + 1
    );
    assert.doesNotMatch(shellBlock, /max-width:\s*1440px/);
    assert.match(topBar, /px-\[var\(--arena-topbar-px\)\]/);
    assert.match(topBar, /items-center gap-5/);
    assert.match(home, /className="text-arena-fg-muted transition-colors duration-\[220ms\] ease-\[cubic-bezier\(0\.32,0\.72,0,1\)\] hover:text-arena-fg"/);
    assert.match(rail, /space-y-0\.5 border-l border-arena-border\/80 pl-3/);
  });
});
