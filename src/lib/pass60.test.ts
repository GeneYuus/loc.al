import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Pass 60 — Full-App Are.na Aesthetic Cohesion, Radius Normalization & Quiet Extended Features", () => {
  it("unifies OfflineVaultWorkspace onto shared BlockCard tiles, --arena-radius-1, and QuietInfoPopover SHA-256 verification", () => {
    const offline = readSrc("src/components/OfflineVaultWorkspace.tsx");

    // Reuses shared <BlockCard /> instead of hand-rolling local block tiles
    assert.match(offline, /import\s*\{\s*BlockCard\s*\}\s*from\s*"@\/components\/BlockCard"/);
    assert.match(offline, /<BlockCard\b/);
    assert.doesNotMatch(offline, /arena-block-frame/);
    assert.doesNotMatch(offline, /arena-block-stage/);

    // Normalized archival radii: zero rounded-md/lg/xl or hardcoded [2px]/[3px]
    assert.doesNotMatch(offline, /\brounded-(?:md|lg|xl)\b/);
    assert.doesNotMatch(offline, /\brounded-\[[23]px\]/);
    assert.match(offline, /rounded-\[var\(--arena-radius-1\)\]/);

    // Omits inline truncated SHA-256 hashes from visible pruned rows and exposes full hash via QuietInfoPopover
    assert.doesNotMatch(offline, /localVerifiedSha256\.slice\(/);
    assert.match(offline, /import\s*\{\s*QuietInfoPopover\s*\}\s*from\s*"@\/components\/QuietInfoPopover"/);
    assert.match(
      offline,
      /<QuietInfoPopover[\s\S]*?SHA-256:\s*\$\{item\.localVerifiedSha256\}/
    );
  });

  it("de-boxes ChannelTableView and FollowingWorkspace and normalizes archival radii across VaultOverlayProvider", () => {
    const table = readSrc("src/components/ChannelTableView.tsx");
    const following = readSrc("src/components/FollowingWorkspace.tsx");
    const vault = readSrc("src/components/VaultOverlayProvider.tsx");

    // ChannelTableView: open hairline table with zero outer 4-sided box and borderless row actions
    assert.doesNotMatch(table, /overflow-x-auto[^>]*\bborder\b/);
    assert.doesNotMatch(table, /\brounded-\[[23]px\]/);
    assert.match(table, /<div className="overflow-x-auto bg-arena-bg">/);
    assert.match(table, /border-y border-arena-border/);
    const actionsStart = table.indexOf('data-connect-trigger="true"');
    const actionsEnd = table.indexOf("{isConnectOpen && (", actionsStart);
    assert.notEqual(actionsStart, -1);
    assert.notEqual(actionsEnd, -1);
    const actionsBlock = table.slice(actionsStart, actionsEnd);
    assert.doesNotMatch(
      actionsBlock,
      /\bborder\b/,
      "ChannelTableView row action buttons must be borderless"
    );

    // FollowingWorkspace: lean header without subtitle prose, 1:1 channel square tiles, hairline user & group rows
    assert.doesNotMatch(following, /Mirror channels on demand/);
    assert.doesNotMatch(following, /Are\.na users following/);
    assert.doesNotMatch(following, /\brounded-\[[23]px\]/);
    assert.match(following, /className="arena-block-grid"/);
    assert.match(following, /aspect-square w-full flex-col items-center justify-center rounded-\[var\(--arena-radius-1\)\]/);
    assert.doesNotMatch(following, /border-t border-arena-border pt-3/);
    assert.match(following, /divide-y divide-arena-border border-b border-arena-border/);

    // VaultOverlayProvider: keeps Tier-1 glass outer rounded-2xl while normalizing inner well and button
    assert.match(vault, /variant="modal"[\s\S]*?rounded-2xl/);
    assert.doesNotMatch(vault, /\brounded-(?:lg|xl)\b/);
    assert.match(vault, /arena-liquid-glass-well[\s\S]*?rounded-\[var\(--arena-radius-1\)\]/);
  });

  it("removes engineering jargon from Bridge & Search, de-boxes Search comments, unifies ArenaOriginMark, fixes Explore hover overlap, aligns toasts, and trims Settings eyebrow", () => {
    const hub = readSrc("src/components/ArenaHubWorkspace.tsx");
    const search = readSrc("src/components/SearchWorkspace.tsx");
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");
    const settings = readSrc("src/components/SettingsWorkspace.tsx");
    const syncToast = readSrc("src/components/SyncToastProvider.tsx");
    const uploadToast = readSrc("src/components/UploadProgressToast.tsx");
    const channelHeader = readSrc("src/components/ChannelHeader.tsx");
    const presentation = readSrc("src/components/PresentationMode.tsx");
    const table = readSrc("src/components/ChannelTableView.tsx");
    const originMark = readSrc("src/components/ArenaOriginMark.tsx");

    // Zero raw infrastructure jargon in Bridge & Search
    for (const forbidden of [
      "Redis 7 is offline",
      "BullMQ worker",
      "0 Are.na API calls",
      "0 quota impact",
    ]) {
      assert.ok(!hub.includes(forbidden), `ArenaHubWorkspace must not contain "${forbidden}"`);
    }
    assert.match(hub, /Background sync is paused/);
    assert.match(hub, /Served from local vault/);
    assert.match(hub, /External mirror · excluded from quota/);
    assert.doesNotMatch(hub, /\brounded-\[3px\]/);

    // Bridge user header links are borderless middot-separated links
    const userSectionStart = hub.indexOf("Remote User Profile Header");
    const userSectionEnd = hub.indexOf("Remote Channel Header", userSectionStart);
    assert.notEqual(userSectionStart, -1);
    assert.notEqual(userSectionEnd, -1);
    const userHeaderBlock = hub.slice(userSectionStart, userSectionEnd);
    const linksStart = userHeaderBlock.indexOf("<span>Profile</span>") !== -1
      ? userHeaderBlock.indexOf("<span>Profile</span>")
      : userHeaderBlock.indexOf(">\n                  Profile");
    assert.notEqual(linksStart, -1);
    const linksSlice = userHeaderBlock.slice(Math.max(0, linksStart - 220));
    assert.doesNotMatch(linksSlice, /\bborder-arena-border\b/);

    // SearchWorkspace: zero FTS/trigram jargon, normalized radii, hairline Comments list
    assert.doesNotMatch(search, /FTS \+ trigram/);
    assert.doesNotMatch(search, /· FTS/);
    assert.doesNotMatch(search, /Unified full-text and fuzzy search/);
    assert.doesNotMatch(search, /\brounded-\[3px\]/);
    assert.match(search, /divide-y divide-arena-border border-b border-arena-border/);
    assert.doesNotMatch(search, /divide-y divide-arena-border rounded/);

    // Unified <ArenaOriginMark /> adopted across ChannelTableView, SearchWorkspace, ChannelHeader, PresentationMode
    assert.match(originMark, /export function ArenaOriginMark/);
    for (const [name, src] of [
      ["ChannelTableView.tsx", table],
      ["SearchWorkspace.tsx", search],
      ["ChannelHeader.tsx", channelHeader],
      ["PresentationMode.tsx", presentation],
    ]) {
      assert.match(
        src,
        /<ArenaOriginMark\b/,
        `${name} must render shared <ArenaOriginMark />`
      );
    }

    // DiscoveryFeedPanel: no hovering promoted chip overlapping BlockHoverOverlay; quiet below-tile caption instead
    assert.doesNotMatch(
      discovery,
      /absolute right-2 bottom-2 z-20[\s\S]*?promoted\.channelTitle/
    );
    assert.match(discovery, /Connected to \{promoted\.channelTitle\}/);
    assert.doesNotMatch(discovery, /\brounded-\[2px\]/);

    // SettingsWorkspace: duplicate theme status eyebrow removed
    assert.doesNotMatch(settings, /useTheme/);
    assert.doesNotMatch(settings, /themePreference === "twilight"/);

    // SyncToastProvider & UploadProgressToast aligned on arena-private-fg error token + gap-2
    assert.doesNotMatch(syncToast, /var\(--arena-danger\)/);
    assert.doesNotMatch(syncToast, /\bgap-1\.5\b/);
    assert.match(syncToast, /bg-arena-private-fg/);
    assert.match(syncToast, /flex flex-col gap-2/);
    assert.match(uploadToast, /bg-arena-private-fg/);
    assert.match(uploadToast, /text-arena-private-fg/);
    assert.match(uploadToast, /flex flex-col gap-2/);
  });
});
