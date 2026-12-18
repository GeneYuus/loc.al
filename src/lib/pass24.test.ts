import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { isRemoteIdentityLocalOwner } from "@/lib/arena-bridge-core";
import {
  connectDemoBridgedBlock,
  ensureDemoStoreLoaded,
  getDemoChannelDetail,
  getDemoSyncStatsAndChannels,
  removeDemoFollowedChannelMirror,
  resetDemoStoreCacheForTests,
  upsertDemoArenaChannelAndBlocks,
} from "@/lib/demo-store";
import {
  glassPopoverUpVariants,
  glassPopoverVariants,
  sheetBottomVariants,
} from "@/lib/motion";
import { evaluatePruneSafetyGate, type PruneCandidateRecord } from "@/lib/quota-pruner";
import { reclaimUnreferencedMediaFiles } from "@/lib/storage";
import {
  SESSION_SPLASH_SEEN_KEY,
  shouldAutoOpenLandingSplash,
} from "@/lib/vault-navigation";

const ROOT = process.cwd();

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

describe("Pass 24: Pulled media external ownership & zero block-quota impact", () => {
  it("isRemoteIdentityLocalOwner fails closed when identity or linked credentials are missing or mismatched", () => {
    assert.equal(
      isRemoteIdentityLocalOwner(
        { id: null, slug: null },
        { myArenaUserId: 1001, myArenaSlug: "gene" }
      ),
      false
    );

    assert.equal(
      isRemoteIdentityLocalOwner(
        { id: 2002, slug: "maya" },
        { myArenaUserId: null, myArenaSlug: null }
      ),
      false
    );

    assert.equal(
      isRemoteIdentityLocalOwner(
        { id: 2002, slug: "gene" },
        { myArenaUserId: 1001, myArenaSlug: "gene" }
      ),
      false,
      "Mismatched numeric Are.na user ID must never match even if slug collides"
    );

    assert.equal(
      isRemoteIdentityLocalOwner(
        { id: null, slug: "" },
        { myArenaUserId: 1001, myArenaSlug: "gene" }
      ),
      false
    );

    assert.equal(
      isRemoteIdentityLocalOwner(
        { id: 1001, slug: "gene" },
        { myArenaUserId: 1001, myArenaSlug: "gene" }
      ),
      true
    );

    assert.equal(
      isRemoteIdentityLocalOwner(
        { id: null, slug: "Gene" },
        { myArenaUserId: null, myArenaSlug: "gene" }
      ),
      true
    );
  });

  it("evaluatePruneSafetyGate rejects external channelOwnerId with not_authored_by_user", () => {
    const candidate: PruneCandidateRecord = {
      connectionId: "conn-ext-1",
      blockId: "blk-ext-1",
      blockAuthorId: "local-owner-1",
      channelId: "ch-ext-1",
      channelOwnerId: "remote-user-maya",
      channelSlug: "maya-visual-research",
      channelTitle: "Maya Visual Research",
      channelBridgeSyncMode: "pull_mirror",
      channelProtectFromPrune: false,
      ownerUsername: "maya",
      blockTitle: "Poster",
      blockType: "Image",
      blockContentMd: null,
      blockSourceUrl: null,
      blockLocalFilePath: "sha256/aa/test.png",
      blockLocalVerifiedSha256: "deadbeef",
      blockArenaBlockId: 8001,
      blockArenaSnapshotJson: { id: 8001 },
      blockProtectFromPrune: false,
      connectionArenaConnectionId: 9001,
      connectionIsPinned: false,
      connectionProtectFromPrune: false,
      connectionLocalVerifiedSha256: "deadbeef",
      connectedAt: new Date("2025-01-01T00:00:00.000Z"),
      blockHasShieldedOrPinnedPeer: false,
    };

    const result = evaluatePruneSafetyGate({
      candidate,
      autoPruneEnabled: true,
      tokenScope: "write",
      liveDiskSha256: "deadbeef",
      expectedAuthorId: "local-owner-1",
    });

    assert.equal(result.eligible, false);
    assert.equal(result.skipReason, "not_authored_by_user");
  });

  it("mirrored external channels & pulled blocks stay strictly outside local ownership, contribute 0 quota, and reclaim disk files cleanly on local removal", async (t) => {
    const prevDemoDir = process.env.DEMO_DATA_DIR;
    const prevMediaRoot = process.env.MEDIA_ROOT;
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-pass24-"));
    const tmpMedia = path.join(tmpBase, "media");
    fs.mkdirSync(tmpMedia, { recursive: true });

    process.env.DEMO_DATA_DIR = tmpBase;
    process.env.MEDIA_ROOT = tmpMedia;
    resetDemoStoreCacheForTests();

    t.after(() => {
      resetDemoStoreCacheForTests();
      if (prevDemoDir === undefined) {
        delete process.env.DEMO_DATA_DIR;
      } else {
        process.env.DEMO_DATA_DIR = prevDemoDir;
      }
      if (prevMediaRoot === undefined) {
        delete process.env.MEDIA_ROOT;
      } else {
        process.env.MEDIA_ROOT = prevMediaRoot;
      }
      fs.rmSync(tmpBase, { recursive: true, force: true });
    });

    const store = await ensureDemoStoreLoaded();
    const localOwnerId = store.user.id;
    const ownChannel = store.channels.find((c) => c.ownerId === localOwnerId);
    assert.ok(ownChannel, "Expected a seeded local owned channel");

    const nowIso = new Date().toISOString();
    const mirrored = await upsertDemoArenaChannelAndBlocks({
      syncMode: "bidirectional", // Should be forced to pull_mirror for external owner
      myArenaUserId: 1001,
      myArenaSlug: "local-owner-arena",
      channel: {
        arenaChannelId: 777001,
        slug: "brutalist-archival-posters",
        title: "Brutalist Archival Posters",
        visibility: "closed",
        descriptionMd: "External curated board",
        ownerName: "Maya Lin",
        ownerSlug: "maya-lin",
        ownerArenaUserId: 555001,
        blockCount: 2,
        totalContents: 2,
        updatedAt: nowIso,
        arenaUrl: "https://www.are.na/maya-lin/brutalist-archival-posters",
      },
      blocks: [
        {
          arenaBlockId: 888001,
          type: "Image",
          rawArenaType: "Image",
          title: "Unattributed External Scan",
          descriptionMd: null,
          contentMd: null,
          sourceUrl: "https://example.com/poster-1",
          previewImageUrl: null,
          thumbnailUrl: null,
          attachmentFilename: null,
          attachmentContentType: null,
          attachmentFileSize: null,
          embedHtml: null,
          authorName: "",
          authorSlug: "", // Empty author metadata must NEVER fall back to local user
          arenaAuthorId: null,
          arenaUrl: "https://www.are.na/block/888001",
          state: "available",
          position: 1,
          pinned: false,
          updatedAt: nowIso,
        },
        {
          arenaBlockId: 888002,
          type: "Image",
          rawArenaType: "Image",
          title: "Collected Reference Print",
          descriptionMd: null,
          contentMd: null,
          sourceUrl: "https://example.com/poster-2",
          previewImageUrl: null,
          thumbnailUrl: null,
          attachmentFilename: null,
          attachmentContentType: null,
          attachmentFileSize: null,
          embedHtml: null,
          authorName: "Kai Sato",
          authorSlug: "kai-sato",
          arenaAuthorId: 555002,
          arenaUrl: "https://www.are.na/block/888002",
          state: "available",
          position: 2,
          pinned: false,
          updatedAt: nowIso,
        },
      ],
    });

    assert.notEqual(mirrored.channel.ownerUsername, store.user.username);
    assert.equal(mirrored.channel.isOwnChannel, false);
    assert.equal(mirrored.channel.bridgeSyncMode, "pull_mirror");

    // Every mirrored block must remain outside local ownership and read-only
    const mirroredDetail = await getDemoChannelDetail(mirrored.channel.slug);
    assert.ok(mirroredDetail);
    assert.equal(mirroredDetail.connections.length, 2);
    for (const conn of mirroredDetail.connections) {
      assert.notEqual(
        conn.block.authorId,
        localOwnerId,
        `Pulled block "${conn.block.title}" must NEVER be attributed to local user`
      );
      assert.equal(conn.block.ownership, "external_arena");
      assert.equal(conn.block.canEdit, false);
      assert.equal(conn.block.canDelete, false);
    }

    // Attach real disk files inside MEDIA_ROOT to both external blocks
    const orphanRel = "sha256/aa/orphan-poster.bin";
    const collectedRel = "sha256/bb/collected-poster.bin";
    const orphanAbs = path.join(tmpMedia, orphanRel);
    const collectedAbs = path.join(tmpMedia, collectedRel);
    fs.mkdirSync(path.dirname(orphanAbs), { recursive: true });
    fs.mkdirSync(path.dirname(collectedAbs), { recursive: true });
    fs.writeFileSync(orphanAbs, Buffer.alloc(4096, 1));
    fs.writeFileSync(collectedAbs, Buffer.alloc(2048, 2));

    const refreshedStore = await ensureDemoStoreLoaded();
    const blk1 = refreshedStore.blocks.find((b) => b.arenaBlockId === 888001);
    const blk2 = refreshedStore.blocks.find((b) => b.arenaBlockId === 888002);
    assert.ok(blk1 && blk2);
    blk1.localFilePath = orphanRel;
    blk2.localFilePath = collectedRel;

    // Collect blk2 into local user's own channel — must still remain external and 0 quota impact
    const collectedResult = await connectDemoBridgedBlock({
      channelIds: [ownChannel.id],
      myArenaUserId: 1001,
      myArenaSlug: "local-owner-arena",
      block: {
        arenaBlockId: 888002,
        type: "Image",
        rawArenaType: "Image",
        title: "Collected Reference Print",
        descriptionMd: null,
        contentMd: null,
        sourceUrl: "https://example.com/poster-2",
        previewImageUrl: null,
        thumbnailUrl: null,
        attachmentFilename: null,
        attachmentContentType: null,
        attachmentFileSize: null,
        embedHtml: null,
        authorName: "Kai Sato",
        authorSlug: "kai-sato",
        arenaAuthorId: 555002,
        arenaUrl: "https://www.are.na/block/888002",
        state: "available",
        position: 2,
        pinned: false,
        updatedAt: nowIso,
      },
    });
    assert.notEqual(collectedResult.block.authorId, localOwnerId);
    assert.equal(collectedResult.block.ownership, "external_arena");

    const statsBefore = await getDemoSyncStatsAndChannels();
    assert.equal(
      statsBefore.stats.ownedSyncedBlocks,
      0,
      "External pulled blocks must contribute 0 to owned synced block quota"
    );
    assert.equal(statsBefore.followedChannels.length, 1);

    // Remove the external mirrored channel locally to free disk space
    const removal = await removeDemoFollowedChannelMirror(mirrored.channel.id);
    assert.equal(removal.removed, true);
    assert.equal(removal.removedOrphanBlocks, 1);
    assert.equal(removal.preservedCollectedBlocks, 1);
    assert.equal(removal.removedMediaFiles, 1);
    assert.equal(removal.freedBytes, 4096);

    // Orphan file deleted, collected file preserved on disk!
    assert.equal(fs.existsSync(orphanAbs), false);
    assert.equal(fs.existsSync(collectedAbs), true);

    // Channel no longer attributed to external user locally
    const afterRemoval = await getDemoChannelDetail(mirrored.channel.slug);
    assert.equal(afterRemoval, null);
  });

  it("reclaimUnreferencedMediaFiles blocks path traversal and preserves referenced paths", async (t) => {
    const prevMediaRoot = process.env.MEDIA_ROOT;
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-reclaim-"));
    const mediaDir = path.join(tmpRoot, "media");
    fs.mkdirSync(mediaDir, { recursive: true });
    process.env.MEDIA_ROOT = mediaDir;

    t.after(() => {
      if (prevMediaRoot === undefined) {
        delete process.env.MEDIA_ROOT;
      } else {
        process.env.MEDIA_ROOT = prevMediaRoot;
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    });

    const outsideFile = path.join(tmpRoot, "outside-secret.txt");
    const keepFile = path.join(mediaDir, "keep.bin");
    const dropFile = path.join(mediaDir, "drop.bin");
    fs.writeFileSync(outsideFile, "do-not-delete");
    fs.writeFileSync(keepFile, Buffer.alloc(128, 7));
    fs.writeFileSync(dropFile, Buffer.alloc(512, 9));

    const result = await reclaimUnreferencedMediaFiles({
      candidatePaths: ["../outside-secret.txt", "keep.bin", "drop.bin", "https://remote.invalid/img.png"],
      stillReferencedPaths: new Set(["keep.bin"]),
    });

    assert.equal(result.removedFiles, 1);
    assert.equal(result.freedBytes, 512);
    assert.equal(fs.existsSync(outsideFile), true);
    assert.equal(fs.existsSync(keepFile), true);
    assert.equal(fs.existsSync(dropFile), false);
  });

  it("local mirror removal route stays strictly local (no Are.na delete calls) and enforces CSRF", () => {
    const followedRoute = readSource("src/app/api/sync/followed/[id]/route.ts");
    assert.match(followedRoute, /reclaimUnreferencedMediaFiles/);
    assert.match(followedRoute, /isAllowedCookieOrigin/);
    assert.doesNotMatch(followedRoute, /deleteArenaChannel|deleteConnection|arenaClient/i);

    const channelsRoute = readSource("src/app/api/channels/[slug]/route.ts");
    assert.match(channelsRoute, /canMutateOwnedResource/);
  });
});

describe("Pass 24: Apple Liquid Glass, adaptive GPU motion, modal accessibility & session splash gate", () => {
  it("defines 4-theme Liquid Glass / Specular FX tokens, scrim, well, and reduced-transparency fallbacks in globals.css", () => {
    const css = readSource("src/app/globals.css");
    for (const token of [
      "--arena-glass-bg",
      "--spec-popover-bg",
      "--spec-modal-bg",
      "--spec-pill-bg",
      "--spec-rim-top",
      "--arena-glass-well",
      "--arena-scrim",
      ".arena-spec-surface",
      ".arena-spec-popover",
      ".arena-spec-modal",
      ".arena-spec-pill",
      ".arena-liquid-glass",
      ".arena-liquid-glass-subtle",
      ".arena-liquid-glass-well",
      ".arena-scrim",
      "@media (prefers-reduced-transparency: reduce)",
    ]) {
      assert.ok(css.includes(token), `Missing expected CSS token/class: ${token}`);
    }

    for (const themeSelector of [
      '[data-theme="dark"]',
      '[data-theme="dawn"]',
      '[data-theme="dusk"]',
    ]) {
      assert.ok(css.includes(themeSelector), `Missing theme selector ${themeSelector}`);
    }
  });

  it("wraps motion root in LazyMotion + domAnimation and exports stationary opacity popover & sheet variants", () => {
    const shell = readSource("src/components/MotionShell.tsx");
    assert.match(shell, /LazyMotion/);
    assert.match(shell, /domAnimation/);
    assert.match(shell, /MotionConfig\s+reducedMotion="user"/);

    assert.ok(glassPopoverVariants.hidden);
    assert.ok(glassPopoverUpVariants.hidden);
    assert.ok(sheetBottomVariants.hidden);

    const upHidden = glassPopoverUpVariants.hidden as { opacity?: number; y?: number };
    assert.equal(upHidden.opacity, 0);
    assert.equal(upHidden.y, undefined);
  });

  it("eliminates layout projection on small toggle thumbs and stacked double backdrop-filter on lightbox & splash", () => {
    const vaultOverlay = readSource("src/components/VaultOverlayProvider.tsx");
    const appearanceSettings = readSource("src/components/settings/AppearanceSplashSection.tsx");
    const lightbox = readSource("src/components/BlockLightbox.tsx");

    assert.doesNotMatch(vaultOverlay, /<motion\.span[\s\S]{0,80}\blayout\b/);
    assert.doesNotMatch(appearanceSettings, /<motion\.span[\s\S]{0,80}\blayout\b/);
    assert.match(vaultOverlay, /justify-end border-arena-fg bg-arena-fg/);
    assert.match(appearanceSettings, /justify-end border-arena-fg bg-arena-fg/);

    assert.doesNotMatch(lightbox, /arena-liquid-glass-veil/);
    assert.match(lightbox, /arena-scrim fixed inset-0 z-\[70\]/);
    assert.doesNotMatch(vaultOverlay, /arena-liquid-glass-veil/);
    assert.match(vaultOverlay, /arena-scrim fixed inset-0 z-\[80\]/);
  });

  it("enforces shared useModalAccessibility hook and semantic z-index ladder across all overlays", () => {
    const expectedHookFiles = [
      "src/components/VaultOverlayProvider.tsx",
      "src/components/BlockLightbox.tsx",
      "src/components/AddBlockModal.tsx",
      "src/components/NewChannelModal.tsx",
      "src/components/ArenaConnectModal.tsx",
      "src/components/GuestAuthPromptModal.tsx",
      "src/components/PresentationMode.tsx",
      "src/components/settings/AutoPruneQuotaSection.tsx",
    ];
    for (const file of expectedHookFiles) {
      const content = readSource(file);
      assert.match(content, /useModalAccessibility/, `${file} must wire useModalAccessibility`);
    }

    const topBar = readSource("src/components/TopBar.tsx");
    assert.match(topBar, /<header\s+className="fixed inset-x-0 top-0 z-\[30\][^"]*bg-arena-bg/);
    assert.match(topBar, /fixed inset-x-0 bottom-0 z-\[40\]/);
    assert.match(topBar, /glassPopoverUpVariants/);

    for (const modalFile of [
      "src/components/AddBlockModal.tsx",
      "src/components/NewChannelModal.tsx",
      "src/components/ArenaConnectModal.tsx",
      "src/components/GuestAuthPromptModal.tsx",
      "src/components/settings/AutoPruneQuotaSection.tsx",
    ]) {
      const content = readSource(modalFile);
      assert.match(content, /z-\[60\]/, `${modalFile} must use z-[60] modal layer`);
      assert.match(content, /<LiquidGlassSurface\b/, `${modalFile} must use LiquidGlassSurface`);
    }

    assert.match(readSource("src/components/AddBlockModal.tsx"), /sheetBottomVariants/);
    assert.match(readSource("src/components/PresentationMode.tsx"), /z-\[70\]/);
  });

  it("gates home splash auto-open to at most once per browser session", () => {
    assert.equal(SESSION_SPLASH_SEEN_KEY, "loc-al-splash-seen");

    assert.equal(
      shouldAutoOpenLandingSplash({
        pathname: "/",
        search: "",
        showLandingSplash: true,
        seenThisSession: false,
      }),
      true
    );

    assert.equal(
      shouldAutoOpenLandingSplash({
        pathname: "/",
        search: "",
        showLandingSplash: true,
        seenThisSession: true,
      }),
      false
    );

    assert.equal(
      shouldAutoOpenLandingSplash({
        pathname: "/",
        search: "",
        showLandingSplash: false,
        seenThisSession: false,
      }),
      false
    );
  });
});
