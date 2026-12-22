import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  GLOBAL_CHORD_ROUTES,
  GLOBAL_CHORD_TIMEOUT_MS,
  hasOpenModalDialog,
  isEditableTarget,
  resolveGlobalChordRoute,
} from "./global-shortcuts";

const SRC_ROOT = path.join(process.cwd(), "src");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(SRC_ROOT, relPath), "utf8");
}

describe("Pass 28 — Are.na Archival Restraint, Zero UI Verbosity & Quiet Keyboard Craft", () => {
  it("eliminates multi-sentence explanatory boilerplate across Splash, Offline, Settings, Bridge, Profile, Feed, Explore, and Groups", () => {
    const splash = readSrc("components/VaultOverlayProvider.tsx");
    assert.ok(
      !splash.includes("Local Are.na archive, sync bridge, and zero-API offline vault"),
      "VaultOverlayProvider must omit marketing subtitle under loc.al"
    );
    assert.ok(
      !splash.includes("Browse all archived blocks & channels with 0 API calls"),
      "VaultOverlayProvider must use terse row captions"
    );

    const offline = readSrc("components/OfflineVaultWorkspace.tsx");
    assert.ok(
      !offline.includes("Freed from Are.na online storage after local SHA-256 verification"),
      "OfflineVaultWorkspace must omit redundant Pruned Files explanation"
    );
    assert.ok(
      !offline.includes("When Autopilot or archive-first pruning frees oldest blocks"),
      "OfflineVaultWorkspace must omit multi-sentence empty-state prose"
    );
    assert.ok(
      !offline.includes("0 external API calls"),
      "OfflineVaultWorkspace header must remain archival data-first"
    );

    const settings = readSrc("components/SettingsWorkspace.tsx");
    assert.ok(
      !settings.includes("Customize loc.al with Are.na"),
      "SettingsWorkspace must omit intro subtitle paragraph"
    );
    assert.ok(
      !settings.includes("Choose whether channels open in the 1:1 block grid"),
      "SettingsWorkspace must omit Default Channel View paragraph"
    );
    assert.ok(
      !settings.includes("Adjust spacing and tile density across channel and profile"),
      "SettingsWorkspace must omit Grid Density paragraph"
    );
    assert.ok(
      !settings.includes("Show the Liquid Glass vault overview (Pruned Files, Sync Bridge,"),
      "SettingsWorkspace must omit Home Splash multi-sentence paragraph"
    );

    const bridge = readSrc("components/ArenaHubWorkspace.tsx");
    assert.ok(
      !bridge.includes("Continuously archives Are.na blocks locally with"),
      "ArenaHubWorkspace must omit Autopilot intro prose"
    );
    assert.ok(
      !bridge.includes("When your authored online Are.na blocks cross the high-water"),
      "ArenaHubWorkspace must omit Auto-Prune prose in favor of tabular status"
    );

    const profile = readSrc("components/ProfileWorkspace.tsx");
    assert.ok(
      !profile.includes("Blocks created by other Are.na users that you connect into"),
      "ProfileWorkspace must omit multi-sentence collected blocks empty prose"
    );

    const home = readSrc("components/HomeWorkspace.tsx");
    assert.ok(
      !home.includes("Create a channel and add files, URLs, or Markdown notes"),
      "HomeWorkspace must omit multi-sentence empty feed prose"
    );

    const discovery = readSrc("components/DiscoveryFeedPanel.tsx");
    assert.ok(
      !discovery.includes("Pull your Are.na feed or include your own blocks below."),
      "DiscoveryFeedPanel must omit verbose empty-state paragraph"
    );

    const groups = readSrc("components/GroupsWorkspace.tsx");
    assert.ok(
      !groups.includes("Browse shared Are.na groups, inspect channels"),
      "GroupsWorkspace must omit verbose header paragraph"
    );
  });

  it("ignores editable inputs and active modal dialogs in global keyboard shortcuts", () => {
    assert.equal(isEditableTarget(null), false);
    assert.equal(isEditableTarget(undefined), false);
    assert.equal(isEditableTarget({ tagName: "DIV" }), false);
    assert.equal(isEditableTarget({ tagName: "BUTTON" }), false);

    assert.equal(isEditableTarget({ tagName: "INPUT" }), true);
    assert.equal(isEditableTarget({ tagName: "textarea" }), true);
    assert.equal(isEditableTarget({ tagName: "SELECT" }), true);
    assert.equal(isEditableTarget({ tagName: "DIV", isContentEditable: true }), true);
    assert.equal(
      isEditableTarget({
        tagName: "DIV",
        getAttribute: (name: string) => (name === "contenteditable" ? "true" : null),
      }),
      true
    );
    assert.equal(
      isEditableTarget({
        tagName: "DIV",
        getAttribute: (name: string) => (name === "contenteditable" ? "false" : null),
      }),
      false
    );
    assert.equal(
      isEditableTarget({
        tagName: "SPAN",
        closest: () => ({ tagName: "DIV" }),
      }),
      true
    );

    assert.equal(
      hasOpenModalDialog({
        querySelector: (selector: string) =>
          selector === '[role="dialog"][aria-modal="true"]' ? ({} as Element) : null,
      }),
      true
    );
    assert.equal(
      hasOpenModalDialog({ querySelector: () => null }),
      false
    );
  });

  it("resolves g+<key> navigation chords cleanly with bounded timeout", () => {
    assert.ok(GLOBAL_CHORD_TIMEOUT_MS >= 500 && GLOBAL_CHORD_TIMEOUT_MS <= 1500);
    assert.deepEqual(GLOBAL_CHORD_ROUTES, {
      h: "/",
      e: "/?mode=explore",
      o: "/offline",
      b: "/bridge",
      s: "/settings",
    });

    assert.equal(resolveGlobalChordRoute("h"), "/");
    assert.equal(resolveGlobalChordRoute("H"), "/");
    assert.equal(resolveGlobalChordRoute("e"), "/?mode=explore");
    assert.equal(resolveGlobalChordRoute("o"), "/offline");
    assert.equal(resolveGlobalChordRoute("b"), "/bridge");
    assert.equal(resolveGlobalChordRoute("s"), "/settings");
    assert.equal(resolveGlobalChordRoute("x"), null);
    assert.equal(resolveGlobalChordRoute("Enter"), null);
    assert.equal(resolveGlobalChordRoute(""), null);
  });

  it("mounts global shortcuts once in AppChrome and wires TopBar without duplicate '/' listeners", () => {
    const chrome = readSrc("components/AppChrome.tsx");
    assert.ok(
      chrome.includes("useGlobalShortcuts"),
      "AppChrome must mount useGlobalShortcuts once globally"
    );
    assert.ok(
      chrome.includes("shortcutsRef={topBarShortcutsRef}"),
      "AppChrome must wire TopBar shortcutsRef"
    );

    const topBar = readSrc("components/TopBar.tsx");
    assert.ok(
      topBar.includes("TopBarShortcutsHandle"),
      "TopBar must expose TopBarShortcutsHandle"
    );
    assert.ok(
      !topBar.includes('if (e.key === "/"'),
      "TopBar must delegate '/' search focus to useGlobalShortcuts to prevent double-handling"
    );
  });

  it("uses arena-mono-axis on archival metrics and standardizes page padding rhythm", () => {
    const splash = readSrc("components/VaultOverlayProvider.tsx");
    assert.ok(splash.includes("arena-mono-axis"));

    const offline = readSrc("components/OfflineVaultWorkspace.tsx");
    assert.ok(offline.includes("arena-page-shell"));
    assert.ok(offline.includes("arena-mono-axis"));

    const settings = readSrc("components/SettingsWorkspace.tsx");
    assert.ok(settings.includes("arena-settings-shell"));

    const autoPrune = readSrc("components/settings/AutoPruneQuotaSection.tsx");
    assert.ok(autoPrune.includes("Prune @"));
    assert.ok(autoPrune.includes("Reset to"));

    const bridge = readSrc("components/ArenaHubWorkspace.tsx");
    assert.ok(bridge.includes("arena-page-shell"));

    const profile = readSrc("components/ProfileWorkspace.tsx");
    assert.ok(profile.includes("arena-page-shell"));

    const groups = readSrc("components/GroupsWorkspace.tsx");
    assert.ok(groups.includes("arena-page-shell"));
  });

  it("places quiet ? info popovers strictly on OfflineVaultWorkspace (pruned SHA-256), Twilight (Appearance), and Auto-Prune (Settings)", () => {
    const componentsDir = path.join(SRC_ROOT, "components");
    const settingsDir = path.join(componentsDir, "settings");
    const topFiles = fs
      .readdirSync(componentsDir)
      .filter((f) => f.endsWith(".tsx") && f !== "QuietInfoPopover.tsx")
      .map((f) => ({ rel: f, full: path.join(componentsDir, f) }));
    const settingsFiles = fs.existsSync(settingsDir)
      ? fs
          .readdirSync(settingsDir)
          .filter((f) => f.endsWith(".tsx"))
          .map((f) => ({ rel: `settings/${f}`, full: path.join(settingsDir, f) }))
      : [];

    const consumers = [...topFiles, ...settingsFiles]
      .filter(({ full }) =>
        fs.readFileSync(full, "utf8").includes("<QuietInfoPopover")
      )
      .map(({ rel }) => rel)
      .sort();

    assert.deepEqual(consumers, [
      "OfflineVaultWorkspace.tsx",
      "settings/AppearanceSplashSection.tsx",
      "settings/AutoPruneQuotaSection.tsx",
    ]);

    const quietPopover = readSrc("components/QuietInfoPopover.tsx");
    assert.ok(
      quietPopover.includes('<LiquidGlassSurface') && quietPopover.includes('variant="popover"'),
      "QuietInfoPopover must use LiquidGlassSurface popover tier"
    );
  });
});
