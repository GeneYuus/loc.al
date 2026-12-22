import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  SETTINGS_NAV_GROUPS,
  SETTINGS_SECTION_IDS,
  SETTINGS_SYNC_SUB_TABS,
} from "../components/settings/settings-types";

const SRC_ROOT = path.join(process.cwd(), "src");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(SRC_ROOT, relPath), "utf8");
}

describe("Pass 64 — Minimal Are.na-Mirrored Settings Cleanup & Profile Sync Refresh", () => {
  it("adds POST /api/auth/arena/refresh-profile with origin guard, live token verify, identity mirror, social graph sync, and Demo Mode parity", () => {
    const routePath = path.join(
      SRC_ROOT,
      "app/api/auth/arena/refresh-profile/route.ts"
    );
    assert.equal(
      fs.existsSync(routePath),
      true,
      "src/app/api/auth/arena/refresh-profile/route.ts must exist"
    );

    const src = readSrc("app/api/auth/arena/refresh-profile/route.ts");
    assert.match(src, /export\s+async\s+function\s+POST\s*\(/);
    assert.ok(
      src.includes("isAllowedCookieOrigin(request)"),
      "refresh-profile route must enforce isAllowedCookieOrigin"
    );
    assert.ok(
      src.includes("verifyArenaTokenLive("),
      "refresh-profile route must call verifyArenaTokenLive"
    );
    assert.ok(
      src.includes("syncLocalUserWithArenaIdentity("),
      "refresh-profile route must call syncLocalUserWithArenaIdentity"
    );
    assert.ok(
      src.includes("syncDemoUserWithArenaIdentity("),
      "refresh-profile route must sync Demo Mode identity"
    );
    assert.ok(
      src.includes("getDemoArenaAccessToken("),
      "refresh-profile route must load saved Demo Mode PAT via getDemoArenaAccessToken"
    );
    assert.ok(
      src.includes("syncArenaSocialGraph("),
      "refresh-profile route must refresh social graph via syncArenaSocialGraph"
    );
    assert.ok(
      src.includes("No Are.na account connected."),
      "refresh-profile route must return 400 with clear message when disconnected"
    );
    assert.ok(
      src.includes("lastVerifiedAt"),
      "refresh-profile route must update lastVerifiedAt"
    );
    assert.ok(
      src.includes("socialCounts") && src.includes("refreshedAt"),
      "refresh-profile route must return socialCounts and refreshedAt"
    );
  });

  it("consolidates SETTINGS_NAV_GROUPS to exactly 4 lean sections in a single calm group with Sync sub-tabs", () => {
    assert.equal(SETTINGS_NAV_GROUPS.length, 1);
    const items = SETTINGS_NAV_GROUPS.flatMap((g) => g.items);
    assert.equal(items.length, 4);
    assert.deepEqual(
      items.map((item) => item.id),
      ["account", "appearance", "sync", "archive"]
    );
    assert.deepEqual(
      [...SETTINGS_SECTION_IDS],
      ["account", "appearance", "sync", "archive"]
    );
    assert.deepEqual(
      items.map((item) => item.icon),
      ["User", "Palette", "RefreshCw", "HardDrive"]
    );
    assert.deepEqual(
      SETTINGS_SYNC_SUB_TABS.map((t) => t.id),
      ["autopilot", "auto-prune", "discovery-cache"]
    );
  });

  it("maps every legacy ?section= / ?tab= / #hash deep link cleanly onto the 4 consolidated sections in SettingsWorkspace", () => {
    const src = readSrc("components/SettingsWorkspace.tsx");

    for (const legacyId of [
      "general",
      "profile",
      "arena-connection",
      "appearance",
      "autopilot",
      "auto-prune",
      "discovery-cache",
      "system",
    ]) {
      assert.ok(
        src.includes(`"${legacyId}"`),
        `SettingsWorkspace must map legacy settings target "${legacyId}"`
      );
    }

    assert.match(src, /function\s+resolveSettingsSectionTarget\s*\(/);
    assert.ok(
      src.includes('syncTab: "autopilot"') &&
        src.includes('syncTab: "auto-prune"') &&
        src.includes('syncTab: "discovery-cache"'),
      "SettingsWorkspace must pre-select the matching Sync & Storage sub-tab for legacy deep links"
    );
    assert.ok(
      src.includes('section: "account"') &&
        src.includes('section: "archive"'),
      "SettingsWorkspace must map legacy general/arena-connection to account and system to archive"
    );

    // Sign out lives in Account & Are.na only (removed from SystemArchiveSection)
    const archiveSrc = readSrc("components/settings/SystemArchiveSection.tsx");
    assert.ok(
      src.includes("Sign out"),
      "Account & Are.na must host the Sign out control"
    );
    assert.equal(
      archiveSrc.includes("Sign out"),
      false,
      "SystemArchiveSection must not duplicate Sign out"
    );
  });

  it("hides manual Display Name / Avatar URL inputs when Are.na is connected in GeneralProfileSection and renders Sync from Are.na + Edit on Are.na", () => {
    const src = readSrc("components/settings/GeneralProfileSection.tsx");

    assert.ok(
      src.includes("arenaConnection?.connected"),
      "GeneralProfileSection must branch on arenaConnection?.connected"
    );
    assert.ok(
      src.includes("Mirrored from Are.na"),
      "GeneralProfileSection must display Mirrored from Are.na metadata line"
    );
    assert.ok(
      src.includes("Sync from Are.na"),
      "GeneralProfileSection must render Sync from Are.na button"
    );
    assert.ok(
      src.includes("/api/auth/arena/refresh-profile"),
      "GeneralProfileSection must POST to /api/auth/arena/refresh-profile"
    );
    assert.ok(
      src.includes("Synced just now"),
      "GeneralProfileSection must render quiet inline Synced just now confirmation"
    );
    assert.ok(
      src.includes("https://www.are.na/settings") &&
        src.includes("Edit on Are.na"),
      "GeneralProfileSection must link to https://www.are.na/settings with Edit on Are.na"
    );
    assert.equal(
      src.includes("settings-avatar-url"),
      false,
      "GeneralProfileSection must remove manual Avatar URL input"
    );
    assert.equal(
      src.includes("settings-username"),
      false,
      "GeneralProfileSection must remove redundant read-only Username input"
    );
  });

  it("suppresses the local Edit Profile modal trigger in ProfileWorkspace when viewing own profile with Are.na connected", () => {
    const src = readSrc("components/ProfileWorkspace.tsx");

    assert.ok(
      src.includes("arenaConnection?.connected"),
      "ProfileWorkspace must inspect arenaConnection?.connected"
    );
    assert.match(
      src,
      /isViewingOwnProfile\s*&&\s*isArenaConnected\s*\?/,
      "ProfileWorkspace must render Are.na actions when viewing own profile with Are.na connected"
    );
    assert.match(
      src,
      /isViewingOwnProfile\s*&&\s*!isArenaConnected/,
      "ProfileWorkspace must restrict local Edit Profile button/modal to disconnected local-only owners"
    );
    assert.ok(
      src.includes("https://www.are.na/settings") &&
        src.includes("Edit on Are.na"),
      "ProfileWorkspace must link to https://www.are.na/settings for connected owners"
    );
    assert.ok(
      src.includes("Sync profile from Are.na") &&
        src.includes("/api/auth/arena/refresh-profile"),
      "ProfileWorkspace must provide a compact Sync profile from Are.na refresh action"
    );
  });
});
