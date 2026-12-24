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
  assert.notEqual(
    start,
    -1,
    `Expected CSS block starting with ${selectorHeader}`
  );
  const openBrace = css.indexOf("{", start);
  assert.notEqual(
    openBrace,
    -1,
    `Missing opening brace for ${selectorHeader}`
  );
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

describe("Pass 67 — True Are.na Scale: 315px Grid Rhythm, Confident TopBar & Typography Floor Lift", () => {
  it("sets 315px comfortable, 225px compact, and 355px spacious desktop grid floors with matching gaps, 315px intrinsic fallback, and preserved <=520px mobile floors", () => {
    const css = readSrc("src/app/globals.css");
    const rootBlock = extractCssBlock(css, ':root,\n[data-theme="light"] {');
    const compactBlock = extractCssBlock(css, '[data-density="compact"] {');
    const spaciousBlock = extractCssBlock(css, '[data-density="spacious"] {');
    const cellBlock = extractCssBlock(css, ".arena-block-cell {");
    const mobileBlock = extractCssBlock(css, "@media (max-width: 520px) {");

    // Comfortable default (:root)
    assert.match(rootBlock, /--arena-grid-min-col:\s*315px;/);
    assert.match(rootBlock, /--arena-grid-gap-x:\s*24px;/);
    assert.match(rootBlock, /--arena-grid-gap-y:\s*44px;/);
    assert.match(rootBlock, /--arena-page-px:\s*clamp\(20px,\s*3vw,\s*48px\);/);

    // Compact density
    assert.match(compactBlock, /--arena-grid-min-col:\s*225px;/);
    assert.match(compactBlock, /--arena-grid-gap-x:\s*18px;/);
    assert.match(compactBlock, /--arena-grid-gap-y:\s*30px;/);

    // Spacious density
    assert.match(spaciousBlock, /--arena-grid-min-col:\s*355px;/);
    assert.match(spaciousBlock, /--arena-grid-gap-x:\s*34px;/);
    assert.match(spaciousBlock, /--arena-grid-gap-y:\s*60px;/);

    // Intrinsic cell sizing fallback matches 315px default
    assert.match(
      cellBlock,
      /contain-intrinsic-size:\s*auto\s+var\(--arena-grid-min-col,\s*315px\);/
    );

    // Mobile 2-column floors remain untouched
    assert.match(mobileBlock, /--arena-grid-min-col:\s*155px;/);
    assert.match(mobileBlock, /--arena-grid-min-col:\s*145px;/);
    assert.match(mobileBlock, /--arena-grid-min-col:\s*165px;/);
  });

  it("scales TopBar to 58px matte header with size-22 logo, max-w-xl 15px search input, h-8 w-8 controls, and preserved Pass 62 padding & gap-5 spacing", () => {
    const topBar = readSrc("src/components/TopBar.tsx");

    // Pure matte 58px desktop header + spacer (zero 55px leftovers)
    assert.match(
      topBar,
      /<header className="fixed inset-x-0 top-0 z-\[30\] hidden h-\[58px\] bg-arena-bg min-\[521px\]:block">/
    );
    assert.match(
      topBar,
      /<div aria-hidden="true" className="hidden h-\[58px\] min-\[521px\]:block" \/>/
    );
    assert.doesNotMatch(topBar, /h-\[55px\]/);

    // Symmetric --arena-topbar-px horizontal padding & 20px logo-to-search gap preserved
    assert.match(topBar, /px-\[var\(--arena-topbar-px\)\]/);
    assert.match(topBar, /flex min-w-0 flex-1 items-center gap-5/);

    // Larger Are.na mark & wider 15px search input
    assert.match(topBar, /<ArenaIcon name="ArenaLogo" size=\{22\} label="loc\.al" \/>/);
    assert.match(topBar, /className="relative min-w-0 flex-1 max-w-xl"/);
    assert.match(
      topBar,
      /className="h-9 w-full rounded-\[var\(--arena-radius-1\)\] border-0 bg-transparent px-2\.5 pr-8 text-\[15px\] text-arena-fg placeholder:text-arena-fg-muted transition-colors hover:bg-arena-surface\/70 focus:bg-arena-surface focus:outline-none"/
    );

    // Right-side 32px (+ and avatar) controls & 13px guest sign-in
    assert.match(topBar, /inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-\[var\(--arena-radius-1\)\]/);
    assert.match(topBar, /<Plus className="h-4 w-4" aria-hidden="true" \/>/);
    assert.match(topBar, /relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border text-xs font-medium/);
    assert.match(topBar, /text-\[13px\] text-arena-fg-muted transition-colors hover:text-arena-fg/);
  });

  it("lifts ArenaFilterRail and primary workspace headers above micro-typography floors", () => {
    const rail = readSrc("src/components/ArenaFilterRail.tsx");
    const channelHeader = readSrc("src/components/ChannelHeader.tsx");
    const profileWs = readSrc("src/components/ProfileWorkspace.tsx");
    const followingWs = readSrc("src/components/FollowingWorkspace.tsx");
    const homeWs = readSrc("src/components/HomeWorkspace.tsx");

    // ArenaFilterRail: zero text-[11px], 13px options, text-xs headers/counts, h-9 mobile pills
    assert.doesNotMatch(rail, /text-\[11px\]/);
    assert.match(rail, /pb-1 text-xs font-normal text-arena-fg-muted/);
    assert.match(rail, /text-left text-\[13px\] leading-6 whitespace-nowrap/);
    assert.match(rail, /arena-mono-axis text-xs text-arena-fg-subtle/);
    assert.match(rail, /inline-flex h-9 cursor-pointer items-center gap-1\.5 rounded-\[var\(--arena-radius-1\)\] bg-arena-surface px-3\.5 text-\[13px\]/);

    // ChannelHeader: 13px metadata line & h-9 px-3.5 text-[13px] triggers
    assert.match(channelHeader, /flex flex-wrap items-center gap-2 text-\[13px\] text-arena-fg-muted/);
    assert.match(channelHeader, /inline-flex h-9 cursor-pointer items-center gap-1\.5 whitespace-nowrap rounded-\[var\(--arena-radius-1\)\] bg-arena-surface px-3\.5 text-\[13px\]/);

    // ProfileWorkspace: 48px avatar, text-sm handle, 13px Info column & actions
    assert.match(profileWs, /h-12 w-12 shrink-0 rounded-full border border-arena-border/);
    assert.match(profileWs, /arena-mono-axis truncate text-sm text-arena-fg-muted/);
    assert.match(profileWs, /border-l border-arena-border pl-2\.5 text-\[13px\] leading-6/);

    // FollowingWorkspace: md:text-4xl H1 & 13px back link / actions
    assert.match(followingWs, /text-2xl font-medium tracking-tight text-arena-fg md:text-4xl/);
    assert.match(followingWs, /inline-flex items-center gap-1\.5 text-\[13px\] text-arena-fg-muted/);
    assert.match(followingWs, /inline-flex h-9 cursor-pointer items-center gap-1\.5 whitespace-nowrap rounded-\[var\(--arena-radius-1\)\] border border-arena-border bg-arena-bg px-3\.5 text-\[13px\]/);

    // HomeWorkspace: 28-32px calm Are.na breadcrumb (source filter removed in Pass 72)
    assert.match(homeWs, /text-\[1\.75rem\] leading-\[1\.25\] font-medium tracking-\[-0\.015em\] md:text-\[2rem\]/);
    assert.doesNotMatch(homeWs, /Filter feed source/);
  });

  it("lifts MarkdownProse compact mode to text-sm (zero text-xs override) and renders BlockLightbox descriptions without compact", () => {
    const markdown = readSrc("src/components/MarkdownProse.tsx");
    const lightbox = readSrc("src/components/BlockLightbox.tsx");

    assert.match(markdown, /compact \? "text-sm leading-relaxed"/);
    assert.doesNotMatch(markdown, /text-xs/);

    assert.match(lightbox, /<MarkdownProse content=\{displayDescription\} \/>/);
    assert.doesNotMatch(lightbox, /<MarkdownProse content=\{displayDescription\} compact \/>/);
    assert.match(lightbox, /min-\[521px\]:h-\[calc\(100dvh-58px\)\]/);
  });

  it("applies Pass 67 scale floor across secondary workspaces, settings rail clearance, and density-bound Home feed cards", () => {
    const css = readSrc("src/app/globals.css");
    const homeWs = readSrc("src/components/HomeWorkspace.tsx");
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");
    const searchWs = readSrc("src/components/SearchWorkspace.tsx");
    const groupsWs = readSrc("src/components/GroupsWorkspace.tsx");
    const groupDetailWs = readSrc("src/components/GroupDetailWorkspace.tsx");
    const notificationsWs = readSrc("src/components/NotificationsWorkspace.tsx");
    const vaultWs = readSrc("src/components/OfflineVaultWorkspace.tsx");

    // Settings sticky rail + scroll-margin-top clear the 58px desktop TopBar
    assert.match(css, /\.arena-settings-rail[\s\S]*?top:\s*76px;/);
    assert.match(css, /\.arena-settings-section[\s\S]*?scroll-margin-top:\s*76px;/);

    // Home horizontal feed tiles respect user grid density (not hardcoded 315px)
    assert.match(homeWs, /w-\[var\(--arena-grid-min-col,315px\)\]/);
    assert.doesNotMatch(homeWs, /\bw-\[315px\]/);

    // Explore secondary controls lifted to 13px
    assert.match(discovery, /text-\[13px\] text-arena-fg-muted/);
    assert.match(discovery, /Cache settings/);

    // Secondary workspace headers and actions match Pass 67 scale floor
    assert.match(searchWs, /md:text-4xl/);
    assert.match(groupsWs, /md:text-4xl/);
    assert.match(groupDetailWs, /md:text-4xl/);
    assert.match(notificationsWs, /md:text-4xl/);
    assert.match(vaultWs, /md:text-4xl/);
  });
});

