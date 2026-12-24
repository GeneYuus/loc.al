import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { attachSpecularSheen, stepSpecularDamping } from "./specular-fx";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function extractCssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `Expected CSS selector "${selector}" to exist`);
  const braceStart = css.indexOf("{", start);
  assert.notEqual(braceStart, -1);
  let depth = 0;
  for (let i = braceStart; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(braceStart, i + 1);
    }
  }
  throw new Error(`Unclosed CSS block for "${selector}"`);
}

describe("Pass 72: Unified Feed, Interruptible Reversal Motion & Are.na Archival Refinement", () => {
  it("removes All / Network / My Activity feed source toggles and merges local + Are.na unconditionally", () => {
    const home = readSrc("src/components/HomeWorkspace.tsx");

    // Source toggle UI and state are completely gone
    assert.doesNotMatch(home, /FeedSourceFilter/);
    assert.doesNotMatch(home, /Filter feed source/);
    assert.doesNotMatch(home, /My Activity/);
    assert.doesNotMatch(home, /home-feed-source/);
    assert.doesNotMatch(home, /effectiveSourceFilter/);

    // Unified merge runs unconditionally with "all"
    assert.match(home, /mergeUnifiedFeedItems\(feedGroups,\s*activeArenaFeedItems,\s*"all"\)/);
    assert.match(home, /viewKey=\{activeView === "explore" \? "explore" : "feed"\}/);

    // Calmed Are.na editorial headers (no redundant "· Are.na" suffix) and quiet single-line block captions
    assert.doesNotMatch(home, /· Are\.na/);
    assert.doesNotMatch(home, /\{authorLabel\}\s*·\s*\{effectiveType\}/);
    assert.doesNotMatch(home, /\{authorLabel\}\s*·\s*\{block\.type\}/);
    assert.match(home, /text-\[1\.75rem\] leading-\[1\.25\] font-medium tracking-\[-0\.015em\] md:text-\[2rem\]/);
    assert.match(home, /divide-y divide-arena-border\/65/);
  });

  it("stepSpecularDamping converges monotonically with zero overshoot and smooth mid-flight reversal", () => {
    // At dt === 0, position does not move
    assert.equal(stepSpecularDamping(10, 90, 0, 52), 10);

    // At dt === halfLifeMs, value moves exactly halfway to target
    const half = stepSpecularDamping(0, 100, 52, 52);
    assert.ok(Math.abs(half - 50) < 1e-6, `Expected ~50 at 1 half-life, got ${half}`);

    // Monotonic approach without overshoot across many frames
    let v = 0;
    for (let i = 0; i < 40; i += 1) {
      const next = stepSpecularDamping(v, 100, 16, 52);
      assert.ok(next >= v && next <= 100, `Expected monotonic approach within [0,100], got ${next}`);
      v = next;
    }
    assert.ok(v > 99.5, `Expected convergence near 100, got ${v}`);

    // Mid-flight reversal moves smoothly back toward the new target without snapping
    const mid = stepSpecularDamping(0, 100, 32, 52);
    const reversed = stepSpecularDamping(mid, 0, 16, 52);
    assert.ok(reversed < mid && reversed > 0, `Expected smooth reversal between 0 and ${mid}, got ${reversed}`);
  });

  it("attachSpecularSheen glides from live coordinates on mid-fade re-entry instead of teleporting and stops rAF once settled", () => {
    const listeners = new Map<string, Array<(ev: unknown) => void>>();
    const cssVars = new Map<string, string>();
    const attrs = new Map<string, string>();

    const mockEl = {
      setAttribute(name: string, val: string) {
        attrs.set(name, val);
      },
      removeAttribute(name: string) {
        attrs.delete(name);
      },
      style: {
        setProperty(name: string, val: string) {
          cssVars.set(name, val);
        },
        removeProperty(name: string) {
          cssVars.delete(name);
        },
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 200, height: 100 };
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        const list = listeners.get(type) ?? [];
        listeners.set(
          type,
          list.filter((item) => item !== fn)
        );
      },
    } as unknown as HTMLElement;

    let now = 1000;
    let nextRafId = 1;
    const rafQueue = new Map<number, (ts: number) => void>();

    const origWindow = globalThis.window;

    const mockRaf = (cb: (ts: number) => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    };
    const mockCancelRaf = (id: number) => {
      rafQueue.delete(id);
    };

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        matchMedia: (q: string) => ({
          matches: q.includes("pointer: fine"),
        }),
        requestAnimationFrame: mockRaf,
        cancelAnimationFrame: mockCancelRaf,
      },
    });

    function stepFrame(dtMs: number) {
      now += dtMs;
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) {
        cb(now);
      }
    }

    function dispatch(type: string, ev: Record<string, unknown> = {}) {
      for (const fn of listeners.get(type) ?? []) {
        fn(ev);
      }
    }

    try {
      const cleanup = attachSpecularSheen(mockEl);
      assert.equal(attrs.get("data-spec-reactive"), "true");

      // 1. Initial pointerenter while invisible (currentActive === 0) snaps position cleanly to (20%, 50%)
      dispatch("pointerenter", { pointerType: "mouse", clientX: 40, clientY: 50 });
      stepFrame(16);
      const x1 = Number.parseFloat(cssVars.get("--spec-x") ?? "0");
      const a1 = Number.parseFloat(cssVars.get("--spec-active") ?? "0");
      assert.ok(Math.abs(x1 - 20) < 0.5, `Initial enter should start at 20%, got ${x1}`);
      assert.ok(a1 > 0.1, `Active should ramp up smoothly, got ${a1}`);

      // Settle fully at active=1, x=20%
      for (let i = 0; i < 40; i += 1) stepFrame(16);
      assert.equal(rafQueue.size, 0, "rAF loop must auto-stop when settled");

      // 2. pointerleave begins fading out; advance 2 frames so sheen is mid-fade (visible)
      dispatch("pointerleave");
      stepFrame(16);
      stepFrame(16);
      const aMidFade = Number.parseFloat(cssVars.get("--spec-active") ?? "0");
      assert.ok(aMidFade > 0.2 && aMidFade < 0.95, `Expected mid-fade active, got ${aMidFade}`);

      // 3. Mouse re-enters at the opposite edge (x=180 -> 90%) mid-fade
      dispatch("pointerenter", { pointerType: "mouse", clientX: 180, clientY: 50 });
      stepFrame(16);
      const xAfterReenter = Number.parseFloat(cssVars.get("--spec-x") ?? "0");
      assert.ok(
        xAfterReenter > 25 && xAfterReenter < 55,
        `Re-entering mid-fade must glide from ~20% toward 90% without teleporting, got ${xAfterReenter}%`
      );

      // 4. pointerleave and let fade complete -> rAF loop stops completely
      dispatch("pointerleave");
      for (let i = 0; i < 60; i += 1) stepFrame(16);
      assert.equal(rafQueue.size, 0, "rAF loop must stop after fade-out settles");
      assert.equal(cssVars.get("--spec-active"), "0");

      cleanup();
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: origWindow,
      });
    }
  });

  it("upgrades ArenaFilterRail gliding dots to damped rAF motion without competing CSS transform transitions", () => {
    const rail = readSrc("src/components/ArenaFilterRail.tsx");

    assert.match(rail, /import\s*\{\s*stepSpecularDamping\s*\}\s*from\s*"@\/lib\/specular-fx"/);
    assert.match(rail, /function useGlidingIndicator\(/);
    assert.match(rail, /useGlidingIndicator\(\s*dotRef,\s*measureSubTop/);
    assert.match(rail, /useGlidingIndicator\(\s*desktopDotRef,\s*measureDesktopTop/);

    // Competing CSS transform transitions on gliding dots must be gone (rAF drives translate3d smoothly)
    assert.doesNotMatch(rail, /transition-\[transform,opacity\]/);
    assert.match(rail, /transition-opacity duration-\[180ms\] ease-\[cubic-bezier\(0\.32,0\.72,0,1\)\]/);
  });

  it("applies symmetric cubic-bezier(0.32,0.72,0,1) reversal curves across hover scrims, tiles, cards, transitions, and TopBar", () => {
    const overlay = readSrc("src/components/BlockHoverOverlay.tsx");
    const tile = readSrc("src/components/ArenaChannelTile.tsx");
    const blockCard = readSrc("src/components/BlockCard.tsx");
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");
    const smooth = readSrc("src/components/SmoothTransitions.tsx");
    const topBar = readSrc("src/components/TopBar.tsx");

    assert.match(overlay, /from-black\/32 via-black\/18 to-black\/60/);
    assert.match(overlay, /transition-opacity duration-\[230ms\] ease-\[cubic-bezier\(0\.32,0\.72,0,1\)\]/);
    assert.match(tile, /duration-\[220ms\] ease-\[cubic-bezier\(0\.32,0\.72,0,1\)\]/);
    assert.match(blockCard, /duration-\[220ms\] ease-\[cubic-bezier\(0\.32,0\.72,0,1\)\]/);
    assert.match(discovery, /duration-\[220ms\] ease-\[cubic-bezier\(0\.32,0\.72,0,1\)\]/);
    assert.match(smooth, /duration-\[240ms\] ease-\[cubic-bezier\(0\.32,0\.72,0,1\)\]/);
    assert.match(smooth, /duration-\[220ms\] ease-\[cubic-bezier\(0\.32,0\.72,0,1\)\]/);
    assert.match(topBar, /duration-\[220ms\] ease-\[cubic-bezier\(0\.32,0\.72,0,1\)\]/);
  });

  it("flattens floating chrome to matte-vellum glass across all 4 themes and removes competing sheen opacity transition", () => {
    const css = readSrc("src/app/globals.css");

    for (const selector of [
      '[data-theme="light"]',
      '[data-theme="dark"]',
      '[data-theme="dawn"]',
      '[data-theme="dusk"]',
    ]) {
      const block = extractCssBlock(css, selector);
      assert.match(block, /--spec-popover-bg:\s*rgba\([^)]+,\s*0\.94\);/);
      assert.match(block, /--spec-modal-bg:\s*rgba\([^)]+,\s*0\.96\);/);
      assert.match(block, /--spec-popover-filter:\s*blur\(10px\)\s+saturate\(104%\);/);
      assert.match(block, /--spec-modal-filter:\s*blur\(12px\)\s+saturate\(105%\);/);
      assert.match(block, /--spec-pill-filter:\s*blur\(10px\)\s+saturate\(104%\);/);
    }

    const sheenAfter = extractCssBlock(
      css,
      '.arena-spec-surface[data-spec-reactive="true"]::after {'
    );
    assert.doesNotMatch(sheenAfter, /transition:\s*opacity/);
    assert.match(sheenAfter, /opacity:\s*var\(--spec-active,\s*0\);/);

    const blockFrame = extractCssBlock(css, ".arena-block-frame {");
    assert.match(blockFrame, /cubic-bezier\(0\.32,\s*0\.72,\s*0,\s*1\)/);
  });
});
