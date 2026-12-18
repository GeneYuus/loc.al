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

    // Restrained monochrome 4-theme Specular FX tokens (aligned Pass 45)
    for (const block of [lightBlock, darkBlock, dawnBlock, duskBlock]) {
      assert.match(block, /--spec-popover-bg:/);
      assert.match(block, /--spec-modal-bg:/);
      assert.match(block, /--spec-pill-bg:/);
      assert.match(block, /--spec-border:/);
      assert.match(block, /--spec-rim-top:/);
      assert.match(block, /--spec-rim-side:/);
      assert.match(block, /--spec-rim-bottom:/);
      assert.match(block, /--spec-sheen-peak:/);
      assert.match(block, /--spec-sheen-mid:/);
      assert.match(block, /--arena-scrim:/);
      assert.doesNotMatch(block, /inset 0 1px 2px/);
      assert.doesNotMatch(block, /brightness\(/);
    }
  });

  it("configures popover-safe .arena-spec-pill and .arena-liquid-glass-pill with reduced-transparency degradation", () => {
    const css = readSrc("src/app/globals.css");

    const specPillBlock = extractCssBlock(css, ".arena-spec-pill {");
    assert.match(specPillBlock, /background-color:\s*var\(--spec-pill-bg\);/);
    assert.match(specPillBlock, /backdrop-filter:\s*var\(--spec-pill-filter\);/);
    assert.match(specPillBlock, /box-shadow:\s*var\(--spec-shadow-pill\);/);
    assert.match(specPillBlock, /contain:\s*style;/);
    assert.doesNotMatch(specPillBlock, /contain:\s*[^;]*paint/);

    const pillBlock = extractCssBlock(css, ".arena-liquid-glass-pill {");
    assert.match(pillBlock, /background-color:\s*var\(--spec-pill-bg\);/);
    assert.match(pillBlock, /backdrop-filter:\s*var\(--spec-pill-filter\);/);
    assert.match(pillBlock, /box-shadow:\s*var\(--spec-shadow-pill\);/);
    assert.match(pillBlock, /isolation:\s*isolate;/);
    assert.match(pillBlock, /contain:\s*style;/);
    assert.doesNotMatch(pillBlock, /contain:\s*[^;]*paint/);

    const reducedTransparencyBlock = extractCssBlock(
      css,
      "@media (prefers-reduced-transparency: reduce)"
    );
    assert.match(reducedTransparencyBlock, /\.arena-spec-pill,/);
    assert.match(reducedTransparencyBlock, /\.arena-liquid-glass-pill\s*\{/);
    assert.match(reducedTransparencyBlock, /background-color:\s*var\(--arena-bg\);/);
  });

  it("maps LiquidGlassSurface pill variant to arena-spec-surface arena-spec-pill and delegates opt-in sheen to useSpecularSheen", () => {
    const surface = readSrc("src/components/LiquidGlassSurface.tsx");

    assert.match(surface, /pill:\s*"arena-spec-surface arena-spec-pill"/);
    assert.match(surface, /cls === "arena-spec-pill"/);
    assert.match(surface, /useSpecularSheen\(internalRef,\s*specularSheen\)/);
    assert.doesNotMatch(surface, /pointermove|onPointerMove|mousemove|onMouseMove/);
    assert.doesNotMatch(surface, /requestAnimationFrame|getBoundingClientRect/);
  });

  it("wires restrained glass chrome in EditToggleModal and TopBar mobile sheets, and pure matte BlockLightbox", () => {
    const editModal = readSrc("src/components/EditToggleModal.tsx");
    const lightbox = readSrc("src/components/BlockLightbox.tsx");
    const topBar = readSrc("src/components/TopBar.tsx");

    // EditToggleModal: softened glass dividers & transparent sticky footer
    assert.match(editModal, /border-b border-\[var\(--arena-glass-border\)\]/);
    assert.match(editModal, /border-t border-\[var\(--arena-glass-border\)\]/);
    assert.match(editModal, /border-t border-\[var\(--arena-glass-border\)\] bg-transparent px-5 py-3/);
    assert.doesNotMatch(editModal, /bg-\[var\(--arena-surface\)\]\/55/);

    // BlockLightbox: pure matte Are.na shell & inspector rail (zero glass/blur)
    assert.doesNotMatch(lightbox, /LiquidGlassSurface/);
    assert.match(
      lightbox,
      /flex-col items-center justify-center overflow-x-hidden bg-arena-bg min-\[521px\]:h-full/
    );
    assert.match(lightbox, /<aside[\s\S]*?bg-arena-bg/);

    // TopBar: floating specular popovers anchored mb-3 above variant="pill" dock
    assert.match(
      topBar,
      /key="mobile-create-sheet"[\s\S]*?variant="popover"[\s\S]*?mb-3/
    );
    assert.match(
      topBar,
      /key="mobile-profile-sheet"[\s\S]*?variant="popover"[\s\S]*?mb-3/
    );
    assert.match(topBar, /<LiquidGlassSurface[\s\S]*?variant="pill"[\s\S]*?specularSheen/);
  });

  it("enforces strict Canvas vs Chrome purity — zero canvas block cards or channel strips use LiquidGlassSurface, .arena-liquid-glass*, or .arena-spec-surface", () => {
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
        /LiquidGlassSurface|arena-liquid-glass|arena-spec-surface/,
        `${file} must keep pure Are.na canvas without LiquidGlassSurface, .arena-liquid-glass*, or .arena-spec-surface`
      );
    }
  });
});
