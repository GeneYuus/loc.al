import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  SETTINGS_NAV_GROUPS,
  SETTINGS_SECTION_IDS,
  type SettingsNavIconName,
  type SettingsSectionId,
} from "../components/settings/settings-types";
import { settingsPanelVariants } from "./motion";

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

describe("Pass 40 — Section-Switched Settings Hub & Global Zero-Pagination Lockdown", () => {
  it("maps crisp 16px Lucide icons to all 7 Settings sections and exports settingsPanelVariants", () => {
    const expectedIcons: Record<SettingsSectionId, SettingsNavIconName> = {
      general: "User",
      appearance: "Palette",
      "arena-connection": "Link2",
      autopilot: "RefreshCw",
      "auto-prune": "HardDrive",
      "discovery-cache": "Compass",
      system: "SlidersHorizontal",
    };

    assert.equal(SETTINGS_NAV_GROUPS.length, 4);
    assert.equal(SETTINGS_SECTION_IDS.length, 7);

    const flatItems = SETTINGS_NAV_GROUPS.flatMap((g) => g.items);
    assert.equal(flatItems.length, 7);

    for (const item of flatItems) {
      assert.equal(
        item.icon,
        expectedIcons[item.id],
        `Settings item "${item.id}" must map to icon "${expectedIcons[item.id]}"`
      );
    }

    assert.ok(settingsPanelVariants.hidden, "settingsPanelVariants must define hidden");
    assert.ok(settingsPanelVariants.visible, "settingsPanelVariants must define visible");
    assert.ok(settingsPanelVariants.exit, "settingsPanelVariants must define exit");
  });

  it("renders SettingsWorkspace as a single-panel section-switched hub with icons, chevrons, URL sync, and mobile list-to-detail navigation", () => {
    const src = readSrc("components/SettingsWorkspace.tsx");

    // Zero scroll-spy or scrollIntoView
    assert.equal(
      src.includes("IntersectionObserver"),
      false,
      "SettingsWorkspace must not use IntersectionObserver scroll-spy"
    );
    assert.equal(
      src.includes("scrollIntoView"),
      false,
      "SettingsWorkspace must not call scrollIntoView"
    );

    // Single-panel switch rendering all 7 sections inside AnimatePresence + motion.section tabpanel
    assert.match(src, /switch\s*\(\s*activeSection\s*\)/);
    for (const id of SETTINGS_SECTION_IDS) {
      assert.ok(
        src.includes(`case "${id}":`),
        `SettingsWorkspace switch must handle "${id}"`
      );
    }
    assert.match(src, /<AnimatePresence\s+mode="wait"\s+initial=\{false\}>/);
    assert.match(src, /<motion\.section[\s\S]*?key=\{activeSection\}/);
    assert.match(src, /id=\{activeSection\}/);
    assert.match(src, /role="tabpanel"/);
    assert.match(src, /variants=\{settingsPanelVariants\}/);

    // URL sync (?section=, ?tab=, #hash, hashchange, popstate, replaceState)
    assert.ok(src.includes('params.get("section")'));
    assert.ok(src.includes('params.get("tab")'));
    assert.ok(src.includes("window.location.hash"));
    assert.ok(src.includes('"hashchange"'));
    assert.ok(src.includes('"popstate"'));
    assert.ok(src.includes("window.history.replaceState"));
    assert.ok(src.includes("/settings#${id}"));

    // Leading icons + right chevrons in rail
    for (const iconName of [
      "User",
      "Palette",
      "Link2",
      "RefreshCw",
      "HardDrive",
      "Compass",
      "SlidersHorizontal",
      "ChevronRight",
      "ChevronLeft",
    ]) {
      assert.ok(
        src.includes(iconName),
        `SettingsWorkspace must import and wire ${iconName}`
      );
    }

    // Mobile list -> detail flow (<= 900px)
    assert.match(src, /useState<"list"\s*\|\s*"detail">/);
    assert.ok(src.includes('mobileView === "detail"'));
    assert.ok(src.includes('mobileView === "list"'));
    assert.ok(src.includes("max-[900px]:hidden"));
    assert.ok(src.includes("min-[901px]:hidden"));
    assert.ok(src.includes("activeItem.label"));
  });

  it("migrates Following, Groups, Group Detail, and Bridge to InfiniteScrollSentinel with zero PaginationBar", () => {
    const migratedWorkspaces = [
      "components/FollowingWorkspace.tsx",
      "components/GroupsWorkspace.tsx",
      "components/GroupDetailWorkspace.tsx",
      "components/ArenaHubWorkspace.tsx",
    ];

    for (const relPath of migratedWorkspaces) {
      const src = readSrc(relPath);
      assert.match(
        src,
        /useInfiniteScrollBatch/,
        `${relPath} must use useInfiniteScrollBatch`
      );
      assert.match(
        src,
        /<InfiniteScrollSentinel\b/,
        `${relPath} must render <InfiniteScrollSentinel />`
      );
      assert.doesNotMatch(
        src,
        /PaginationBar/,
        `${relPath} must not import or render PaginationBar`
      );
    }
  });

  it("removes PaginationBar.tsx and enforces zero PaginationBar imports across src/components/", () => {
    const paginationBarPath = path.join(
      SRC_ROOT,
      "components",
      "PaginationBar.tsx"
    );
    assert.equal(
      fs.existsSync(paginationBarPath),
      false,
      "src/components/PaginationBar.tsx must be deleted"
    );

    const componentFiles = listTsFilesRecursive(path.join(SRC_ROOT, "components"));
    assert.ok(componentFiles.length > 0, "src/components must contain component files");

    for (const file of componentFiles) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(SRC_ROOT, file);
      assert.doesNotMatch(
        content,
        /PaginationBar/,
        `Found forbidden PaginationBar reference in ${rel}`
      );
    }
  });
});
