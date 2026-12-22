import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildLightboxHashUrl } from "@/lib/pagination";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("Pass 37 — Unified Are.na Margins, 3-Tier Visual Spacing, 4-Slot Mobile Dock & Interactive Audit", () => {
  it("expands GridDensityPreference to 3 tiers (compact, comfortable, spacious) across types, DB schema, migration, API, layout, AuthProvider, and UI", () => {
    const types = readSrc("src/lib/types.ts");
    const schema = readSrc("src/db/schema.ts");
    const migrate = readSrc("src/db/migrate.ts");
    const prefsApi = readSrc("src/app/api/auth/preferences/route.ts");
    const layout = readSrc("src/app/layout.tsx");
    const authProvider = readSrc("src/components/AuthProvider.tsx");
    const appearance = readSrc("src/components/settings/AppearanceSplashSection.tsx");
    const setup = readSrc("src/components/SetupWorkspace.tsx");

    assert.match(types, /"compact"\s*\|\s*"comfortable"\s*\|\s*"spacious"/);
    assert.match(schema, /gridDensityEnum\s*=\s*pgEnum\("grid_density",\s*\[\s*"compact",\s*"comfortable",\s*"spacious",?\s*\]\)/);
    assert.match(migrate, /ADD VALUE IF NOT EXISTS 'spacious'/);
    assert.match(prefsApi, /"spacious"/);
    assert.match(layout, /loc-al-density/);
    assert.match(layout, /dataset\.density/);
    assert.match(authProvider, /applyDensityPreference/);
    assert.match(authProvider, /loc-al-density/);
    assert.match(appearance, /Visual Spacing &amp; Density/);
    assert.match(appearance, /"spacious"/);
    assert.match(setup, /Visual Spacing &amp; Density/);
    assert.match(setup, /"spacious"/);
  });

  it("defines density tokens, safe mobile top breathing room, .arena-page-shell, and all semantic modal/hover/gray CSS tokens in globals.css", () => {
    const css = readSrc("src/app/globals.css");

    // 3-tier spacing & density tokens + mobile safe-area top breathing room (Pass 62 fluid per-density margins)
    assert.match(css, /--arena-page-px:\s*clamp\(20px,\s*3vw,\s*48px\)/);
    assert.match(css, /--arena-page-pt:\s*clamp\(24px,\s*2\.6vw,\s*36px\)/);
    assert.match(css, /--arena-section-gap:\s*clamp\(24px,\s*2\.8vw,\s*38px\)/);
    assert.match(css, /--arena-grid-gap-x:\s*28px/);
    assert.match(css, /--arena-grid-gap-y:\s*48px/);
    assert.match(css, /--arena-grid-min-col:\s*260px/);
    assert.match(css, /\[data-density="compact"\]/);
    assert.match(css, /\[data-density="spacious"\]/);
    assert.match(css, /calc\(env\(safe-area-inset-top\)\s*\+\s*20px\)/);
    assert.match(css, /calc\(env\(safe-area-inset-top\)\s*\+\s*28px\)/);
    assert.match(css, /calc\(env\(safe-area-inset-top\)\s*\+\s*36px\)/);
    assert.match(css, /\.arena-page-shell\s*\{/);

    // Semantic danger, hover, radius & Tailwind @theme inline mappings
    assert.match(css, /--arena-danger:\s*var\(--arena-red-3\)/);
    assert.match(css, /--arena-danger-bg:\s*var\(--arena-red-1\)/);
    assert.match(css, /--arena-surface-hover:\s*var\(--arena-gray-2\)/);
    assert.match(css, /--arena-radius-2:\s*14px/);
    assert.match(css, /--arena-radius-pill:\s*9999px/);
    assert.match(css, /--color-arena-surface-hover:\s*var\(--arena-surface-hover\)/);
    assert.match(css, /--color-arena-danger:\s*var\(--arena-danger\)/);
    assert.match(css, /--color-arena-danger-bg:\s*var\(--arena-danger-bg\)/);
    assert.match(css, /--color-arena-gray-1:\s*var\(--arena-gray-1\)/);
    assert.match(css, /--color-arena-gray-2:\s*var\(--arena-gray-2\)/);
  });

  it("applies unified .arena-page-shell across all workspaces and removes double padding in DiscoveryFeedPanel", () => {
    const workspaces = [
      "src/components/HomeWorkspace.tsx",
      "src/components/ChannelWorkspace.tsx",
      "src/components/ProfileWorkspace.tsx",
      "src/components/OfflineVaultWorkspace.tsx",
      "src/components/SearchWorkspace.tsx",
      "src/components/FollowingWorkspace.tsx",
      "src/components/ArenaHubWorkspace.tsx",
      "src/components/GroupsWorkspace.tsx",
      "src/components/GroupDetailWorkspace.tsx",
      "src/components/NotificationsWorkspace.tsx",
    ];
    for (const rel of workspaces) {
      const src = readSrc(rel);
      assert.match(src, /arena-page-shell/, `${rel} must use .arena-page-shell`);
      assert.doesNotMatch(
        src,
        /max-\[520px\]:pb-\[86px\]/,
        `${rel} must rely on .arena-page-shell safe-area dock clearance`
      );
    }

    const css = readSrc("src/app/globals.css");
    assert.match(
      css,
      /padding-bottom:\s*max\(92px,\s*calc\(84px \+ env\(safe-area-inset-bottom\)\)\)/
    );

    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");
    assert.match(discovery, /pt-0 px-0 min-\[521px\]:space-y-(?:10|12)/);
  });

  it("enforces borderless desktop search, minimal desktop chrome, and 4-slot floating mobile pill dock without mobile Notifications", () => {
    const topBar = readSrc("src/components/TopBar.tsx");

    assert.doesNotMatch(topBar, /focus:border-arena-border/);
    assert.doesNotMatch(topBar, /<kbd[^>]*>\/<\/kbd>/);
    assert.match(topBar, /variant="pill"/);
    assert.match(topBar, /grid-cols-4/);
    assert.match(topBar, /surface === "desktop"[\s\S]{0,160}href="\/notifications"/);
    assert.match(topBar, /renderProfileMenuItems\(\(\)\s*=>\s*setMobileMenuOpen\(false\),\s*"mobile"\)/);
  });

  it("preserves pathname and query params in buildLightboxHashUrl so Explore/Feed/Search/Profile/Channel never reset behind the lightbox", () => {
    assert.equal(
      buildLightboxHashUrl("/", "?mode=discovery&sort=random", "arena-42"),
      "/?mode=discovery&sort=random#block=arena-42"
    );
    assert.equal(
      buildLightboxHashUrl("/", "source=arena", "block-uuid-1"),
      "/?source=arena#block=block-uuid-1"
    );
    assert.equal(
      buildLightboxHashUrl("/alice/research", "?view=table&sort=newest", "id with space"),
      "/alice/research?view=table&sort=newest#block=id%20with%20space"
    );
    assert.equal(
      buildLightboxHashUrl("/search", "", "abc"),
      "/search#block=abc"
    );

    const provider = readSrc("src/components/LightboxNavProvider.tsx");
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");
    const home = readSrc("src/components/HomeWorkspace.tsx");
    const lightbox = readSrc("src/components/BlockLightbox.tsx");

    assert.match(provider, /openDiscoveryModal/);
    assert.match(provider, /buildLightboxHashUrl/);
    assert.match(provider, /onNavigate=\{dismissWithoutBack\}/);
    assert.doesNotMatch(provider, /window\.history\.pushState\([\s\S]{0,140}`\/block\//);

    assert.match(discovery, /openDiscoveryModal\(/);
    assert.doesNotMatch(discovery, /window\.history\.pushState/);

    assert.match(home, /buildLightboxHashUrl\(/);
    assert.match(home, /onNavigate=\{\(\) => setActiveArenaLightbox\(null\)\}/);
    assert.doesNotMatch(home, /window\.history\.pushState\([\s\S]{0,140}`\/block\//);

    // Internal links inside BlockLightbox must call onNavigate instead of onClose (which fires history.back())
    assert.match(lightbox, /onNavigate\?:\s*\(\)\s*=>\s*void/);
    assert.doesNotMatch(lightbox, /<Link[\s\S]{0,180}onClick=\{\(\)\s*=>\s*onClose\?\.\(\)\}/);
  });

  it("ensures DangerZone buttons, Connect popover triggers, card hover bars, and mirror removal cache invalidation work cleanly", () => {
    const editModal = readSrc("src/components/EditToggleModal.tsx");
    const channelWs = readSrc("src/components/ChannelWorkspace.tsx");
    const connectPop = readSrc("src/components/ConnectPopover.tsx");
    const bridgePop = readSrc("src/components/BridgeConnectPopover.tsx");
    const blockCard = readSrc("src/components/BlockCard.tsx");
    const channelHeader = readSrc("src/components/ChannelHeader.tsx");

    assert.match(editModal, /await dangerZone\.onConfirm\(\)/);
    assert.match(editModal, /finally\s*\{\s*setConfirming\(false\)/);

    assert.match(channelWs, /invalidateRouteCache\(channelRouteKey\(slug\)\)/);
    assert.match(channelWs, /invalidateRouteCache\("\/api\/sync\/status"\)/);
    assert.match(channelWs, /invalidateRouteCache\("\/api\/sync\/quota"\)/);

    const hoverOverlay = readSrc("src/components/BlockHoverOverlay.tsx");

    assert.match(connectPop, /triggerRef/);
    assert.match(bridgePop, /triggerRef/);
    assert.match(channelHeader, /data-connect-trigger="true"/);
    assert.match(blockCard, /BlockHoverOverlay/);
    assert.match(hoverOverlay, /data-connect-trigger="true"/);
    assert.match(hoverOverlay, /pointer-events-none absolute inset-0 z-20/);
  });
});
