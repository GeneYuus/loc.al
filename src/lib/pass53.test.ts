import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  Z_INDEX_LADDER,
  activateFloatingLayer,
  dismissAllFloatingLayers,
  getActiveFloatingLayerCount,
  getActiveFloatingLayerId,
  getActiveFullscreenOverlayCount,
  hasActiveFullscreenOverlay,
  registerFullscreenOverlay,
  releaseFloatingLayer,
  resetFloatingLayerRegistryForTests,
  resetFullscreenOverlayRegistryForTests,
  subscribeFullscreenOverlay,
} from "./floating-layer";
import { computeClampedPopoverPosition } from "./popover-position";

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

describe("Pass 53: Overlapping-layer coordinator, universal portaling & adaptive toast cohesion", () => {
  beforeEach(() => {
    resetFloatingLayerRegistryForTests();
    resetFullscreenOverlayRegistryForTests();
  });

  it("enforces strict monotonic ordering in Z_INDEX_LADDER", () => {
    assert.ok(Z_INDEX_LADDER.stickyTableHeader < Z_INDEX_LADDER.cardHoverOverlay);
    assert.ok(Z_INDEX_LADDER.cardHoverOverlay < Z_INDEX_LADDER.desktopHeader);
    assert.equal(Z_INDEX_LADDER.desktopHeader, Z_INDEX_LADDER.activeCard);
    assert.ok(Z_INDEX_LADDER.desktopHeader < Z_INDEX_LADDER.mobileDock);
    assert.ok(Z_INDEX_LADDER.mobileDock < Z_INDEX_LADDER.navPopover);
    assert.ok(Z_INDEX_LADDER.navPopover < Z_INDEX_LADDER.floatingPopover);
    assert.ok(Z_INDEX_LADDER.floatingPopover < Z_INDEX_LADDER.dragUploadVeil);
    assert.ok(Z_INDEX_LADDER.dragUploadVeil < Z_INDEX_LADDER.modal);
    assert.ok(Z_INDEX_LADDER.modal < Z_INDEX_LADDER.fullscreenOverlay);
    assert.ok(Z_INDEX_LADDER.fullscreenOverlay < Z_INDEX_LADDER.nestedModal);
    assert.ok(Z_INDEX_LADDER.nestedModal < Z_INDEX_LADDER.toastStack);
    assert.ok(Z_INDEX_LADDER.toastStack < Z_INDEX_LADDER.vaultSplash);
    assert.ok(Z_INDEX_LADDER.vaultSplash < Z_INDEX_LADDER.commandPalette);
  });

  it("auto-closes previously open floating popovers so only one floats at once", () => {
    const events: string[] = [];

    activateFloatingLayer("popover-a", () => {
      events.push("close-a");
      releaseFloatingLayer("popover-a");
    });
    assert.equal(getActiveFloatingLayerId(), "popover-a");
    assert.equal(getActiveFloatingLayerCount(), 1);

    activateFloatingLayer("popover-b", () => {
      events.push("close-b");
    });
    assert.deepEqual(events, ["close-a"]);
    assert.equal(getActiveFloatingLayerId(), "popover-b");
    assert.equal(getActiveFloatingLayerCount(), 1);

    // Releasing an already-closed layer does not disturb the active one
    releaseFloatingLayer("popover-a");
    assert.equal(getActiveFloatingLayerId(), "popover-b");

    // dismissAllFloatingLayers closes active popover cleanly
    dismissAllFloatingLayers();
    assert.deepEqual(events, ["close-a", "close-b"]);
    assert.equal(getActiveFloatingLayerId(), null);
    assert.equal(getActiveFloatingLayerCount(), 0);
  });

  it("handles throwing close callbacks safely without leaking registry entries", () => {
    activateFloatingLayer("bad-popover", () => {
      throw new Error("stale unmount");
    });
    assert.doesNotThrow(() => {
      activateFloatingLayer("good-popover", () => {});
    });
    assert.equal(getActiveFloatingLayerId(), "good-popover");
    assert.equal(getActiveFloatingLayerCount(), 1);
  });

  it("tracks overlapping fullscreen overlays and notifies listeners cleanly for adaptive mobile toast clearance", () => {
    let notifications = 0;
    const unsubscribe = subscribeFullscreenOverlay(() => {
      notifications += 1;
    });

    assert.equal(hasActiveFullscreenOverlay(), false);
    assert.equal(getActiveFullscreenOverlayCount(), 0);

    const releaseLightbox = registerFullscreenOverlay("block-lightbox-modal");
    assert.equal(hasActiveFullscreenOverlay(), true);
    assert.equal(getActiveFullscreenOverlayCount(), 1);
    assert.equal(notifications, 1);

    const releasePresentation = registerFullscreenOverlay("presentation-mode");
    assert.equal(hasActiveFullscreenOverlay(), true);
    assert.equal(getActiveFullscreenOverlayCount(), 2);
    assert.equal(notifications, 2);

    // Releasing one keeps fullscreen clearance active until both exit
    releaseLightbox();
    assert.equal(hasActiveFullscreenOverlay(), true);
    assert.equal(getActiveFullscreenOverlayCount(), 1);

    // Idempotent second release does nothing
    releaseLightbox();
    assert.equal(getActiveFullscreenOverlayCount(), 1);

    releasePresentation();
    assert.equal(hasActiveFullscreenOverlay(), false);
    assert.equal(getActiveFullscreenOverlayCount(), 0);

    unsubscribe();
  });

  it("supports center alignment and upward preferPlacement for portaled mobile dock sheets", () => {
    // Simulated 390x844 mobile viewport with 308px bottom pill dock
    const dockRect = {
      top: 780,
      bottom: 828,
      left: 41,
      right: 349,
      width: 308,
      height: 48,
    };

    const centeredUp = computeClampedPopoverPosition(
      dockRect,
      { width: 256, height: 112 },
      { width: 390, height: 844 },
      12,
      { align: "center", preferPlacement: "top", gap: 12 }
    );

    assert.equal(centeredUp.placement, "top");
    assert.equal(centeredUp.top, 780 - 12 - 112);
    assert.equal(centeredUp.left, Math.round(41 + 308 / 2 - 256 / 2));

    // When cramped near top of viewport, preferPlacement: "top" flips downward
    const nearTopTrigger = {
      top: 20,
      bottom: 50,
      left: 100,
      right: 200,
      width: 100,
      height: 30,
    };
    const flippedDown = computeClampedPopoverPosition(
      nearTopTrigger,
      { width: 200, height: 140 },
      { width: 390, height: 600 },
      12,
      { align: "center", preferPlacement: "top", gap: 8 }
    );
    assert.equal(flippedDown.placement, "bottom");
    assert.equal(flippedDown.top, 58);
  });

  it("portals all 5 TopBar desktop dropdowns and mobile dock sheets to document.body at z-[50] with exclusive coordination", () => {
    const topBar = readSource("src/components/TopBar.tsx");

    assert.match(topBar, /import\s*\{\s*createPortal\s*\}\s*from\s*"react-dom"/);
    assert.match(topBar, /useExclusiveFloatingLayer/);
    assert.match(topBar, /useClampedPopoverPosition/);

    const portalMatches = topBar.match(/createPortal\(/g) ?? [];
    assert.ok(
      portalMatches.length >= 5,
      `Expected >= 5 createPortal() mounts in TopBar.tsx, found ${portalMatches.length}`
    );

    for (const key of [
      "topbar-search-dropdown",
      "desktop-create-menu",
      "topbar-profile-menu",
      "mobile-create-sheet",
      "mobile-profile-sheet",
    ]) {
      assert.ok(
        topBar.includes(`key="${key}"`),
        `TopBar.tsx must render portaled menu key="${key}"`
      );
    }

    // Header stays pure matte at z-[30] and mobile dock stays at z-[40]
    assert.match(
      topBar,
      /<header\s+className="fixed inset-x-0 top-0 z-\[30\][^"]*bg-arena-bg/
    );
    assert.match(topBar, /fixed inset-x-0 bottom-0 z-\[40\]/);
  });

  it("portals all floating popovers at z-[55] with exclusive single-popover coordination and keeps DiscoveryFeedPanel pure matte", () => {
    const floatingPopovers = [
      "src/components/BlockCardActionMenu.tsx",
      "src/components/ConnectPopover.tsx",
      "src/components/BridgeConnectPopover.tsx",
      "src/components/QuietInfoPopover.tsx",
      "src/components/DiscoveryConnectPopover.tsx",
    ];

    for (const relPath of floatingPopovers) {
      const src = readSource(relPath);
      assert.match(src, /createPortal/, `${relPath} must portal to document.body`);
      assert.match(src, /z-\[55\]/, `${relPath} must use canonical z-[55] floating popover tier`);
      assert.match(
        src,
        /useExclusiveFloatingLayer/,
        `${relPath} must coordinate via useExclusiveFloatingLayer`
      );
      assert.doesNotMatch(
        src,
        /\bbackdrop-blur-/,
        `${relPath} must not use ad-hoc backdrop-blur-* utilities`
      );
    }

    const discoveryFeed = readSource("src/components/DiscoveryFeedPanel.tsx");
    assert.match(discoveryFeed, /DiscoveryConnectPopover/);
    assert.doesNotMatch(
      discoveryFeed,
      /LiquidGlassSurface|arena-spec-surface|arena-liquid-glass/,
      "DiscoveryFeedPanel must remain pure Tier 0 matte canvas"
    );
  });

  it("portals every application modal to document.body at z-[60]/z-[75] and dismisses floating popovers on open", () => {
    const modals = [
      "src/components/AddBlockModal.tsx",
      "src/components/NewChannelModal.tsx",
      "src/components/ArenaConnectModal.tsx",
      "src/components/GuestAuthPromptModal.tsx",
      "src/components/EditToggleModal.tsx",
      "src/components/settings/AutoPruneQuotaSection.tsx",
    ];

    for (const relPath of modals) {
      const src = readSource(relPath);
      assert.match(src, /createPortal/, `${relPath} must portal to document.body`);
      assert.match(src, /z-\[60\]/, `${relPath} must mount on canonical z-[60] modal layer`);
      assert.match(
        src,
        /useDismissFloatingLayersOnOpen/,
        `${relPath} must dismiss open floating popovers when opened`
      );
    }
  });

  it("coordinates fullscreen viewers, drag-and-drop veil (z-[58]), and unified adaptive mobile toast stack (z-[77])", () => {
    const lightbox = readSource("src/components/BlockLightbox.tsx");
    assert.match(lightbox, /useDismissFloatingLayersOnOpen/);
    assert.match(lightbox, /useFullscreenOverlayRegistration/);

    const presentation = readSource("src/components/PresentationMode.tsx");
    assert.match(presentation, /createPortal/);
    assert.match(presentation, /useDismissFloatingLayersOnOpen/);
    assert.match(presentation, /useFullscreenOverlayRegistration/);
    assert.match(presentation, /<AnimatePresence>[\s\S]*?presentation-caption-overlay/);

    const vault = readSource("src/components/VaultOverlayProvider.tsx");
    assert.match(vault, /useDismissFloatingLayersOnOpen/);

    const channel = readSource("src/components/ChannelWorkspace.tsx");
    assert.match(channel, /useDismissFloatingLayersOnOpen\(isFileDragging\)/);
    assert.match(channel, /channel-drag-upload-veil/);
    assert.match(channel, /z-\[58\]/);
    assert.match(channel, /min-\[521px\]:top-\[67px\]/);

    const chrome = readSource("src/components/AppChrome.tsx");
    assert.match(chrome, /dismissAllFloatingLayers/);
    assert.match(chrome, /useHasFullscreenOverlay/);
    assert.match(chrome, /data-toast-stack="true"/);
    assert.match(chrome, /data-fullscreen-clearance/);
    assert.match(chrome, /z-\[77\]/);
    assert.match(chrome, /safe-area-inset-top\)\+60px/);
    assert.match(chrome, /safe-area-inset-top\)\+12px/);

    const syncToast = readSource("src/components/SyncToastProvider.tsx");
    const uploadToast = readSource("src/components/UploadProgressToast.tsx");
    assert.match(syncToast, /useHasFullscreenOverlay/);
    assert.match(uploadToast, /useHasFullscreenOverlay/);
    assert.match(syncToast, /arena-spec-surface arena-spec-pill/);
    assert.match(uploadToast, /arena-spec-surface arena-spec-pill/);
  });
});
