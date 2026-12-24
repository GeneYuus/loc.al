import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  computeSpecularCoords,
  supportsPointerSpecular,
} from "@/lib/specular-fx";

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

describe("Pass 27 (evolved Pass 45): Restrained Frosted Glass & Optical Specular FX", () => {
  it("specular-fx clamps pointer coordinates safely and gates pointer sheen on capability & accessibility queries", () => {
    assert.deepEqual(
      computeSpecularCoords(50, 25, { left: 0, top: 0, width: 100, height: 100 }),
      { xPct: 50, yPct: 25 }
    );
    assert.deepEqual(
      computeSpecularCoords(-40, 220, { left: 10, top: 10, width: 100, height: 100 }),
      { xPct: 0, yPct: 100 }
    );
    assert.deepEqual(
      computeSpecularCoords(50, 50, { left: 0, top: 0, width: 0, height: 0 }),
      { xPct: 50, yPct: 0 }
    );

    // SSR / no-DOM capability gate returns false
    assert.equal(supportsPointerSpecular(null), false);
    assert.equal(
      supportsPointerSpecular({
        matchMedia: (q) => ({ matches: q === "(pointer: fine)" }),
      }),
      true
    );
  });

  it("globals.css defines 4-theme --arena-blend, monochrome frosted filters, Fresnel rims, accessibility disablement, and zero blur on grid cells", () => {
    const css = readSource("src/app/globals.css");

    const lightBlock = extractCssBlock(css, '[data-theme="light"]');
    const darkBlock = extractCssBlock(css, '[data-theme="dark"]');
    const dawnBlock = extractCssBlock(css, '[data-theme="dawn"]');
    const duskBlock = extractCssBlock(css, '[data-theme="dusk"]');

    assert.match(lightBlock, /--arena-blend:\s*multiply;/);
    assert.match(lightBlock, /--spec-popover-filter:\s*blur\(10px\)\s+saturate\(104%\);/);
    assert.match(lightBlock, /--spec-modal-filter:\s*blur\(12px\)\s+saturate\(105%\);/);

    assert.match(dawnBlock, /--arena-blend:\s*multiply;/);
    assert.match(dawnBlock, /--spec-popover-filter:\s*blur\(10px\)\s+saturate\(104%\);/);
    assert.match(dawnBlock, /--spec-modal-filter:\s*blur\(12px\)\s+saturate\(105%\);/);

    assert.match(darkBlock, /--arena-blend:\s*screen;/);
    assert.match(darkBlock, /--spec-popover-filter:\s*blur\(10px\)\s+saturate\(104%\);/);
    assert.match(darkBlock, /--spec-modal-filter:\s*blur\(12px\)\s+saturate\(105%\);/);

    assert.match(duskBlock, /--arena-blend:\s*screen;/);
    assert.match(duskBlock, /--spec-popover-filter:\s*blur\(10px\)\s+saturate\(104%\);/);
    assert.match(duskBlock, /--spec-modal-filter:\s*blur\(12px\)\s+saturate\(105%\);/);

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

  it("adopts LiquidGlassSurface across ephemeral floating chrome while avoiding DOM-capture or WebGL glass bloat", () => {
    const floatingChromeFiles = [
      "src/components/TopBar.tsx",
      "src/components/VaultOverlayProvider.tsx",
      "src/components/AddBlockModal.tsx",
      "src/components/NewChannelModal.tsx",
      "src/components/ArenaConnectModal.tsx",
      "src/components/GuestAuthPromptModal.tsx",
      "src/components/settings/AutoPruneQuotaSection.tsx",
      "src/components/ConnectPopover.tsx",
      "src/components/BridgeConnectPopover.tsx",
    ];

    for (const file of floatingChromeFiles) {
      const content = readSource(file);
      assert.match(
        content,
        /import\s*\{[^}]*LiquidGlassSurface[^}]*\}\s*from\s*"@\/components\/LiquidGlassSurface"/,
        `${file} must import LiquidGlassSurface`
      );
      assert.match(content, /<LiquidGlassSurface\b/, `${file} must render <LiquidGlassSurface>`);
    }

    const topBar = readSource("src/components/TopBar.tsx");
    assert.match(topBar, /<header\s+className="fixed inset-x-0 top-0 z-\[30\][^"]*bg-arena-bg/);
    assert.match(topBar, /variant="popover"/);
    assert.match(topBar, /variant="pill"/);

    const specularLib = readSource("src/lib/specular-fx.ts");
    const surface = readSource("src/components/LiquidGlassSurface.tsx");
    assert.doesNotMatch(specularLib, /html2canvas|WebGL|three/i);
    assert.doesNotMatch(surface, /html2canvas|WebGL|three/i);
  });
});
