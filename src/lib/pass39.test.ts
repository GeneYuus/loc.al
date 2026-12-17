import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const REPO_ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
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

describe("Pass 39 — Ultra-Refined Whisper-Subtle 3D iOS Liquid Glass", () => {
  it("defines required semantic tokens and recalibrated 4-theme whisper-subtle 3D liquid glass tokens in globals.css", () => {
    const css = readSrc("src/app/globals.css");

    // Semantic tokens in :root / light and @theme inline
    const lightBlock = extractCssBlock(css, '[data-theme="light"]');
    const themeBlock = extractCssBlock(css, "@theme inline");

    assert.match(lightBlock, /--arena-radius-2:\s*14px;/);
    assert.match(lightBlock, /--arena-radius-pill:\s*9999px;/);
    assert.match(lightBlock, /--arena-surface-hover:\s*var\(--arena-gray-2\);/);
    assert.match(lightBlock, /--arena-danger:\s*var\(--arena-red-3\);/);
    assert.match(lightBlock, /--arena-danger-bg:\s*var\(--arena-red-1\);/);

    assert.match(themeBlock, /--color-arena-surface-hover:\s*var\(--arena-surface-hover\);/);
    assert.match(themeBlock, /--color-arena-danger:\s*var\(--arena-danger\);/);
    assert.match(themeBlock, /--color-arena-danger-bg:\s*var\(--arena-danger-bg\);/);

    // Recalibrated 4-theme glass tokens
    const darkBlock = extractCssBlock(css, '[data-theme="dark"]');
    const dawnBlock = extractCssBlock(css, '[data-theme="dawn"]');
    const duskBlock = extractCssBlock(css, '[data-theme="dusk"]');

    // Light
    assert.match(lightBlock, /--arena-glass-bg:\s*rgba\(255,\s*255,\s*255,\s*0\.68\);/);
    assert.match(lightBlock, /--arena-glass-bg-elevated:\s*rgba\(255,\s*255,\s*255,\s*0\.78\);/);
    assert.match(lightBlock, /--arena-glass-bar-bg:\s*rgba\(255,\s*255,\s*255,\s*0\.64\);/);
    assert.match(lightBlock, /--arena-glass-pill-bg:\s*rgba\(255,\s*255,\s*255,\s*0\.60\);/);
    assert.match(lightBlock, /--arena-glass-border:\s*rgba\(0,\s*0,\s*0,\s*0\.07\);/);
    assert.match(lightBlock, /--arena-glass-rim-top:\s*rgba\(255,\s*255,\s*255,\s*0\.78\);/);
    assert.match(lightBlock, /--arena-glass-bevel-top:\s*rgba\(255,\s*255,\s*255,\s*0\.22\);/);
    assert.match(lightBlock, /--arena-glass-rim-bottom:\s*rgba\(0,\s*0,\s*0,\s*0\.035\);/);
    assert.match(lightBlock, /--arena-scrim:\s*rgba\(15,\s*15,\s*18,\s*0\.24\);/);
    assert.match(lightBlock, /rgba\(255,\s*255,\s*255,\s*0\.14\)\s+0%/);

    // Dark (#000 OLED — zero chalky white outline)
    assert.match(darkBlock, /--arena-glass-bg:\s*rgba\(18,\s*18,\s*20,\s*0\.62\);/);
    assert.match(darkBlock, /--arena-glass-bg-elevated:\s*rgba\(16,\s*16,\s*18,\s*0\.74\);/);
    assert.match(darkBlock, /--arena-glass-bar-bg:\s*rgba\(0,\s*0,\s*0,\s*0\.56\);/);
    assert.match(darkBlock, /--arena-glass-pill-bg:\s*rgba\(18,\s*18,\s*20,\s*0\.52\);/);
    assert.match(darkBlock, /--arena-glass-border:\s*rgba\(255,\s*255,\s*255,\s*0\.08\);/);
    assert.match(darkBlock, /--arena-glass-rim-top:\s*rgba\(255,\s*255,\s*255,\s*0\.11\);/);
    assert.match(darkBlock, /--arena-glass-bevel-top:\s*rgba\(255,\s*255,\s*255,\s*0\.025\);/);
    assert.match(darkBlock, /--arena-glass-rim-bottom:\s*rgba\(255,\s*255,\s*255,\s*0\.035\);/);
    assert.match(darkBlock, /--arena-scrim:\s*rgba\(0,\s*0,\s*0,\s*0\.52\);/);
    assert.match(darkBlock, /rgba\(255,\s*255,\s*255,\s*0\.035\)\s+0%/);

    // Dawn
    assert.match(dawnBlock, /--arena-glass-bg:\s*rgba\(245,\s*241,\s*240,\s*0\.70\);/);
    assert.match(dawnBlock, /--arena-glass-bg-elevated:\s*rgba\(248,\s*244,\s*243,\s*0\.80\);/);
    assert.match(dawnBlock, /--arena-glass-bar-bg:\s*rgba\(245,\s*241,\s*240,\s*0\.66\);/);
    assert.match(dawnBlock, /--arena-glass-pill-bg:\s*rgba\(245,\s*241,\s*240,\s*0\.62\);/);
    assert.match(dawnBlock, /--arena-glass-border:\s*rgba\(52,\s*44,\s*42,\s*0\.08\);/);
    assert.match(dawnBlock, /--arena-glass-rim-top:\s*rgba\(255,\s*253,\s*251,\s*0\.72\);/);
    assert.match(dawnBlock, /--arena-glass-bevel-top:\s*rgba\(255,\s*252,\s*250,\s*0\.20\);/);
    assert.match(dawnBlock, /--arena-glass-rim-bottom:\s*rgba\(52,\s*44,\s*42,\s*0\.045\);/);
    assert.match(dawnBlock, /--arena-scrim:\s*rgba\(52,\s*44,\s*42,\s*0\.22\);/);
    assert.match(dawnBlock, /rgba\(255,\s*252,\s*250,\s*0\.14\)\s+0%/);

    // Dusk
    assert.match(duskBlock, /--arena-glass-bg:\s*rgba\(26,\s*25,\s*34,\s*0\.66\);/);
    assert.match(duskBlock, /--arena-glass-bg-elevated:\s*rgba\(24,\s*23,\s*32,\s*0\.76\);/);
    assert.match(duskBlock, /--arena-glass-bar-bg:\s*rgba\(22,\s*23,\s*30,\s*0\.60\);/);
    assert.match(duskBlock, /--arena-glass-pill-bg:\s*rgba\(28,\s*27,\s*36,\s*0\.56\);/);
    assert.match(duskBlock, /--arena-glass-border:\s*rgba\(231,\s*219,\s*240,\s*0\.09\);/);
    assert.match(duskBlock, /--arena-glass-rim-top:\s*rgba\(231,\s*219,\s*240,\s*0\.13\);/);
    assert.match(duskBlock, /--arena-glass-bevel-top:\s*rgba\(231,\s*219,\s*240,\s*0\.03\);/);
    assert.match(duskBlock, /--arena-glass-rim-bottom:\s*rgba\(231,\s*219,\s*240,\s*0\.04\);/);
    assert.match(duskBlock, /--arena-scrim:\s*rgba\(10,\s*10,\s*16,\s*0\.54\);/);
    assert.match(duskBlock, /rgba\(231,\s*219,\s*240,\s*0\.035\)\s+0%/);

    // Calibrated 0.5px catchlights & 1px 2px bevel across all 4 themes
    for (const block of [lightBlock, darkBlock, dawnBlock, duskBlock]) {
      assert.match(block, /inset 0 0\.5px 0 0 var\(--arena-glass-rim-top\)/);
      assert.match(block, /inset 0 1px 2px 0 var\(--arena-glass-bevel-top\)/);
      assert.match(block, /inset 0 -0\.5px 0 0 var\(--arena-glass-rim-bottom\)/);
      assert.doesNotMatch(block, /brightness\(/);
    }
  });

  it("configures flush .arena-liquid-glass-bar without sheen/top-rim and adds popover-safe .arena-liquid-glass-pill with reduced-transparency degradation", () => {
    const css = readSrc("src/app/globals.css");

    const barBlock = extractCssBlock(css, ".arena-liquid-glass-bar {");
    assert.match(barBlock, /background-image:\s*none;/);
    assert.doesNotMatch(barBlock, /--arena-glass-rim-top/);
    assert.match(barBlock, /inset 0 -0\.5px 0 0 var\(--arena-glass-rim-bottom\)/);
    assert.match(barBlock, /isolation:\s*isolate;/);
    assert.match(barBlock, /contain:\s*style;/);
    assert.doesNotMatch(barBlock, /contain:\s*[^;]*paint/);

    const pillBlock = extractCssBlock(css, ".arena-liquid-glass-pill {");
    assert.match(pillBlock, /background-color:\s*var\(--arena-glass-pill-bg\);/);
    assert.match(pillBlock, /backdrop-filter:\s*var\(--arena-glass-bar-filter\);/);
    assert.match(pillBlock, /box-shadow:\s*var\(--arena-glass-pill-shadow\);/);
    assert.match(pillBlock, /isolation:\s*isolate;/);
    assert.match(pillBlock, /contain:\s*style;/);
    assert.doesNotMatch(pillBlock, /contain:\s*[^;]*paint/);

    const reducedTransparencyBlock = extractCssBlock(
      css,
      "@media (prefers-reduced-transparency: reduce)"
    );
    assert.match(reducedTransparencyBlock, /\.arena-liquid-glass-pill,/);
    assert.match(
      reducedTransparencyBlock,
      /\.arena-liquid-glass-bar,\s*\.arena-liquid-glass-pill\s*\{[\s\S]*?background-color:\s*var\(--arena-bg\);/
    );
  });

  it("maps LiquidGlassSurface pill variant to arena-liquid-glass-pill with zero pointermove or RAF logic", () => {
    const surface = readSrc("src/components/LiquidGlassSurface.tsx");

    assert.match(surface, /pill:\s*"arena-liquid-glass-pill"/);
    assert.match(surface, /cls === "arena-liquid-glass-pill"/);
    assert.doesNotMatch(surface, /pointermove|onPointerMove|mousemove|onMouseMove/);
    assert.doesNotMatch(surface, /requestAnimationFrame|getBoundingClientRect/);
  });

  it("wires transparent glass chrome in EditToggleModal, BlockLightbox modal rail, and TopBar mobile sheets", () => {
    const editModal = readSrc("src/components/EditToggleModal.tsx");
    const lightbox = readSrc("src/components/BlockLightbox.tsx");
    const topBar = readSrc("src/components/TopBar.tsx");

    // EditToggleModal: softened glass dividers & transparent sticky footer
    assert.match(editModal, /border-b border-\[var\(--arena-glass-border\)\]/);
    assert.match(editModal, /border-t border-\[var\(--arena-glass-border\)\]/);
    assert.match(editModal, /border-t border-\[var\(--arena-glass-border\)\] bg-transparent px-5 py-3/);
    assert.doesNotMatch(editModal, /bg-\[var\(--arena-surface\)\]\/55/);

    // BlockLightbox: transparent modal outer wrapper & metadata rail, solid bg-arena-bg on media stage & page mode
    assert.match(
      lightbox,
      /mode === "modal"\s*\?\s*"h-full bg-transparent max-\[520px\]:overflow-y-auto min-\[521px\]:overflow-hidden"\s*:\s*"min-h-\[calc\(100dvh-57px\)\] bg-arena-bg"/
    );
    assert.match(
      lightbox,
      /flex-col items-center justify-center overflow-x-hidden bg-arena-bg min-\[521px\]:h-full/
    );
    assert.match(
      lightbox,
      /<aside[\s\S]*?mode === "modal" \? "bg-transparent" : "bg-arena-bg"/
    );

    // TopBar: subtle glass on mobile popovers anchored mb-3 above variant="pill" dock
    assert.match(
      topBar,
      /key="mobile-create-sheet"[\s\S]*?className="arena-liquid-glass-subtle[^"]*mb-3/
    );
    assert.match(
      topBar,
      /key="mobile-profile-sheet"[\s\S]*?className="arena-liquid-glass-subtle[^"]*mb-3/
    );
    assert.match(topBar, /<LiquidGlassSurface[\s\S]*?variant="pill"/);
  });

  it("enforces strict Canvas vs Chrome purity — zero canvas block cards or channel strips use LiquidGlassSurface or .arena-liquid-glass*", () => {
    const canvasFiles = [
      "src/components/BlockCard.tsx",
      "src/components/HomeWorkspace.tsx",
      "src/components/ProfileWorkspace.tsx",
      "src/components/OfflineVaultWorkspace.tsx",
      "src/components/DiscoveryFeedPanel.tsx",
      "src/components/ChannelWorkspace.tsx",
    ];

    for (const file of canvasFiles) {
      const content = readSrc(file);
      assert.doesNotMatch(
        content,
        /LiquidGlassSurface|arena-liquid-glass/,
        `${file} must keep pure Are.na canvas without LiquidGlassSurface or .arena-liquid-glass*`
      );
    }
  });
});
