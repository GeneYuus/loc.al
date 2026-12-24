import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const REPO_ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function extractCssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `Expected CSS selector "${selector}" to exist`);
  const braceStart = css.indexOf("{", start);
  const braceEnd = css.indexOf("}", braceStart);
  assert.notEqual(braceEnd, -1, `Expected closing brace for "${selector}"`);
  return css.slice(braceStart, braceEnd + 1);
}

describe("Pass 38 — Borderless Are.na Canvas, Underlined Filter Rails & Profile Channel Strips", () => {
  it("splits .arena-block-cell layout primitive from borderless .arena-block-stage and bordered .arena-block-frame in globals.css", () => {
    const css = readSrc("src/app/globals.css");

    const cellBlock = extractCssBlock(css, ".arena-block-cell {");
    assert.match(cellBlock, /aspect-ratio:\s*1 \/ 1;/);
    assert.match(cellBlock, /content-visibility:\s*auto;/);
    assert.match(cellBlock, /contain-intrinsic-size:\s*auto\s+var\(--arena-grid-min-col,\s*315px\);/);
    assert.doesNotMatch(cellBlock, /border:\s*1px solid/);
    assert.doesNotMatch(cellBlock, /background-color:/);

    const stageBlock = extractCssBlock(css, ".arena-block-stage {");
    assert.match(stageBlock, /border:\s*none;/);
    assert.match(stageBlock, /background-color:\s*transparent;/);

    const frameBlock = extractCssBlock(css, ".arena-block-frame {");
    assert.match(frameBlock, /border:\s*1px solid var\(--arena-border\);/);
    assert.match(frameBlock, /border-radius:\s*var\(--arena-radius-1\);/);
    assert.match(frameBlock, /background-color:\s*var\(--arena-bg\);/);
  });

  it("renders borderless image/media/thumbnail-link/attachment stages without bg-arena-surface boxes or link footer border-t bars", () => {
    const blockCard = readSrc("src/components/BlockCard.tsx");
    const home = readSrc("src/components/HomeWorkspace.tsx");
    const offline = readSrc("src/components/OfflineVaultWorkspace.tsx");

    // BlockCard stage/frame separation & stripped chrome
    assert.match(blockCard, /arena-block-stage/);
    assert.match(blockCard, /arena-block-frame/);
    assert.doesNotMatch(blockCard, /bg-arena-surface p-3/);
    assert.doesNotMatch(blockCard, /border-t border-arena-border bg-arena-bg px-3 py-2/);
    assert.doesNotMatch(blockCard, /bg-arena-fg\/20/);
    assert.doesNotMatch(blockCard, /h-10 w-10 items-center justify-center rounded-full/);
    assert.match(blockCard, /bg-black\/75/);
    assert.match(blockCard, /mt-\[10px\]/);
    assert.match(blockCard, /text-center text-xs text-arena-fg-muted/);
    assert.match(blockCard, /Archived locally/);
    assert.match(blockCard, /Sync conflict/);

    // HomeWorkspace local & remote Feed cards
    assert.match(home, /arena-block-stage/);
    assert.match(home, /arena-block-frame/);
    assert.doesNotMatch(home, /border-t border-arena-surface-subtle bg-arena-bg px-3 py-2/);
    assert.doesNotMatch(home, /bg-arena-surface\/60/);
    assert.doesNotMatch(home, /bg-arena-fg\/20/);

    // OfflineVaultWorkspace delegates local block tiles to shared borderless BlockCard
    assert.match(offline, /<BlockCard\b/);
    assert.doesNotMatch(offline, /bg-arena-surface\/40/);
    assert.doesNotMatch(offline, /border-arena-border\/70 bg-arena-bg/);
  });

  it("provides reusable ArenaFilterRail with desktop 1px border-l hairline + active dot and mobile flat check-circle pills", () => {
    const rail = readSrc("src/components/ArenaFilterRail.tsx");

    assert.match(rail, /export function ArenaFilterRail/);
    assert.match(rail, /border-b border-arena-border(?:\/80)? pb-1\.5/);
    assert.match(rail, /border-l border-arena-border(?:\/80)? pl-(?:2\.5|3)/);
    assert.doesNotMatch(rail, /border-l-2/);
    assert.match(rail, /h-\[5px\] w-\[5px\] rounded-full bg-arena-fg/);
    assert.match(rail, /(?:h-9|h-\[36px\])[\s\S]*?bg-arena-surface[\s\S]*?px-3\.5/);
    assert.match(rail, /CheckCircle2/);
    assert.doesNotMatch(rail, /border-arena-border bg-arena-surface/);
  });

  it("adopts ArenaFilterRail across DiscoveryFeedPanel, ProfileWorkspace, ChannelHeader, and OfflineVaultWorkspace while removing chrome dividers", () => {
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");
    const profile = readSrc("src/components/ProfileWorkspace.tsx");
    const channelHeader = readSrc("src/components/ChannelHeader.tsx");
    const offline = readSrc("src/components/OfflineVaultWorkspace.tsx");
    const home = readSrc("src/components/HomeWorkspace.tsx");

    // DiscoveryFeedPanel
    assert.match(discovery, /import\s*\{\s*ArenaFilterRail\s*\}\s*from\s*"@\/components\/ArenaFilterRail"/);
    assert.doesNotMatch(discovery, /border-l-2/);
    assert.doesNotMatch(discovery, /border-arena-border bg-arena-surface text-arena-fg/);
    assert.doesNotMatch(discovery, /justify-between border-t border-arena-border pt-3/);

    // ChannelHeader
    assert.match(channelHeader, /import\s*\{\s*ArenaFilterRail\s*\}\s*from\s*"@\/components\/ArenaFilterRail"/);
    assert.doesNotMatch(channelHeader, /<section className="border-b border-arena-border/);
    assert.doesNotMatch(channelHeader, /<select/);

    // OfflineVaultWorkspace
    assert.match(offline, /import\s*\{\s*ArenaFilterRail\s*\}\s*from\s*"@\/components\/ArenaFilterRail"/);
    assert.doesNotMatch(offline, /offline-tab-indicator/);
    assert.doesNotMatch(offline, /rounded-xl border border-arena-border bg-arena-surface p-1/);
    assert.doesNotMatch(offline, /h-px w-full bg-arena-surface/);

    // HomeWorkspace removes h-px divider and animated breadcrumb underlines
    assert.doesNotMatch(home, /home-nav-underline/);
    assert.doesNotMatch(home, /mb-2\.5 h-px w-full bg-arena-surface/);

    // ProfileWorkspace header rails & zero border-b header divider
    assert.match(profile, /import\s*\{\s*ArenaFilterRail\s*\}\s*from\s*"@\/components\/ArenaFilterRail"/);
    assert.doesNotMatch(profile, /<section className="border-b border-arena-surface/);
    assert.doesNotMatch(profile, /<select/);
    assert.match(profile, />\s*Info\s*<\/p>/);
    assert.match(profile, />\s*Joined\s*<\/dt>/);
    assert.match(profile, />\s*Following\s*<\/dt>/);
    assert.match(profile, />\s*Followers\s*<\/dt>/);
    assert.match(profile, /label="View"/);
    assert.match(profile, /label="Order"/);
    assert.match(profile, /subAriaLabel:\s*"Filter channels by visibility"/);
    assert.match(profile, /label="Origin"/);
  });

  it("renders Profile Channels as single-row horizontal strips with .slice(0, 3) previews and zero empty-slot dots", () => {
    const profile = readSrc("src/components/ProfileWorkspace.tsx");

    assert.match(profile, /flex flex-col gap-6/);
    assert.doesNotMatch(profile, /grid gap-5 md:grid-cols-2 xl:grid-cols-3/);
    assert.match(profile, /min-\[769px\]:grid-cols-4/);
    assert.match(profile, /grid-cols-3 gap-4 min-\[769px\]:col-span-3/);
    assert.match(profile, /\.slice\(0,\s*3\)/);
    assert.match(profile, /formatRelativeTime/);
    assert.match(profile, /by \{channel\.ownerUsername\}/);
    assert.doesNotMatch(profile, /opacity-30">\s*·\s*<\/span>/);
  });
});
