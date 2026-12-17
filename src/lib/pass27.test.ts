import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createNoopLiquidGlassController,
  dampStep,
  getLiquidGlassTicker,
  LiquidGlassTicker,
  MAX_DT_SECONDS,
  SCROLL_YIELD_MS,
  SETTLE_EPSILON,
} from "@/lib/liquid-glass-engine";

const ROOT = process.cwd();

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

function extractCssBlock(css: string, selectorHeader: string): string {
  const start = css.indexOf(selectorHeader);
  assert.notEqual(start, -1, `Expected CSS block starting with ${selectorHeader}`);
  const openBrace = css.indexOf("{", start);
  assert.notEqual(openBrace, -1, `Missing opening brace for ${selectorHeader}`);
  let depth = 0;
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) {
        return css.slice(openBrace + 1, i);
      }
    }
  }
  assert.fail(`Unclosed CSS block for ${selectorHeader}`);
}

describe("Pass 27: Native Lagless iOS Liquid Frosted Glass Engine", () => {
  it("dampStep is frame-rate-independent across 60Hz, 120Hz, and 144Hz and clamps large dt", () => {
    const lambda = 14;
    const elapsedSeconds = 0.25;

    const runSteps = (hz: number): number => {
      const steps = Math.round(elapsedSeconds * hz);
      const dt = 1 / hz;
      let value = 0;
      for (let i = 0; i < steps; i++) {
        value = dampStep(value, 100, lambda, dt);
      }
      return value;
    };

    const at60Hz = runSteps(60);
    const at120Hz = runSteps(120);
    const at144Hz = runSteps(144);

    assert.ok(
      Math.abs(at60Hz - at120Hz) < 1e-4,
      `60Hz (${at60Hz}) and 120Hz (${at120Hz}) must converge within 1e-4`
    );
    assert.ok(
      Math.abs(at60Hz - at144Hz) < 1e-4,
      `60Hz (${at60Hz}) and 144Hz (${at144Hz}) must converge within 1e-4`
    );

    // Large dt (e.g. returning from a backgrounded tab) must clamp to MAX_DT_SECONDS (0.05s)
    const afterBackgroundPause = dampStep(0, 100, lambda, 5.0);
    const atMaxDt = dampStep(0, 100, lambda, MAX_DT_SECONDS);
    assert.equal(afterBackgroundPause, atMaxDt);
    assert.ok(afterBackgroundPause < 100, "Clamped background dt must not jump instantaneously to target");

    // Non-positive or invalid dt leaves current value untouched
    assert.equal(dampStep(42, 100, lambda, 0), 42);
    assert.equal(dampStep(42, 100, lambda, -0.1), 42);
    assert.equal(dampStep(42, 100, lambda, Number.NaN), 42);
  });

  it("LiquidGlassTicker wakes on pointer target, enters calm-sleep hibernation when settled, and yields during active scroll windows", () => {
    const harness: {
      clockMs: number;
      nextRafHandle: number;
      cancelledHandles: number;
      scheduledFrame: FrameRequestCallback | null;
      pendingTimer: (() => void) | null;
    } = {
      clockMs: 1000,
      nextRafHandle: 1,
      cancelledHandles: 0,
      scheduledFrame: null,
      pendingTimer: null,
    };

    const ticker = new LiquidGlassTicker({
      now: () => harness.clockMs,
      requestFrame: (cb) => {
        harness.scheduledFrame = cb;
        return harness.nextRafHandle++;
      },
      cancelFrame: () => {
        harness.scheduledFrame = null;
        harness.cancelledHandles++;
      },
      setTimeoutFn: (cb) => {
        harness.pendingTimer = cb;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeoutFn: () => {
        harness.pendingTimer = null;
      },
      attachWindowListeners: false,
      scrollYieldMs: SCROLL_YIELD_MS,
    });

    const applied: Array<{ x: number; y: number }> = [];
    const unregister = ticker.register("modal-1", {
      initialX: 50,
      initialY: 0,
      onApply: (x, y) => applied.push({ x, y }),
    });

    assert.equal(ticker.isHibernating(), true, "Newly registered settled surface must stay hibernated");
    assert.equal(applied.length, 1);

    // Moving pointer wakes the single RAF loop
    ticker.setTarget("modal-1", 85, 35);
    assert.equal(ticker.isHibernating(), false, "Unsettled target must wake RAF loop");
    assert.ok(harness.scheduledFrame !== null);

    // Active touch/wheel scroll immediately pauses updates for 120ms and cancels RAF
    ticker.yieldOnTouchScroll(harness.clockMs);
    assert.equal(ticker.isHibernating(), true, "Active scroll must immediately hibernate RAF");
    assert.equal(ticker.isYielding(harness.clockMs + 40), true);
    assert.equal(harness.cancelledHandles >= 1, true);

    const appliedCountDuringYield = applied.length;
    harness.clockMs += 40;
    const ranDuringYield = ticker.step(harness.clockMs);
    assert.equal(ranDuringYield, false, "step() must skip updates while inside 120ms scroll yield window");
    assert.equal(applied.length, appliedCountDuringYield);

    // After 120ms scroll quiet period, resume timer wakes ticker cleanly
    harness.clockMs += SCROLL_YIELD_MS;
    assert.equal(ticker.isYielding(harness.clockMs), false);
    const resumeCallback = harness.pendingTimer;
    assert.ok(resumeCallback !== null);
    resumeCallback();
    assert.equal(ticker.isHibernating(), false, "Unsettled surface must resume after scroll yield expires");

    // Step frames at 120Hz until settled -> must enter calm-sleep hibernation automatically
    let guard = 0;
    while (!ticker.isHibernating() && guard < 300) {
      harness.clockMs += 1000 / 120;
      const cb = harness.scheduledFrame;
      assert.ok(cb !== null, "Expected scheduled frame while active");
      cb(harness.clockMs);
      guard++;
    }

    assert.equal(ticker.isHibernating(), true, "Ticker must hibernate once |target - current| < 0.001");
    assert.ok(guard > 1 && guard < 300, `Expected smooth convergence before hibernating (took ${guard} frames)`);
    const finalSpot = applied[applied.length - 1]!;
    assert.ok(Math.abs(finalSpot.x - 85) < SETTLE_EPSILON);
    assert.ok(Math.abs(finalSpot.y - 35) < SETTLE_EPSILON);

    unregister();
    ticker.dispose();

    // SSR / no-DOM capability gate returns a zero-overhead no-op controller
    const ssrController = getLiquidGlassTicker();
    assert.equal(ssrController.isNoop, true);
    assert.equal(ssrController.isHibernating(), true);
    assert.equal(createNoopLiquidGlassController().isNoop, true);
  });

  it("globals.css defines 4-theme --arena-blend, calibrated passive backdrop filters, directional rims/sheen, accessibility disablement, and zero blur on grid cells", () => {
    const css = readSource("src/app/globals.css");

    // Verify 4-theme optical blend & calibrated Pass 33 single-pass filters (zero brightness())
    const lightBlock = extractCssBlock(css, '[data-theme="light"]');
    const darkBlock = extractCssBlock(css, '[data-theme="dark"]');
    const dawnBlock = extractCssBlock(css, '[data-theme="dawn"]');
    const duskBlock = extractCssBlock(css, '[data-theme="dusk"]');

    assert.match(lightBlock, /--arena-blend:\s*multiply;/);
    assert.match(lightBlock, /--arena-glass-bar-filter:\s*blur\(20px\)\s+saturate\(160%\);/);
    assert.match(lightBlock, /--arena-glass-popover-filter:\s*blur\(22px\)\s+saturate\(165%\);/);
    assert.match(lightBlock, /--arena-glass-modal-filter:\s*blur\(24px\)\s+saturate\(170%\);/);

    assert.match(dawnBlock, /--arena-blend:\s*multiply;/);
    assert.match(dawnBlock, /--arena-glass-bar-filter:\s*blur\(20px\)\s+saturate\(155%\);/);
    assert.match(dawnBlock, /--arena-glass-popover-filter:\s*blur\(22px\)\s+saturate\(160%\);/);
    assert.match(dawnBlock, /--arena-glass-modal-filter:\s*blur\(24px\)\s+saturate\(165%\);/);

    assert.match(darkBlock, /--arena-blend:\s*screen;/);
    assert.match(darkBlock, /--arena-glass-bar-filter:\s*blur\(20px\)\s+saturate\(150%\);/);
    assert.match(darkBlock, /--arena-glass-popover-filter:\s*blur\(22px\)\s+saturate\(155%\);/);
    assert.match(darkBlock, /--arena-glass-modal-filter:\s*blur\(24px\)\s+saturate\(160%\);/);

    assert.match(duskBlock, /--arena-blend:\s*screen;/);
    assert.match(duskBlock, /--arena-glass-bar-filter:\s*blur\(20px\)\s+saturate\(155%\);/);
    assert.match(duskBlock, /--arena-glass-popover-filter:\s*blur\(22px\)\s+saturate\(160%\);/);
    assert.match(duskBlock, /--arena-glass-modal-filter:\s*blur\(24px\)\s+saturate\(165%\);/);

    // Pure-CSS passive optical FX (Pass 33 retired pointer-chasing reactive sheen)
    assert.doesNotMatch(css, /\.arena-glass-sheen-reactive/);
    assert.doesNotMatch(css, /--glass-spot-x/);

    const reducedTransparencyBlock = extractCssBlock(
      css,
      "@media (prefers-reduced-transparency: reduce)"
    );
    assert.match(reducedTransparencyBlock, /backdrop-filter:\s*none;/);
    assert.match(reducedTransparencyBlock, /background-color:\s*var\(--arena-bg\);/);

    // Strict Canvas vs Chrome boundary: zero backdrop-filter on archival grid cells/tiles
    const blockCellCss = extractCssBlock(css, ".arena-block-cell {");
    const blockGridCss = extractCssBlock(css, ".arena-block-grid {");
    const blockGridCompactCss = extractCssBlock(css, ".arena-block-grid-compact {");
    assert.doesNotMatch(blockCellCss, /backdrop-filter/);
    assert.doesNotMatch(blockGridCss, /backdrop-filter/);
    assert.doesNotMatch(blockGridCompactCss, /backdrop-filter/);
  });

  it("adopts LiquidGlassSurface across elevated chrome while avoiding DOM-capture or WebGL glass bloat", () => {
    const elevatedChromeFiles = [
      "src/components/TopBar.tsx",
      "src/components/VaultOverlayProvider.tsx",
      "src/components/BlockLightbox.tsx",
      "src/components/AddBlockModal.tsx",
      "src/components/NewChannelModal.tsx",
      "src/components/ArenaConnectModal.tsx",
      "src/components/GuestAuthPromptModal.tsx",
      "src/components/settings/AutoPruneQuotaSection.tsx",
      "src/components/ConnectPopover.tsx",
      "src/components/BridgeConnectPopover.tsx",
    ];

    for (const file of elevatedChromeFiles) {
      const content = readSource(file);
      assert.match(
        content,
        /import\s*\{[^}]*LiquidGlassSurface[^}]*\}\s*from\s*"@\/components\/LiquidGlassSurface"/,
        `${file} must import LiquidGlassSurface`
      );
      assert.match(content, /<LiquidGlassSurface\b/, `${file} must render <LiquidGlassSurface>`);
    }

    const topBar = readSource("src/components/TopBar.tsx");
    assert.match(topBar, /as="header"\s+variant="bar"/);
    assert.match(topBar, /variant="popover"/);

    const engine = readSource("src/lib/liquid-glass-engine.ts");
    const surface = readSource("src/components/LiquidGlassSurface.tsx");
    assert.doesNotMatch(engine, /html2canvas|WebGL|three/i);
    assert.doesNotMatch(surface, /html2canvas|WebGL|three/i);
  });
});
