import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { supportsPointerSpecular } from "@/lib/specular-fx";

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

describe("Pass 33: Pure-CSS Passive Optical FX & Frontend Frame-Pacing", () => {
  it("LiquidGlassSurface delegates opt-in pointer sheen cleanly to useSpecularSheen with zero legacy ticker", () => {
    const surface = readSource("src/components/LiquidGlassSurface.tsx");

    assert.doesNotMatch(surface, /arena-glass-sheen-reactive/);
    assert.doesNotMatch(surface, /getLiquidGlassTicker/);
    assert.doesNotMatch(surface, /useId\b/);
    assert.match(surface, /specularSheen\?:\s*boolean/);
    assert.match(surface, /useSpecularSheen\(/);
  });

  it("specular-fx retires global window scroll/wheel/touchmove listeners and fails closed without fine pointer", () => {
    const specular = readSource("src/lib/specular-fx.ts");

    assert.doesNotMatch(specular, /window\.addEventListener\s*\(\s*"(?:scroll|wheel|touchmove)"/);
    assert.doesNotMatch(specular, /--glass-spot-x|--glass-spot-y/);
    assert.equal(supportsPointerSpecular(null), false);
  });

  it("globals.css implements calibrated 4-theme monochrome Specular FX tokens, compositor isolation, and auto 280px intrinsic cell sizing", () => {
    const css = readSource("src/app/globals.css");

    // Zero legacy reactive spotlight rules or tokens
    assert.doesNotMatch(css, /--glass-spot-x|--glass-spot-y/);
    assert.doesNotMatch(css, /--arena-glass-spot(?:-edge)?:/);
    assert.doesNotMatch(css, /\.arena-glass-sheen-reactive/);

    // Verify all 4 themes declare directional Fresnel rim tokens and monochrome single-pass filters (zero brightness())
    for (const selector of [
      '[data-theme="light"]',
      '[data-theme="dark"]',
      '[data-theme="dawn"]',
      '[data-theme="dusk"]',
    ]) {
      const block = extractCssBlock(css, selector);
      assert.match(block, /--spec-rim-top:/);
      assert.match(block, /--spec-rim-side:/);
      assert.match(block, /--spec-rim-bottom:/);
      assert.match(block, /--spec-popover-filter:\s*blur\(14px\)\s+saturate\((?:110|112)%\);/);
      assert.match(block, /--spec-modal-filter:\s*blur\(18px\)\s+saturate\((?:112|115)%\);/);
      assert.doesNotMatch(block, /--spec-[a-z-]+-filter:[^\n]*brightness\(/);
    }

    // Compositor isolation on elevated glass modals/popovers + overflow-safe pill containment
    for (const classSelector of [
      ".arena-liquid-glass {",
      ".arena-liquid-glass-subtle {",
    ]) {
      const block = extractCssBlock(css, classSelector);
      assert.match(block, /isolation:\s*isolate;/);
      assert.match(block, /contain:\s*paint style;/);
    }
    const pillBlock = extractCssBlock(css, ".arena-spec-pill {");
    assert.match(pillBlock, /contain:\s*style;/);
    assert.doesNotMatch(pillBlock, /contain:\s*[^;]*paint/);

    // Archival grid cell intrinsic size tied to density token
    const blockCell = extractCssBlock(css, ".arena-block-cell {");
    assert.match(blockCell, /contain-intrinsic-size:\s*auto\s+var\(--arena-grid-min-col,\s*260px\);/);
    assert.doesNotMatch(blockCell, /315px 350px/);
  });

  it("HomeWorkspace dynamically loads BlockLightbox & DiscoveryFeedPanel with empty fallback and omits includePreviews=true", () => {
    const home = readSource("src/components/HomeWorkspace.tsx");

    assert.match(home, /import\s+dynamic\s+from\s+"next\/dynamic"/);
    assert.doesNotMatch(home, /import\s*\{[^}]*BlockLightbox[^}]*\}\s*from\s*"@\/components\/BlockLightbox"/);
    assert.doesNotMatch(home, /import\s*\{[^}]*DiscoveryFeedPanel[^}]*\}\s*from\s*"@\/components\/DiscoveryFeedPanel"/);
    assert.match(
      home,
      /const\s+BlockLightbox\s*=\s*dynamic\([\s\S]*?@\/components\/BlockLightbox[\s\S]*?ssr:\s*false[\s\S]*?loading:\s*\(\)\s*=>\s*null/
    );
    assert.match(
      home,
      /const\s+DiscoveryFeedPanel\s*=\s*dynamic\([\s\S]*?@\/components\/DiscoveryFeedPanel[\s\S]*?ssr:\s*false[\s\S]*?loading:\s*\(\)\s*=>\s*null/
    );
    assert.match(home, /HOME_CHANNELS_KEY\s*=\s*"\/api\/channels"/);
    assert.doesNotMatch(home, /\/api\/channels\?includePreviews=true/);
  });

  it("BlockLightbox updates --sidebar-width via single RAF during divider drag and uses settled AbortController push-job polling", () => {
    const lightbox = readSource("src/components/BlockLightbox.tsx");

    assert.match(lightbox, /layoutRightEdgeRef/);
    assert.match(lightbox, /dragRafIdRef/);
    assert.match(lightbox, /style\.setProperty\([\s\S]*?"--sidebar-width"/);
    assert.match(lightbox, /var\(--sidebar-width/);
    assert.match(lightbox, /const\s+pushJobId\s*=\s*pushJob\?\.jobId/);
    assert.match(lightbox, /const\s+isPushActive\s*=/);
    assert.match(lightbox, /\[pushJobId,\s*isPushActive,\s*loadBlock,\s*onBlockChanged\]/);
    assert.doesNotMatch(lightbox, /window\.setInterval/);
  });

  it("BlockCard emits ID-based callbacks and Channel/Profile/Search workspaces avoid inline closures and mount timer replays", () => {
    const blockCard = readSource("src/components/BlockCard.tsx");
    const channelWs = readSource("src/components/ChannelWorkspace.tsx");
    const profileWs = readSource("src/components/ProfileWorkspace.tsx");
    const searchWs = readSource("src/components/SearchWorkspace.tsx");

    assert.match(blockCard, /connectionId\?:\s*string;/);
    assert.match(blockCard, /onTogglePin\?:\s*\(connectionId:\s*string\)\s*=>\s*void;/);
    assert.match(blockCard, /onDisconnect\?:\s*\(connectionId:\s*string\)\s*=>\s*void;/);
    assert.match(blockCard, /onDragStart\?:\s*\(e:\s*React\.DragEvent,\s*connectionId:\s*string\)\s*=>\s*void;/);

    assert.match(channelWs, /onOpen=\{handleOpenBlock\}/);
    assert.match(channelWs, /onDragStart=\{handleCardDragStart\}/);
    assert.match(channelWs, /onDrop=\{handleCardDrop\}/);
    assert.doesNotMatch(channelWs, /window\.setTimeout\(\(\)\s*=>\s*\{\s*applyPayload/);

    assert.match(profileWs, /onOpen=\{handleOpenAuthoredBlock\}/);
    assert.match(profileWs, /onOpen=\{handleOpenCollectedBlock\}/);
    assert.doesNotMatch(profileWs, /window\.setTimeout\(\(\)\s*=>\s*\{\s*applyProfile/);

    assert.match(searchWs, /onOpen=\{handleOpenSearchBlock\}/);
  });

  it("TopBar gates global document mousedown/keydown listeners on anyMenuOpen", () => {
    const topBar = readSource("src/components/TopBar.tsx");

    assert.match(topBar, /const\s+anyMenuOpen\s*=/);
    assert.match(topBar, /if\s*\(!anyMenuOpen\)\s*return;/);
    assert.match(topBar, /\},\s*\[anyMenuOpen\]\);/);
  });

  it("OfflineVaultWorkspace uses progressive infinite-scroll chunking and hoisted channel prefetch handlers", () => {
    const vault = readSource("src/components/OfflineVaultWorkspace.tsx");
    const sentinel = readSource("src/components/InfiniteScrollSentinel.tsx");

    assert.match(vault, /useInfiniteScrollBatch/);
    assert.match(vault, /InfiniteScrollSentinel/);
    assert.match(sentinel, /new\s+IntersectionObserver/);
    assert.match(vault, /visiblePruned\.map/);
    assert.match(vault, /visibleChannels\.map/);
    assert.match(vault, /visibleBlocks\.map/);
    assert.match(vault, /channelPrefetchMap/);
    assert.doesNotMatch(vault, /\{\.\.\.createRoutePrefetchHandlers\(/);
  });

  it("ArenaHubWorkspace and SettingsWorkspace use visibility-aware settled setTimeout polling and decouple /api/sync/quota", () => {
    const bridge = readSource("src/components/ArenaHubWorkspace.tsx");
    const settings = readSource("src/components/SettingsWorkspace.tsx");

    assert.doesNotMatch(bridge, /window\.setInterval/);
    assert.match(bridge, /document\.hidden/);
    assert.match(bridge, /visibilitychange/);

    assert.doesNotMatch(settings, /window\.setInterval/);
    assert.match(settings, /document\.hidden/);
    assert.match(settings, /visibilitychange/);
    assert.match(settings, /includeQuota:\s*false/);
    assert.match(settings, /activeSection\s*!==\s*"auto-prune"/);
  });
});
