import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  clearDemoArenaPat,
  getDemoArenaConnectionSummary,
  getDemoArenaResolvedToken,
  resetDemoArenaCredForTests,
  saveDemoArenaPat,
} from "./demo-arena-cred";
import {
  getDemoMediaDir,
  hasConfiguredPostgresEnv,
  isDemoModeEnabled,
  resolveEffectiveMediaRoot,
} from "./demo-mode";
import {
  cacheDemoDiscoveryBlocks,
  createDemoBlock,
  createDemoChannel,
  createDemoComment,
  createDemoConnection,
  ensureDemoStoreLoaded,
  getDemoBlockDetail,
  getDemoChannelDetail,
  getDemoDiscoveryFeed,
  getDemoFeed,
  getDemoProfile,
  promoteDemoDiscoveryItem,
  resetDemoStoreCacheForTests,
  searchDemoVault,
  upsertDemoArenaChannelAndBlocks,
} from "./demo-store";
import { toMediaUrl } from "./media-url";
import { resolveMediaPath } from "./storage";

describe("Demo directory fallback (preview mode & Docker handoff)", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    "DATABASE_URL",
    "PGHOST",
    "LOC_AL_DB_PASSWORD",
    "ARENA_DB_PASSWORD",
    "MEDIA_ROOT",
    "DEMO_DATA_DIR",
    "LOCAL_DEMO_MODE",
    "SESSION_ENCRYPTION_KEY",
    "ARENA_ACCESS_TOKEN",
  ];
  let tempDemoDir = "";

  beforeEach(async () => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    tempDemoDir = await fs.mkdtemp(path.join(os.tmpdir(), "loc-al-demo-test-"));
    process.env.DEMO_DATA_DIR = tempDemoDir;
    resetDemoStoreCacheForTests();
    resetDemoArenaCredForTests();
  });

  afterEach(async () => {
    resetDemoStoreCacheForTests();
    resetDemoArenaCredForTests();
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    if (tempDemoDir) {
      await fs.rm(tempDemoDir, { recursive: true, force: true });
    }
  });

  it("enables demo mode automatically when no Postgres env vars exist, and strictly disables when Docker DB env is set", () => {
    assert.equal(hasConfiguredPostgresEnv(), false);
    assert.equal(isDemoModeEnabled(), true);

    process.env.DATABASE_URL = "postgresql://loc_al:secret@loc-al-db:5432/loc_al";
    assert.equal(hasConfiguredPostgresEnv(), true);
    assert.equal(isDemoModeEnabled(), false);
    delete process.env.DATABASE_URL;

    process.env.PGHOST = "loc-al-db";
    assert.equal(hasConfiguredPostgresEnv(), true);
    assert.equal(isDemoModeEnabled(), false);
    delete process.env.PGHOST;

    process.env.LOC_AL_DB_PASSWORD = "demo-password";
    assert.equal(hasConfiguredPostgresEnv(), true);
    assert.equal(isDemoModeEnabled(), false);
    delete process.env.LOC_AL_DB_PASSWORD;

    process.env.ARENA_DB_PASSWORD = "demo-password";
    assert.equal(hasConfiguredPostgresEnv(), true);
    assert.equal(isDemoModeEnabled(), false);
    delete process.env.ARENA_DB_PASSWORD;

    process.env.LOCAL_DEMO_MODE = "false";
    assert.equal(isDemoModeEnabled(), false);
  });

  it("falls back to DEMO_DATA_DIR/media when MEDIA_ROOT is unset, respects explicit MEDIA_ROOT, and blocks path traversal", () => {
    assert.equal(resolveEffectiveMediaRoot(), getDemoMediaDir());
    assert.equal(resolveEffectiveMediaRoot(), path.join(tempDemoDir, "media"));

    assert.throws(
      () => resolveMediaPath("../../etc/passwd"),
      /escapes configured MEDIA_ROOT/i
    );
    assert.throws(
      () => resolveMediaPath("sha256/ab/../../../secret.txt"),
      /escapes configured MEDIA_ROOT/i
    );

    const customMediaRoot = path.join(tempDemoDir, "custom-docker-media");
    process.env.MEDIA_ROOT = customMediaRoot;
    assert.equal(resolveEffectiveMediaRoot(), path.resolve(customMediaRoot));
  });

  it("auto-seeds curated channels, all 6 block types, local SHA-256 media files, feed, discovery, profile, and search", async () => {
    const store = await ensureDemoStoreLoaded();
    assert.equal(store.user.username, "local");
    assert.ok(store.channels.length >= 4);

    const seededTypes = new Set(store.blocks.map((b) => b.type));
    for (const expectedType of [
      "Image",
      "Text",
      "Link",
      "Attachment",
      "Media",
      "Channel",
    ] as const) {
      assert.ok(
        seededTypes.has(expectedType),
        `Expected seeded demo store to include block type ${expectedType}`
      );
    }

    // Verify seeded media files physically exist inside the demo media directory
    const mediaBlocks = store.blocks.filter((b) => Boolean(b.localFilePath));
    assert.ok(mediaBlocks.length >= 6);
    for (const block of mediaBlocks) {
      const absPath = resolveMediaPath(block.localFilePath!);
      const stat = await fs.stat(absPath);
      assert.ok(stat.isFile() && stat.size > 0);
    }

    const feed = await getDemoFeed(12);
    assert.ok(feed.groups.length > 0);

    const discovery = await getDemoDiscoveryFeed({
      seed: 42,
      cursor: 0,
      limit: 24,
      scope: "all",
    });
    assert.ok(discovery.items.length > 0);
    assert.ok(discovery.sourceCounts.localVault > 0);
    assert.ok(discovery.sourceCounts.arenaCache > 0);

    const profile = await getDemoProfile("local", "updated");
    assert.ok(profile !== null);
    assert.equal(profile.channels.length, store.channels.length);

    const search = await searchDemoVault({
      query: "Monolith",
      type: "All",
      origin: "All",
    });
    assert.ok(search.blocks.length >= 1);
  });

  it("persists interactive channel/block/connection/comment/discovery mutations atomically across reloads", async () => {
    const createdCh = await createDemoChannel({
      title: "Preview Field Studies",
      descriptionMd: "Created interactively in demo mode",
      visibility: "open",
    });
    assert.equal(createdCh.slug, "preview-field-studies");

    const createdBlock = await createDemoBlock({
      type: "Text",
      title: "Demo Field Note",
      contentMd: "Testing persistence in `.loc-al-demo/store.json`.",
      channelId: createdCh.id,
    });
    assert.ok(createdBlock.connection !== null);

    await createDemoComment({
      blockId: createdBlock.block.id,
      bodyMd: "Saved comment in demo store.",
    });

    const discovery = await getDemoDiscoveryFeed({ seed: 7, cursor: 0, limit: 20 });
    const ephemeralItem = discovery.items.find((i) => i.discoveryItemId);
    assert.ok(ephemeralItem?.discoveryItemId);
    const promoted = await promoteDemoDiscoveryItem({
      discoveryItemId: ephemeralItem.discoveryItemId,
      channelIds: [createdCh.id],
    });
    assert.deepEqual(promoted.connectedChannelIds, [createdCh.id]);

    // Also connect a distinct seeded block to the newly created channel
    const store = await ensureDemoStoreLoaded();
    const firstSeededBlock = store.blocks.find(
      (b) => b.type === "Image" && b.id !== promoted.blockId
    )!;
    const extraConn = await createDemoConnection({
      channelId: createdCh.id,
      blockId: firstSeededBlock.id,
    });
    assert.equal(extraConn.alreadyConnected, false);

    // Clear in-memory cache and reload from disk to prove atomic JSON persistence
    resetDemoStoreCacheForTests();

    const reloadedCh = await getDemoChannelDetail("preview-field-studies");
    assert.ok(reloadedCh !== null);
    assert.equal(reloadedCh.connections.length, 3);

    const reloadedBlock = await getDemoBlockDetail(createdBlock.block.id);
    assert.ok(reloadedBlock !== null);
    assert.equal(reloadedBlock.comments.length, 1);
    assert.equal(reloadedBlock.comments[0]?.bodyMd, "Saved comment in demo store.");
  });

  it("encrypts preview Are.na PATs with AES-256-GCM without ever persisting plaintext on disk", async () => {
    const fakeSecretToken = "arena_pat_super_secret_preview_token_123456";
    process.env.SESSION_ENCRYPTION_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    const saved = await saveDemoArenaPat(fakeSecretToken, {
      verifier: async () => ({
        arenaUserId: 4242,
        arenaUsername: "archivist",
        arenaFullName: "Archivist",
        arenaTier: "premium",
        scope: "write",
      }),
    });

    assert.equal(saved.arenaConnection.connected, true);
    assert.equal(saved.arenaConnection.arenaUsername, "archivist");
    assert.equal(saved.warning, null);

    // Ensure disk file contains ciphertext and never the raw token
    const credPath = path.join(tempDemoDir, "arena-cred.enc.json");
    const rawDisk = await fs.readFile(credPath, "utf8");
    assert.equal(rawDisk.includes(fakeSecretToken), false);
    assert.ok(rawDisk.includes("accessTokenEnc"));

    // Reset memory cache and verify encrypted reload works
    resetDemoArenaCredForTests();
    const summary = getDemoArenaConnectionSummary();
    assert.equal(summary?.arenaUsername, "archivist");
    const resolved = getDemoArenaResolvedToken();
    assert.equal(resolved.token, fakeSecretToken);
    assert.equal(resolved.source, "user");

    // Disconnect clears both memory and disk
    await clearDemoArenaPat();
    assert.equal(getDemoArenaConnectionSummary(), null);
    assert.equal(getDemoArenaResolvedToken().token, null);
  });

  it("handles safe remote media URLs while blocking unsafe schemes and encoding local paths", () => {
    assert.equal(
      toMediaUrl("https://images.are.na/example/photo.jpg"),
      "https://images.are.na/example/photo.jpg"
    );
    assert.equal(toMediaUrl("javascript:alert(1)"), null);
    assert.equal(toMediaUrl("data:text/html,<script>alert(1)</script>"), null);
    assert.equal(toMediaUrl("sha256/ab/example.png"), "/api/media/sha256/ab/example.png");
  });

  it("upserts synced Are.na channels/blocks and caches discovery items idempotently", async () => {
    const channelPreview = {
      arenaChannelId: 777001,
      slug: "type-studies",
      title: "Type Studies",
      descriptionMd: "Pulled from Are.na",
      visibility: "open" as const,
      ownerName: "Archivist",
      ownerSlug: "archivist",
      blockCount: 1,
      totalContents: 1,
      updatedAt: new Date().toISOString(),
      arenaUrl: "https://www.are.na/archivist/type-studies",
    };
    const blockPreview = {
      arenaBlockId: 888001,
      type: "Image" as const,
      rawArenaType: "Image",
      state: "available",
      title: "Specimen 01",
      descriptionMd: null,
      contentMd: null,
      sourceUrl: "https://example.com/specimen",
      embedHtml: null,
      thumbnailUrl: "https://images.are.na/specimen-thumb.jpg",
      previewImageUrl: "https://images.are.na/specimen-display.jpg",
      attachmentUrl: null,
      attachmentFilename: null,
      attachmentContentType: null,
      attachmentFileSize: null,
      authorName: "Archivist",
      authorSlug: "archivist",
      updatedAt: new Date().toISOString(),
      arenaUrl: "https://www.are.na/block/888001",
      position: 0,
      pinned: false,
    };

    const first = await upsertDemoArenaChannelAndBlocks({
      channel: channelPreview,
      blocks: [blockPreview],
    });
    assert.equal(first.blocksUpserted, 1);
    assert.equal(first.connectionsUpserted, 1);

    // Re-running sync on the same channel/block should not duplicate connections
    const second = await upsertDemoArenaChannelAndBlocks({
      channel: channelPreview,
      blocks: [blockPreview],
    });
    assert.equal(second.connectionsUpserted, 0);

    // Caching an un-vaulted remote block into discovery should be idempotent
    const cached1 = await cacheDemoDiscoveryBlocks([
      { ...blockPreview, arenaBlockId: 888002, title: "Live Feed Item" },
    ]);
    const cached2 = await cacheDemoDiscoveryBlocks([
      { ...blockPreview, arenaBlockId: 888002, title: "Live Feed Item" },
    ]);
    assert.equal(cached1, 1);
    assert.equal(cached2, 0);
  });
});

