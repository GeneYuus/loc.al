import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  isSettingsSectionId,
  SETTINGS_NAV_GROUPS,
  SETTINGS_SECTION_IDS,
} from "../components/settings/settings-types";

const SRC_ROOT = path.join(process.cwd(), "src");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(SRC_ROOT, relPath), "utf8");
}

function listTsFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listTsFilesRecursive(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

describe("Pass 31 — Unified Are.na-Grade Settings Hub", () => {
  it("defines all 7 canonical anchored sections and Are.na settings primitives", () => {
    const expectedIds = [
      "general",
      "appearance",
      "arena-connection",
      "autopilot",
      "auto-prune",
      "discovery-cache",
      "system",
    ] as const;

    assert.deepEqual([...SETTINGS_SECTION_IDS], [...expectedIds]);
    assert.equal(SETTINGS_NAV_GROUPS.length, 4);
    for (const id of expectedIds) {
      assert.equal(isSettingsSectionId(id), true);
    }
    assert.equal(isSettingsSectionId("nonexistent"), false);

    const settingsWorkspace = readSrc("components/SettingsWorkspace.tsx");
    for (const id of expectedIds) {
      assert.ok(
        settingsWorkspace.includes(`case "${id}":`),
        `SettingsWorkspace must handle section "${id}" in single-panel switcher`
      );
    }
    assert.ok(
      settingsWorkspace.includes("id={activeSection}"),
      "SettingsWorkspace must render a single active section panel landmark"
    );
    assert.ok(
      settingsWorkspace.includes('role="tabpanel"'),
      "SettingsWorkspace active section must expose tabpanel semantics"
    );
    assert.equal(
      settingsWorkspace.includes("IntersectionObserver"),
      false,
      "SettingsWorkspace must use section switching instead of IntersectionObserver scroll-spy"
    );
    assert.ok(settingsWorkspace.includes("arena-settings-rail"));
    assert.ok(settingsWorkspace.includes("arena-settings-grid"));
    assert.ok(settingsWorkspace.includes("arena-settings-nav-item"));
    assert.ok(settingsWorkspace.includes("arena-settings-nav-divider"));

    const css = readSrc("app/globals.css");
    for (const cls of [
      ".arena-settings-shell",
      ".arena-settings-grid",
      ".arena-settings-rail",
      ".arena-settings-column",
      ".arena-settings-nav-item",
      ".arena-settings-nav-divider",
      ".arena-settings-section",
      ".arena-settings-heading",
      ".arena-settings-label",
      ".arena-settings-input",
      ".arena-settings-actions",
      ".arena-settings-btn",
      ".arena-settings-card",
    ]) {
      assert.ok(css.includes(cls), `globals.css must define ${cls}`);
    }
  });

  it("eliminates duplicate Auto-Prune Check Interval controls across Autopilot and Auto-Prune", () => {
    const autopilot = readSrc("components/settings/AutopilotChannelsSection.tsx");
    const autoPrune = readSrc("components/settings/AutoPruneQuotaSection.tsx");

    assert.ok(
      autopilot.includes("Are.na Sync Interval"),
      "AutopilotChannelsSection must host Are.na Sync Interval"
    );
    assert.equal(
      autopilot.includes("Auto-Prune Check Interval"),
      false,
      "AutopilotChannelsSection must NOT duplicate Auto-Prune Check Interval"
    );
    assert.equal(
      autopilot.includes("pruneIntervalMinutes"),
      false,
      "AutopilotChannelsSection must NOT mutate pruneIntervalMinutes"
    );
    assert.ok(
      autoPrune.includes("Auto-Prune Check Interval"),
      "AutoPruneQuotaSection must own the single Auto-Prune Check Interval selector"
    );
    assert.ok(
      autoPrune.includes("pruneIntervalMinutes"),
      "AutoPruneQuotaSection must persist pruneIntervalMinutes"
    );
  });

  it("preserves Default Channel View & Grid Density inside #appearance and persists avatarPath in /api/profile", () => {
    const appearance = readSrc("components/settings/AppearanceSplashSection.tsx");
    assert.ok(appearance.includes("Default Channel View"));
    assert.ok(appearance.includes("Grid Density"));
    assert.ok(appearance.includes("Home Splash"));

    const profileRoute = readSrc("app/api/profile/route.ts");
    assert.ok(profileRoute.includes("avatarPath"));
    assert.ok(profileRoute.includes("user:"));
    assert.ok(profileRoute.includes("owner:"));
  });

  it("redirects legacy /settings/sync and /bridge?tab=* routes to /settings anchors", () => {
    const syncRedirect = readSrc("app/settings/sync/page.tsx");
    assert.ok(syncRedirect.includes('redirect("/settings#autopilot")'));

    const bridgePage = readSrc("app/bridge/page.tsx");
    assert.ok(bridgePage.includes('redirect("/settings#autopilot")'));
    assert.ok(bridgePage.includes('redirect("/settings#auto-prune")'));
    assert.ok(bridgePage.includes('rawTab === "storage" || rawTab === "quota"'));

    const bridgeWorkspace = readSrc("components/ArenaHubWorkspace.tsx");
    assert.ok(bridgeWorkspace.includes('"/settings#discovery-cache"'));
  });

  it("slims /bridge to Browse & Mirror without embedded sync/quota forms", () => {
    const bridge = readSrc("components/ArenaHubWorkspace.tsx");
    assert.ok(bridge.includes('href="/settings#autopilot"'));
    assert.equal(bridge.includes("DiscoveryCacheSettingsPanel"), false);
    assert.equal(bridge.includes("Auto-Prune Dry-Run Preview"), false);
    assert.equal(bridge.includes("Sync & Accounts"), false);
    assert.equal(bridge.includes("Quota & Cache"), false);
  });

  it("removes orphaned ProfileSettingsModal and eliminates stale /bridge?tab=* navigation links", () => {
    const deletedModalPath = path.join(
      SRC_ROOT,
      "components",
      "ProfileSettingsModal.tsx"
    );
    assert.equal(
      fs.existsSync(deletedModalPath),
      false,
      "Orphaned ProfileSettingsModal.tsx must be deleted"
    );

    const componentFiles = listTsFilesRecursive(path.join(SRC_ROOT, "components"));
    const notificationRoute = path.join(
      SRC_ROOT,
      "app",
      "api",
      "arena",
      "notifications",
      "route.ts"
    );

    for (const file of [...componentFiles, notificationRoute]) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(SRC_ROOT, file);
      assert.equal(
        content.includes("/bridge?tab="),
        false,
        `Found stale /bridge?tab= link in ${rel}`
      );
    }
  });
});
