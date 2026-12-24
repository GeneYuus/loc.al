import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function extractRenderProfileMenuItems(topBar: string): string {
  const start = topBar.indexOf("const renderProfileMenuItems =");
  assert.notEqual(start, -1, "Expected renderProfileMenuItems in TopBar.tsx");
  const end = topBar.indexOf("\n  return (", start);
  assert.notEqual(end, -1, "Expected return block after renderProfileMenuItems");
  return topBar.slice(start, end);
}

describe("Pass 59: Lean Are.na profile menu & chrome de-cluttering", () => {
  it("streamlines TopBar profile popover to Are.na density, keeps Notifications desktop-only, and provides a unified desktop + create popover", () => {
    const topBar = readSrc("src/components/TopBar.tsx");
    const menuFn = extractRenderProfileMenuItems(topBar);

    // Removed bloat & redundant links from renderProfileMenuItems
    for (const removed of [
      "Pruned Files",
      "Sync Settings",
      "Splash Screen",
      "Offline Vault",
      "Sync Bridge",
      "Are.na Groups",
      "Are.na Connection",
      "Add block",
      "Profile Index",
      ">Following<",
      "href=\"/setup\"",
      "Are.na connected (",
    ]) {
      assert.ok(
        !menuFn.includes(removed),
        `renderProfileMenuItems must no longer contain "${removed}"`
      );
    }

    // Retained calm Are.na account rows
    assert.match(menuFn, /<span>Profile<\/span>/);
    assert.match(menuFn, /<span>Settings<\/span>/);
    assert.match(menuFn, /<span>Cycle Theme<\/span>/);
    assert.match(menuFn, /<span>Sign out<\/span>/);
    assert.match(menuFn, /surface === "mobile"[\s\S]*?Sign in/);

    // Notifications strictly desktop-only
    assert.match(
      menuFn,
      /surface === "desktop"\s*&&\s*\([\s\S]*?href="\/notifications"[\s\S]*?<span>Notifications<\/span>/
    );

    // Mobile dock & mobile profile sheet strictly keep zero Notifications text
    const mobileNavStart = topBar.indexOf('aria-label="Mobile navigation"');
    const mobileNavEnd = topBar.indexOf("</nav>", mobileNavStart);
    assert.notEqual(mobileNavStart, -1);
    assert.notEqual(mobileNavEnd, -1);
    const mobileNav = topBar.slice(mobileNavStart, mobileNavEnd);
    assert.doesNotMatch(mobileNav, /Notifications/i);

    // Desktop unified + create menu portaled via LiquidGlassSurface with Add block + New channel
    const headerStart = topBar.indexOf("<header");
    const headerEnd = topBar.indexOf("</header>", headerStart);
    assert.notEqual(headerStart, -1);
    assert.notEqual(headerEnd, -1);
    const headerBody = topBar.slice(headerStart, headerEnd);

    assert.match(headerBody, /aria-label="Create block or channel"/);
    assert.match(headerBody, /key="topbar-desktop-create-menu"/);
    assert.match(headerBody, /onClick=\{handleOpenAddBlock\}[\s\S]*?Add block/);
    assert.match(headerBody, /onClick=\{handleOpenNewChannel\}[\s\S]*?New channel/);
    assert.match(topBar, /"topbar-desktop-create"/);
  });

  it("keeps Are.na Groups one click away in Settings -> Are.na Account and FollowingWorkspace header", () => {
    const arenaConnection = readSrc(
      "src/components/settings/ArenaConnectionSection.tsx"
    );
    const following = readSrc("src/components/FollowingWorkspace.tsx");

    assert.match(
      arenaConnection,
      /href="\/groups"[\s\S]*?<span>Are\.na Groups<\/span>/
    );
    assert.match(
      following,
      /href="\/groups"[\s\S]*?<span>Are\.na Groups<\/span>/
    );
  });

  it("removes duplicate theme picker & Info Following link in ProfileWorkspace, hides duplicate desktop search form, calms ChannelHeader metadata, and shortens Home feed Network label", () => {
    const profile = readSrc("src/components/ProfileWorkspace.tsx");
    const modalStart = profile.indexOf("function ProfileEditModal(");
    const modalEnd = profile.indexOf("export interface ProfileWorkspaceProps");
    assert.notEqual(modalStart, -1);
    assert.notEqual(modalEnd, -1);
    const modalBody = profile.slice(modalStart, modalEnd);

    // No duplicate 4-button theme picker in ProfileEditModal
    assert.doesNotMatch(profile, /QUICK_THEME_MODES/);
    assert.doesNotMatch(profile, /useTheme/);
    assert.doesNotMatch(modalBody, /handleSelectQuickTheme/);
    assert.match(
      modalBody,
      /href="\/settings#appearance"[\s\S]*?Appearance &amp; Settings →/
    );

    // Profile Info column renders Following & Followers counts as interactive links (Pass 62), while View rail keeps Following & Followers
    const infoStart = profile.indexOf("{/* Info Column */}");
    const viewStart = profile.indexOf("{/* View Column */}");
    assert.notEqual(infoStart, -1);
    assert.notEqual(viewStart, -1);
    const infoCol = profile.slice(infoStart, viewStart);
    assert.match(infoCol, /<dt[^>]*>Following<\/dt>/);
    assert.match(infoCol, /<dt[^>]*>Followers<\/dt>/);
    assert.match(infoCol, /\/following\?tab=followers/);

    const orderStart = profile.indexOf("{/* Order Column */}");
    assert.notEqual(orderStart, -1);
    const viewCol = profile.slice(viewStart, orderStart);
    assert.match(viewCol, /label:\s*"Following"/);

    // SearchWorkspace hides duplicate desktop form and removes black submit button
    const search = readSrc("src/components/SearchWorkspace.tsx");
    const formStart = search.indexOf("<form");
    const formEnd = search.indexOf("</form>", formStart);
    assert.notEqual(formStart, -1);
    assert.notEqual(formEnd, -1);
    const searchForm = search.slice(formStart, formEnd);
    assert.match(searchForm, /min-\[521px\]:hidden/);
    assert.match(searchForm, /border-b border-arena-border bg-transparent/);
    assert.doesNotMatch(searchForm, /type="submit"/);

    // ChannelHeader keeps resting metadata calm with subtle sync arrow tooltip + foreign mirror read-only notice
    const channelHeader = readSrc("src/components/ChannelHeader.tsx");
    const metaStart = channelHeader.indexOf("{/* Quiet Channel Metadata Line */}");
    const metaEnd = channelHeader.indexOf("{channel.descriptionMd &&", metaStart);
    assert.notEqual(metaStart, -1);
    assert.notEqual(metaEnd, -1);
    const metaBlock = channelHeader.slice(metaStart, metaEnd);
    assert.match(metaBlock, /Mirrored from @\{channel\.ownerUsername\} on Are\.na · Read-only/);
    assert.match(metaBlock, /title=\{arenaSyncTooltip\}[\s\S]*?↗/);
    assert.doesNotMatch(metaBlock, /Shielded from Auto-Prune/);
    assert.doesNotMatch(metaBlock, /Are\.na Linked \(Local Only\)/);

    // HomeWorkspace removes Feed source toggles entirely in Pass 72 (unified local + Are.na stream)
    const home = readSrc("src/components/HomeWorkspace.tsx");
    assert.doesNotMatch(home, /Network \(Other Users\)/);
    assert.doesNotMatch(home, /Filter feed source/);
    assert.doesNotMatch(home, /My Activity/);
  });
});
