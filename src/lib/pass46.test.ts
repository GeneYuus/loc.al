import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { computeClampedPopoverPosition } from "@/lib/popover-position";
import {
  cancelUploadToastDismiss,
  dismissUploadToast,
  getUploadToastState,
  publishUploadToast,
  scheduleUploadToastDismiss,
  subscribeUploadToast,
  type UploadToastState,
} from "@/lib/upload-toast";

const REPO_ROOT = process.cwd();
const COMPONENTS_ROOT = path.join(REPO_ROOT, "src/components");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function listTsxFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listTsxFilesRecursive(full));
    } else if (entry.name.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

describe("Pass 46 — Are.na Visual Parity, Unified Toast Stack, Popover Portals & Mobile Polish", () => {
  it("computes viewport-clamped popover positions across right, left, bottom, top, and narrow mobile viewports", () => {
    const viewport = { width: 1280, height: 800 };

    // 1. Right-edge clamp (trigger near right viewport edge)
    const rightClamped = computeClampedPopoverPosition(
      { top: 120, left: 1180, right: 1260, bottom: 152, width: 80, height: 32 },
      { width: 288, height: 240 },
      viewport,
      12,
      { align: "start" }
    );
    assert.equal(rightClamped.placement, "bottom");
    assert.ok(
      rightClamped.left + 288 <= viewport.width - 12,
      `Expected right-clamped popover within viewport, got left=${rightClamped.left}`
    );
    assert.equal(rightClamped.left, 1280 - 288 - 12);

    // 2. Left-edge clamp (trigger near left viewport edge with align: "end")
    const leftClamped = computeClampedPopoverPosition(
      { top: 100, left: 16, right: 48, bottom: 132, width: 32, height: 32 },
      { width: 288, height: 220 },
      viewport,
      12,
      { align: "end" }
    );
    assert.equal(leftClamped.placement, "bottom");
    assert.equal(leftClamped.left, 12);

    // 3. Bottom-edge upward flip (insufficient room below, plenty above)
    const flippedUp = computeClampedPopoverPosition(
      { top: 710, left: 400, right: 490, bottom: 742, width: 90, height: 32 },
      { width: 288, height: 260 },
      viewport,
      12,
      { align: "start", gap: 8 }
    );
    assert.equal(flippedUp.placement, "top");
    assert.ok(
      flippedUp.top + 260 <= 710,
      `Expected flipped-up popover above trigger top=710, got top=${flippedUp.top}`
    );
    assert.ok(flippedUp.top >= 12);

    // 4. Top-edge trigger with ample room below stays bottom-placed
    const staysBottom = computeClampedPopoverPosition(
      { top: 24, left: 400, right: 490, bottom: 56, width: 90, height: 32 },
      { width: 288, height: 240 },
      viewport,
      12,
      { align: "start", gap: 8 }
    );
    assert.equal(staysBottom.placement, "bottom");
    assert.equal(staysBottom.top, 64);

    // 5. Narrow mobile viewport (360px wide) clamps width and horizontal inset cleanly
    const mobile = computeClampedPopoverPosition(
      { top: 200, left: 280, right: 344, bottom: 232, width: 64, height: 32 },
      { width: 320, height: 300 },
      { width: 360, height: 640 },
      12,
      { align: "end" }
    );
    assert.equal(mobile.maxWidth, 336);
    assert.ok(mobile.left >= 12);
    assert.ok(mobile.left + Math.min(320, mobile.maxWidth) <= 360 - 12);
  });

  it("unifies upload progress and Are.na sync toasts in AppChrome with clean theme tokens", () => {
    // Store pub/sub unit test
    dismissUploadToast();
    assert.equal(getUploadToastState(), null);

    const observed: Array<UploadToastState | null> = [];
    const unsubscribe = subscribeUploadToast((next) => {
      observed.push(next);
    });

    publishUploadToast({
      active: true,
      total: 3,
      completed: 1,
      failed: 0,
      currentFileName: "photo.jpg",
      errorMessage: null,
    });
    assert.equal(getUploadToastState()?.total, 3);
    assert.equal(getUploadToastState()?.completed, 1);

    scheduleUploadToastDismiss(5_000);
    cancelUploadToastDismiss();
    assert.notEqual(getUploadToastState(), null);

    dismissUploadToast();
    assert.equal(getUploadToastState(), null);
    assert.equal(observed.length, 2);
    unsubscribe();

    // SyncToastProvider styling invariants
    const syncToast = readSrc("src/components/SyncToastProvider.tsx");
    assert.doesNotMatch(
      syncToast,
      /var\(--arena-muted\)/,
      "SyncToastProvider must never reference undefined --arena-muted"
    );
    assert.doesNotMatch(
      syncToast,
      /\bemerald-/,
      "SyncToastProvider must use Arena open tokens instead of hardcoded emerald-*"
    );
    assert.match(syncToast, /\brounded-full\b/);
    assert.match(syncToast, /bg-arena-open-bg/);
    assert.match(syncToast, /text-arena-open-fg/);
    assert.match(syncToast, /text-arena-fg-muted/);

    // Single shared toast stack in AppChrome with UploadProgressToast above SyncToastProvider
    const appChrome = readSrc("src/components/AppChrome.tsx");
    assert.match(appChrome, /data-toast-stack="true"/);
    assert.match(appChrome, /z-\[77\]/);
    const uploadIdx = appChrome.indexOf("<UploadProgressToast embedded");
    const syncIdx = appChrome.indexOf("<SyncToastProvider embedded");
    assert.ok(uploadIdx !== -1, "AppChrome must mount embedded UploadProgressToast");
    assert.ok(syncIdx !== -1, "AppChrome must mount embedded SyncToastProvider");
    assert.ok(
      uploadIdx < syncIdx,
      "UploadProgressToast must render above SyncToastProvider in the unified toast stack"
    );

    // ChannelWorkspace and AddBlockModal both publish to global upload toast store
    const channelWs = readSrc("src/components/ChannelWorkspace.tsx");
    assert.match(channelWs, /publishUploadToast/);
    assert.doesNotMatch(
      channelWs,
      /<UploadProgressToast\b/,
      "ChannelWorkspace must publish to the global stack instead of mounting a duplicate UploadProgressToast"
    );

    const addBlockModal = readSrc("src/components/AddBlockModal.tsx");
    assert.match(addBlockModal, /publishUploadToast/);
  });

  it("enforces portaled popovers, BlockCard keyboard/touch/fallback/z-index guards, zero accent-black, and safe-area clearance", () => {
    const blockCard = readSrc("src/components/BlockCard.tsx");
    assert.match(blockCard, /BlockHoverOverlay/);
    assert.match(blockCard, /e\.target !== e\.currentTarget/);
    assert.match(blockCard, /failedUrl/);
    assert.doesNotMatch(blockCard, /\bsetImgFailed\b/);
    assert.match(blockCard, /\bz-30\b/);
    assert.match(blockCard, /@media\(hover:none\)/);
    assert.match(blockCard, /onConnect=/);

    const hoverOverlay = readSrc("src/components/BlockHoverOverlay.tsx");
    assert.match(hoverOverlay, /pointer-events-none/);
    assert.match(hoverOverlay, /pointer-events-auto/);
    assert.match(hoverOverlay, /e\.stopPropagation\(\)/);

    for (const relPath of [
      "src/components/BlockCardActionMenu.tsx",
      "src/components/ConnectPopover.tsx",
      "src/components/BridgeConnectPopover.tsx",
    ]) {
      const source = readSrc(relPath);
      assert.match(source, /createPortal/, `${relPath} must portal floating popovers to document.body`);
      assert.match(source, /useClampedPopoverPosition/, `${relPath} must clamp coordinates to the viewport`);
      assert.match(source, /"pointerdown"/, `${relPath} must use pointerdown for outside-click dismissal`);
      assert.match(source, /triggerRef/, `${relPath} must scope outside-click checks via triggerRef`);
      assert.match(source, /z-\[55\]/, `${relPath} must render portaled overlays at z-[55]`);
    }

    // Inline matte ConnectPopover branch preserved for BlockLightbox
    const connectPopover = readSrc("src/components/ConnectPopover.tsx");
    assert.match(connectPopover, /surface === "matte"/);

    // Repo-wide sweep: zero accent-black and zero static max-[520px]:pb-[86px]
    const componentFiles = listTsxFilesRecursive(COMPONENTS_ROOT);
    assert.ok(componentFiles.length > 20);
    for (const fullPath of componentFiles) {
      const rel = path.relative(REPO_ROOT, fullPath);
      const content = fs.readFileSync(fullPath, "utf8");
      assert.doesNotMatch(
        content,
        /\baccent-black\b/,
        `${rel} must use accent-[var(--arena-fg)] instead of hardcoded accent-black`
      );
      assert.doesNotMatch(
        content,
        /max-\[520px\]:pb-\[86px\]/,
        `${rel} must not override .arena-page-shell mobile safe-area padding with static max-[520px]:pb-[86px]`
      );
    }

    // Safe-area clearance & divider contrast in globals.css
    const css = readSrc("src/app/globals.css");
    const safeAreaMatches = css.match(
      /padding-bottom:\s*max\(92px,\s*calc\(84px \+ env\(safe-area-inset-bottom\)\)\)/g
    );
    assert.ok(
      safeAreaMatches && safeAreaMatches.length >= 2,
      "globals.css must bump both .arena-page-shell and .arena-settings-shell mobile padding-bottom to max(92px, calc(84px + env(safe-area-inset-bottom)))"
    );
    assert.doesNotMatch(
      css,
      /\.arena-settings-nav-divider\s*\{[^}]*var\(--arena-gray-1\)/,
      ".arena-settings-nav-divider must use var(--arena-border) instead of near-invisible var(--arena-gray-1)"
    );
  });

  it("enforces Are.na parity across hover overlays, filter rails, cards, glass transparency, and mobile modals", () => {
    // HomeWorkspace and ArenaHubWorkspace adopt BlockHoverOverlay without boxed hover pills
    const homeWs = readSrc("src/components/HomeWorkspace.tsx");
    assert.match(homeWs, /BlockHoverOverlay/);
    assert.match(homeWs, /e\.target !== e\.currentTarget/);
    assert.match(homeWs, /failedUrl/);
    assert.doesNotMatch(homeWs, /bg-arena-bg\/95/);
    assert.doesNotMatch(homeWs, /divide-arena-surface/);

    const hubWs = readSrc("src/components/ArenaHubWorkspace.tsx");
    assert.match(hubWs, /BlockHoverOverlay/);
    assert.match(hubWs, /failedUrl/);
    assert.doesNotMatch(hubWs, /bg-arena-bg\/95/);

    // AddBlockCard border + centered caption
    const addBlockCard = readSrc("src/components/AddBlockCard.tsx");
    assert.match(addBlockCard, /border-arena-border/);
    assert.match(addBlockCard, /text-center/);

    // FollowingWorkspace & SearchWorkspace use ArenaFilterRail
    const followingWs = readSrc("src/components/FollowingWorkspace.tsx");
    assert.match(followingWs, /ArenaFilterRail/);

    const searchWs = readSrc("src/components/SearchWorkspace.tsx");
    assert.match(searchWs, /ArenaFilterRail/);
    assert.match(searchWs, /VISIBILITY_BORDER/);
    assert.match(searchWs, /bg-arena-bg p-5/);

    // Glass surface transparency & BridgeConnectPopover parity
    const connectPopover = readSrc("src/components/ConnectPopover.tsx");
    assert.match(connectPopover, /bg-transparent/);
    const addBlockModal = readSrc("src/components/AddBlockModal.tsx");
    assert.match(addBlockModal, /bg-transparent/);

    const bridgePopover = readSrc("src/components/BridgeConnectPopover.tsx");
    assert.match(bridgePopover, /\bw-72\b/);
    assert.doesNotMatch(bridgePopover, /\bw-76\b/);
    assert.match(bridgePopover, /h-3\.5 w-3\.5/);

    // NewChannelModal mobile bottom-sheet & touch targets
    const newChannelModal = readSrc("src/components/NewChannelModal.tsx");
    assert.match(newChannelModal, /max-\[520px\]:items-end/);
    assert.match(newChannelModal, /max-\[520px\]:rounded-t-2xl/);
    assert.match(newChannelModal, /arena-sheet-handle/);
    assert.match(newChannelModal, /min-h-\[44px\]/);

    // BlockLightbox mobile comment delete visibility
    const lightbox = readSrc("src/components/BlockLightbox.tsx");
    assert.match(lightbox, /max-\[520px\]:opacity-70/);
  });
});
