import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Pass 68 — Unified Are.na Channel Cards, Block Captions & Lightbox Editorial Polish", () => {
  it("provides shared ArenaChannelTile with bg-arena-bg, visibility-colored hover borders, centered 19–21px title, and zero CTA clutter", () => {
    const tile = readSrc("src/components/ArenaChannelTile.tsx");

    assert.match(tile, /export const ArenaChannelTile = React\.memo\(/);
    assert.match(tile, /bg-arena-bg/);
    assert.match(tile, /aspect-square/);
    assert.match(tile, /rounded-\[var\(--arena-radius-1\)\]/);

    // Visibility-matched 1px borders that darken on hover/group-hover
    assert.match(tile, /border-arena-open-border/);
    assert.match(tile, /hover:border-arena-open-fg/);
    assert.match(tile, /border-arena-closed-border/);
    assert.match(tile, /hover:border-arena-fg-secondary/);
    assert.match(tile, /border-arena-private-border/);
    assert.match(tile, /hover:border-arena-private-fg/);

    // Centered editorial title scale (19px mobile / 21px desktop)
    assert.match(tile, /text-\[19px\]/);
    assert.match(tile, /min-\[521px\]:text-\[21px\]/);

    // No noisy "Open channel" CTA
    assert.doesNotMatch(tile, /Open channel/i);
  });

  it("renders ArenaChannelTile across BlockCard, HomeWorkspace, FollowingWorkspace, and DiscoveryFeedPanel with zero 'Open channel' noise in BlockCard", () => {
    const blockCard = readSrc("src/components/BlockCard.tsx");
    const homeWs = readSrc("src/components/HomeWorkspace.tsx");
    const followingWs = readSrc("src/components/FollowingWorkspace.tsx");
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");

    for (const [name, src] of [
      ["BlockCard.tsx", blockCard],
      ["HomeWorkspace.tsx", homeWs],
      ["FollowingWorkspace.tsx", followingWs],
      ["DiscoveryFeedPanel.tsx", discovery],
    ] as const) {
      assert.match(
        src,
        /from "@\/components\/ArenaChannelTile"/,
        `Expected ${name} to import ArenaChannelTile`
      );
      assert.match(
        src,
        /<ArenaChannelTile\b/,
        `Expected ${name} to render <ArenaChannelTile>`
      );
    }

    assert.doesNotMatch(blockCard, /Open channel/i);
    assert.doesNotMatch(homeWs, /VISIBILITY_SURFACE/);
  });

  it("unifies BlockCard and HomeWorkspace captions (13px) and inner card padding (p-6), and standardizes ProfileWorkspace channel rows", () => {
    const blockCard = readSrc("src/components/BlockCard.tsx");
    const homeWs = readSrc("src/components/HomeWorkspace.tsx");
    const profileWs = readSrc("src/components/ProfileWorkspace.tsx");

    // Shared caption footer rhythm and 13px primary title
    assert.match(blockCard, /mt-\[10px\] min-h-\[36px\]/);
    assert.match(
      blockCard,
      /text-\[13px\] font-normal text-arena-fg-secondary transition-colors group-hover:text-arena-fg/
    );
    assert.match(blockCard, /p-6/);

    assert.match(homeWs, /mt-\[10px\] min-h-\[36px\]/);
    assert.match(
      homeWs,
      /text-\[13px\] font-normal text-arena-fg-secondary transition-colors group-hover:text-arena-fg/
    );
    assert.match(homeWs, /p-6/);

    // ProfileWorkspace horizontal channel row polish & unified radius token
    assert.match(profileWs, /hover:border-arena-open-fg/);
    assert.match(profileWs, /hover:border-arena-fg-secondary/);
    assert.match(profileWs, /hover:border-arena-private-fg/);
    assert.match(profileWs, /text-\[19px\] font-normal leading-snug tracking-tight/);
    assert.doesNotMatch(profileWs, /rounded-\[3px\]/);
  });

  it("polishes BlockLightbox with content-first metadata order (Block ID at bottom), 13px metadata rows, h-[46px] connection rows, and zero text-[10px] badges", () => {
    const lightbox = readSrc("src/components/BlockLightbox.tsx");

    // Locate the <dl> metadata section
    const dlStart = lightbox.indexOf("<dl className=\"w-full min-w-0 pt-2\">");
    assert.notEqual(dlStart, -1, "Expected <dl> metadata table in BlockLightbox.tsx");
    const dlEnd = lightbox.indexOf("</dl>", dlStart);
    assert.notEqual(dlEnd, -1, "Expected closing </dl> in BlockLightbox.tsx");
    const dlSection = lightbox.slice(dlStart, dlEnd);

    const byIdx = dlSection.indexOf(">By</dt>");
    const addedIdx = dlSection.indexOf(">Added</dt>");
    const sourceIdx = dlSection.indexOf(">Source</dt>");
    const blockIdIdx = dlSection.indexOf(">Block ID</dt>");

    assert.notEqual(byIdx, -1, "Expected By row in <dl>");
    assert.notEqual(addedIdx, -1, "Expected Added row in <dl>");
    assert.notEqual(sourceIdx, -1, "Expected Source row in <dl>");
    assert.notEqual(blockIdIdx, -1, "Expected Block ID row in <dl>");

    assert.ok(byIdx < addedIdx, "Expected By to appear before Added");
    assert.ok(addedIdx < sourceIdx, "Expected Added to appear before Source");
    assert.ok(
      sourceIdx < blockIdIdx,
      "Expected Block ID to appear at the bottom of <dl> after primary content metadata"
    );

    // 13px leading-6 primary metadata rows
    assert.match(dlSection, /text-\[13px\] leading-6 text-arena-fg-muted/);
    assert.doesNotMatch(dlSection, /text-\[0\.78125rem\]/);
    assert.doesNotMatch(dlSection, /text-\[0\.72rem\]/);

    // 46px desktop connection rows with 13px labels (zero 42px leftovers)
    const connRows = lightbox.match(/h-\[46px\] min-w-0 items-center justify-between gap-3 rounded-\[var\(--arena-radius-1\)\] border px-3 text-\[13px\]/g) ?? [];
    assert.equal(
      connRows.length,
      3,
      "Expected all 3 connection row templates (local, remote, discovery) to use h-[46px] text-[13px]"
    );
    assert.doesNotMatch(lightbox, /h-\[42px\]/);

    // Zero text-[10px] anywhere in BlockLightbox
    assert.doesNotMatch(lightbox, /text-\[10px\]/);
  });

  it("extends ArenaChannelTile to OfflineVaultWorkspace, SearchWorkspace, and GroupDetailWorkspace and eliminates hardcoded rounded-[3px] across src/app and src/components", () => {
    const offlineWs = readSrc("src/components/OfflineVaultWorkspace.tsx");
    const searchWs = readSrc("src/components/SearchWorkspace.tsx");
    const groupDetailWs = readSrc("src/components/GroupDetailWorkspace.tsx");

    for (const [name, src] of [
      ["OfflineVaultWorkspace.tsx", offlineWs],
      ["SearchWorkspace.tsx", searchWs],
      ["GroupDetailWorkspace.tsx", groupDetailWs],
    ] as const) {
      assert.match(
        src,
        /from "@\/components\/ArenaChannelTile"/,
        `Expected ${name} to import ArenaChannelTile`
      );
      assert.match(
        src,
        /<ArenaChannelTile\b/,
        `Expected ${name} to render <ArenaChannelTile>`
      );
    }

    assert.doesNotMatch(offlineWs, /VISIBILITY_SURFACE/);
    assert.match(groupDetailWs, /Mirror Locally/);
    assert.doesNotMatch(groupDetailWs, /Open channel/i);

    const walkTsx = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const results: string[] = [];
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          results.push(...walkTsx(full));
        } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
          results.push(full);
        }
      }
      return results;
    };

    const uiFiles = [
      ...walkTsx(path.join(ROOT, "src/app")),
      ...walkTsx(path.join(ROOT, "src/components")),
    ];
    for (const filePath of uiFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      assert.doesNotMatch(
        content,
        /rounded-\[3px\]/,
        `Expected ${path.relative(ROOT, filePath)} to use rounded-[var(--arena-radius-1)] instead of hardcoded rounded-[3px]`
      );
    }
  });
});
