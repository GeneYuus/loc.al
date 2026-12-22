import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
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

describe("Pass 57 — Fluid Scalable Are.na Margins & 100% Areal Variable Font Parity", () => {
  it("loads areal.woff2 with explicit variable weight bounds (100 900) and normal style, and wires 100% Areal sans + MONO axis in globals.css", () => {
    const layout = readSrc("src/app/layout.tsx");
    const css = readSrc("src/app/globals.css");

    // next/font/local configuration with explicit variable weight range & normal style
    assert.match(layout, /src:\s*["']\.\.\/\.\.\/node_modules\/@aredotna\/tokens\/fonts\/areal\.woff2["']/);
    assert.match(layout, /variable:\s*["']--font-areal["']/);
    assert.match(layout, /weight:\s*["']100 900["']/);
    assert.match(layout, /style:\s*["']normal["']/);

    // Theme tokens: both --font-sans and --font-mono lead with var(--font-areal)
    assert.match(css, /--font-sans:\s*var\(--font-areal\)/);
    assert.match(css, /--font-mono:\s*var\(--font-areal\),/);

    // html disables synthetic faux-bolding so Areal variable wght axis interpolates natively
    const htmlBlock = extractCssBlock(css, "  html {");
    assert.match(htmlBlock, /font-synthesis-weight:\s*none;/);

    // Base code/pre/kbd & utility .arena-mono-axis / .font-mono activate Areal MONO axis + tabular-nums
    const codeBlock = extractCssBlock(css, "  code,\n  pre,\n  kbd {");
    assert.match(codeBlock, /font-variation-settings:\s*"MONO"\s*1;/);
    assert.match(codeBlock, /font-variant-numeric:\s*tabular-nums;/);

    const monoBlock = extractCssBlock(css, "  .arena-mono-axis,\n  .font-mono {");
    assert.match(monoBlock, /font-family:\s*var\(--font-mono\);/);
    assert.match(monoBlock, /font-variation-settings:\s*"MONO"\s*1;/);
    assert.match(monoBlock, /font-variant-numeric:\s*tabular-nums;/);
  });

  it("replaces static desktop margin jumps with fluid clamp() curves across all 3 density tiers and removes .arena-settings-shell inward centering", () => {
    const css = readSrc("src/app/globals.css");

    // Comfortable (default :root) fluid clamp() curves (Pass 61 unified Are.na outer margin)
    const rootBlock = extractCssBlock(css, ':root,\n[data-theme="light"] {');
    assert.match(rootBlock, /--arena-page-px:\s*clamp\(20px,\s*2\.2vw,\s*32px\);/);
    assert.match(rootBlock, /--arena-page-pt:\s*clamp\(24px,\s*2\.6vw,\s*36px\);/);
    assert.match(rootBlock, /--arena-section-gap:\s*clamp\(24px,\s*2\.8vw,\s*38px\);/);

    // Compact fluid clamp() curves — outer page margin stays identical to comfortable
    const compactBlock = extractCssBlock(css, '[data-density="compact"] {');
    assert.doesNotMatch(compactBlock, /--arena-page-px:/);
    assert.match(compactBlock, /--arena-page-pt:\s*clamp\(18px,\s*2vw,\s*24px\);/);
    assert.match(compactBlock, /--arena-section-gap:\s*clamp\(18px,\s*2vw,\s*24px\);/);

    // Spacious fluid clamp() curves — outer page margin stays identical to comfortable
    const spaciousBlock = extractCssBlock(css, '[data-density="spacious"] {');
    assert.doesNotMatch(spaciousBlock, /--arena-page-px:/);
    assert.match(spaciousBlock, /--arena-page-pt:\s*clamp\(28px,\s*3\.2vw,\s*44px\);/);
    assert.match(spaciousBlock, /--arena-section-gap:\s*clamp\(28px,\s*3\.5vw,\s*44px\);/);

    // Mobile safe-area top & bottom clearances preserved
    assert.match(css, /--arena-page-pt:\s*calc\(env\(safe-area-inset-top\)\s*\+\s*28px\);/);
    assert.match(css, /padding-bottom:\s*max\(92px,\s*calc\(84px \+ env\(safe-area-inset-bottom\)\)\);/);

    // .arena-settings-shell aligns flush to --arena-page-px with zero max-width: 1440px / margin-inline: auto shift
    const settingsShell = extractCssBlock(css, "  .arena-settings-shell {");
    assert.match(settingsShell, /padding-inline:\s*var\(--arena-page-px\);/);
    assert.doesNotMatch(settingsShell, /max-width:\s*1440px/);
    assert.doesNotMatch(settingsShell, /margin-inline:\s*auto/);
  });

  it("aligns TopBar right edge & guarded left spacer, removes inconsistent desktop shell bottom padding, and unifies grids and workspace headers", () => {
    const topBar = readSrc("src/components/TopBar.tsx");
    const settings = readSrc("src/components/SettingsWorkspace.tsx");
    const home = readSrc("src/components/HomeWorkspace.tsx");
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");
    const hub = readSrc("src/components/ArenaHubWorkspace.tsx");
    const notifications = readSrc("src/components/NotificationsWorkspace.tsx");
    const offline = readSrc("src/components/OfflineVaultWorkspace.tsx");

    // TopBar horizontal edge alignment
    assert.match(topBar, /pl-4 pr-\[var\(--arena-page-px\)\]/);
    assert.match(topBar, /min-w-\[28px\] w-\[max\(28px,calc\(var\(--arena-page-px\)-16px\)\)\]/);

    // Unified 48px desktop shell bottom rhythm
    assert.doesNotMatch(settings, /min-\[521px\]:pb-16/);
    assert.doesNotMatch(offline, /min-\[521px\]:pb-24/);

    // HomeWorkspace uses density tokens instead of hardcoded spacers & gaps
    assert.match(home, /h-\[var\(--arena-section-gap\)\]/);
    assert.match(home, /gap-x-\[var\(--arena-grid-gap-x\)\] gap-y-\[var\(--arena-grid-gap-y\)\]/);
    assert.doesNotMatch(home, /className="h-\[35px\]/);
    assert.doesNotMatch(home, /gap-x-\[15px\] gap-y-\[45px\]/);

    // DiscoveryFeedPanel & ArenaHubWorkspace standardize onto .arena-block-grid
    assert.match(discovery, /className="arena-block-grid"/);
    assert.match(discovery, /className="arena-block-grid \[overflow-anchor:none\]"/);
    assert.doesNotMatch(discovery, /grid-cols-\[repeat\(auto-fill,minmax\(min\(100%,var\(--arena-grid-min-col\)\),1fr\)\)\]/);
    assert.match(hub, /className="arena-block-grid"/);
    assert.doesNotMatch(hub, /className="arena-grid"/);

    // Unified page heading scale (text-2xl md:text-3xl) and zero custom 22.5deg rotated slash bars
    assert.match(hub, /text-2xl font-medium tracking-tight text-arena-fg md:text-3xl/);
    assert.match(notifications, /text-2xl font-medium tracking-tight text-arena-fg md:text-3xl/);
    assert.match(offline, /text-2xl font-medium tracking-tight text-arena-fg md:text-3xl/);
    assert.doesNotMatch(offline, /rotate-\[22\.5deg\]/);
    assert.doesNotMatch(home, /rotate-\[22\.5deg\]/);
  });
});
