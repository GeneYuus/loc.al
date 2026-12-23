import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Pass 32 — Duplicate-Button Purge & Smooth Expanding EditToggleModal", () => {
  it("EditToggleModal uses passive Liquid Glass, modal accessibility, z-index tiers, and responsive <=520px mobile sheet", () => {
    const src = readSrc("src/components/EditToggleModal.tsx");
    const css = readSrc("src/app/globals.css");

    assert.match(src, /createPortal\(/);
    assert.match(src, /AnimatePresence/);
    assert.match(src, /specularSheen/);
    assert.match(src, /useModalAccessibility\(/);
    assert.match(src, /max-width:\s*520px/);
    assert.match(src, /sheetBottomVariants/);
    assert.match(src, /glassModalVariants/);
    assert.match(src, /arena-sheet-handle/);
    assert.match(src, /arena-edit-modal-sheet/);
    assert.match(src, /layer === "nested" \? "z-\[75\]" : "z-\[60\]"/);
    assert.match(src, /pb-\[max\(0\.875rem,env\(safe-area-inset-bottom\)\)\]/);
    assert.match(src, /max-\[520px\]:min-h-\[44px\]/);

    assert.match(css, /\.arena-edit-modal-sheet\s*\{[^}]*will-change:\s*opacity/);
    assert.match(css, /\.arena-edit-modal-sheet\s*\{[^}]*contain:\s*layout style paint/);
    assert.match(css, /\.arena-sheet-handle\s*\{/);
  });

  it("centralizes NewChannelModal and ArenaConnectModal in AppChrome + TopBar without duplicate workspace mounts", () => {
    const appChrome = readSrc("src/components/AppChrome.tsx");
    const topBar = readSrc("src/components/TopBar.tsx");
    const home = readSrc("src/components/HomeWorkspace.tsx");
    const profile = readSrc("src/components/ProfileWorkspace.tsx");
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");

    assert.match(appChrome, /openNewChannel:\s*\(\)\s*=>\s*void/);
    assert.match(appChrome, /openArenaConnect:\s*\(\)\s*=>\s*void/);
    assert.match(topBar, /openNewChannel:/);
    assert.match(topBar, /openArenaConnect:/);
    assert.match(topBar, /<NewChannelModal/);
    assert.match(topBar, /<ArenaConnectModal/);

    assert.doesNotMatch(home, /<NewChannelModal/);
    assert.doesNotMatch(home, /<ArenaConnectModal/);
    assert.doesNotMatch(profile, /<NewChannelModal/);
    assert.doesNotMatch(discovery, /<ArenaConnectModal/);

    assert.match(home, /openNewChannel/);
    assert.match(discovery, /openArenaConnect/);
  });

  it("keeps the Avatar menu lean (Profile, desktop-only Notifications, Settings, Cycle Theme) while preserving secondary routes in Settings and Following", () => {
    const topBar = readSrc("src/components/TopBar.tsx");
    const systemArchive = readSrc(
      "src/components/settings/SystemArchiveSection.tsx"
    );
    const arenaConn = readSrc(
      "src/components/settings/ArenaConnectionSection.tsx"
    );

    assert.match(topBar, /href="\/settings"/);
    assert.match(topBar, /surface === "desktop"[\s\S]{0,160}href="\/notifications"/);
    assert.match(topBar, /surface === "mobile"[\s\S]{0,280}href="\/login"/);
    // Secondary routes live cleanly inside Settings -> Archive & Session and Are.na Account (Pass 59)
    assert.match(systemArchive, /href="\/bridge"/);
    assert.match(systemArchive, /href="\/offline"/);
    assert.match(arenaConn, /href="\/groups"/);
  });

  it("removes duplicate Home header Sync/Connect buttons and duplicate Discovery Load more buttons", () => {
    const home = readSrc("src/components/HomeWorkspace.tsx");
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");

    assert.doesNotMatch(home, /Connect Are\.na/);
    assert.doesNotMatch(discovery, /"Load more"/);
    assert.match(discovery, /Load next Are\.na page/);
    // Cache settings link appears in both desktop and mobile Discovery filter bars
    const cacheLinks = discovery.match(/href="\/settings#discovery-cache"/g) ?? [];
    assert.ok(cacheLinks.length >= 2, "Expected Cache settings link on both desktop and mobile");
  });

  it("integrates EditToggleModal into ChannelHeader, hides Sort in table view, and removes Export dropdown", () => {
    const header = readSrc("src/components/ChannelHeader.tsx");

    assert.match(header, /<EditToggleModal/);
    assert.match(header, /layer="workspace"/);
    assert.match(header, /id:\s*"grid"[\s\S]*?subAriaLabel:\s*"Sort blocks in channel"/);
    assert.match(header, /<span>Edit<\/span>/);
    assert.match(header, /<span>Manage<\/span>/);
    assert.doesNotMatch(header, /exportOpen/);
    assert.doesNotMatch(header, /confirmRemoveMirror/);
  });

  it("integrates EditToggleModal into ProfileWorkspace and removes competing New Channel and resting mirror removal footers", () => {
    const profile = readSrc("src/components/ProfileWorkspace.tsx");

    assert.match(profile, /<EditToggleModal/);
    assert.match(profile, /<span>Edit Profile<\/span>/);
    assert.match(profile, /\/api\/profile/);
    assert.match(profile, /href="\/settings#appearance"/);
    assert.doesNotMatch(profile, /<span>New Channel<\/span>/);
    assert.doesNotMatch(profile, /Remove local mirror/);
  });

  it("integrates nested z-[75] EditToggleModal into BlockLightbox, removes overflow menu/Permalink duplicate, and guards Escape", () => {
    const lightbox = readSrc("src/components/BlockLightbox.tsx");

    assert.match(lightbox, /<EditToggleModal/);
    assert.match(lightbox, /layer="nested"/);
    assert.match(lightbox, /if \(editModalOpen\) return;/);
    assert.match(lightbox, /<span>Edit<\/span>/);
    assert.doesNotMatch(lightbox, /MoreHorizontal/);
    assert.doesNotMatch(lightbox, /<span>Permalink<\/span>/);
    assert.doesNotMatch(lightbox, /moreMenuOpen/);
  });

  it("integrates EditToggleModal into OfflineVaultWorkspace and removes header link cluster and redundant Inspect button", () => {
    const offline = readSrc("src/components/OfflineVaultWorkspace.tsx");

    assert.match(offline, /<EditToggleModal/);
    assert.match(offline, /<span>Manage<\/span>/);
    assert.match(offline, /Refresh local index/);
    assert.match(offline, /href="\/settings#autopilot"/);
    assert.match(offline, /href="\/settings#auto-prune"/);
    assert.doesNotMatch(offline, /<span>Are\.na View<\/span>/);
    assert.doesNotMatch(offline, />\s*Inspect\s*</);
  });

  it("fixes BlockCard nested Link, portaled ConnectPopover with triggerRef, and safe-area mobile dock padding", () => {
    const card = readSrc("src/components/BlockCard.tsx");
    const home = readSrc("src/components/HomeWorkspace.tsx");
    const header = readSrc("src/components/ChannelHeader.tsx");
    const connectPop = readSrc("src/components/ConnectPopover.tsx");
    const channelWs = readSrc("src/components/ChannelWorkspace.tsx");
    const profileWs = readSrc("src/components/ProfileWorkspace.tsx");
    const css = readSrc("src/app/globals.css");

    assert.doesNotMatch(card, /<Link\b/);
    assert.match(card, /BlockHoverOverlay/);
    assert.match(card, /triggerRef=/);
    assert.doesNotMatch(card, /top-11 left-2\.5 z-50/);
    assert.match(home, /triggerRef=/);
    assert.doesNotMatch(home, /top-11 left-2\.5 z-50/);
    assert.match(header, /triggerRef=/);
    assert.doesNotMatch(header, /top-10 right-0 z-50/);
    assert.match(connectPop, /fixed z-\[55\]/);
    assert.match(channelWs, /arena-page-shell/);
    assert.match(profileWs, /arena-page-shell/);
    assert.match(css, /padding-bottom:\s*max\(92px,\s*calc\(84px \+ env\(safe-area-inset-bottom\)\)\)/);
  });
});
