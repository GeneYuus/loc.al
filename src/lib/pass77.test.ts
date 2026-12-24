import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { getBuildRevision } from "./build-revision";
import {
  backfillDemoVaultMedia,
  ensureDemoStoreLoaded,
  resetDemoStoreCacheForTests,
} from "./demo-store";
import {
  getCachedRoute,
  invalidateRouteCache,
  ROUTE_CACHE_BUILD_VERSION_KEY,
  ROUTE_CACHE_SESSION_STORAGE_KEY,
  setCachedRoute,
  syncRouteCacheBuildRevision,
} from "./route-cache";
import { generateBlurDataUrlFromMediaPath, storeMediaBuffer } from "./storage";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("Pass 77: generateBlurDataUrlFromMediaPath generates 24px WebP LQIP locally and rejects remote URLs, non-rasters, and path traversal", async () => {
  const prevMediaRoot = process.env.MEDIA_ROOT;
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "loc-al-lqip-test-"));
  process.env.MEDIA_ROOT = tempRoot;

  try {
    const pngBuffer = await sharp({
      create: {
        width: 96,
        height: 64,
        channels: 3,
        background: { r: 44, g: 88, b: 132 },
      },
    })
      .png()
      .toBuffer();

    const stored = await storeMediaBuffer(pngBuffer, {
      originalFilename: "sample.png",
    });

    const blur = await generateBlurDataUrlFromMediaPath(stored.localFilePath);
    assert.ok(blur, "Expected a WebP data URL for a valid local PNG");
    assert.ok(
      blur.startsWith("data:image/webp;base64,"),
      `Expected data:image/webp;base64, prefix, got ${blur.slice(0, 32)}`
    );

    // Rejects remote URLs without making network requests
    assert.equal(
      await generateBlurDataUrlFromMediaPath("https://example.com/photo.png"),
      null
    );

    // Rejects non-raster files (e.g., PDFs)
    const pdfPath = path.join(tempRoot, "doc.pdf");
    await fsp.writeFile(pdfPath, Buffer.from("%PDF-1.4\n"));
    assert.equal(await generateBlurDataUrlFromMediaPath("doc.pdf"), null);

    // Rejects path traversal attempts outside MEDIA_ROOT
    assert.equal(
      await generateBlurDataUrlFromMediaPath("../../../etc/passwd"),
      null
    );
    assert.equal(await generateBlurDataUrlFromMediaPath(""), null);
  } finally {
    if (prevMediaRoot === undefined) {
      delete process.env.MEDIA_ROOT;
    } else {
      process.env.MEDIA_ROOT = prevMediaRoot;
    }
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
});

test("Pass 77: getBuildRevision prefers LOC_AL_BUILD_REVISION and falls back cleanly", () => {
  assert.equal(
    getBuildRevision({ LOC_AL_BUILD_REVISION: "3d61724deadbeef" }),
    "3d61724deadbeef"
  );
  assert.equal(
    getBuildRevision({ LOC_AL_BUILD_REVISION: "  " }),
    getBuildRevision({})
  );
  assert.equal(
    getBuildRevision({ LOC_AL_BUILD_REVISION: "unknown" }),
    getBuildRevision({})
  );
  assert.ok(getBuildRevision({}).length > 0);
});

test("Pass 77: syncRouteCacheBuildRevision purges stale browser sessionStorage entries on container upgrade while preserving matching builds", () => {
  const store = new Map<string, string>();
  const mockSessionStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };

  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    sessionStorage: mockSessionStorage,
  };

  try {
    invalidateRouteCache();

    // Seed an existing pre-upgrade cache entry
    assert.equal(syncRouteCacheBuildRevision("sha-old-111"), false);
    setCachedRoute("/api/channels/example", { id: "ch-1", stale: true });
    assert.ok(getCachedRoute("/api/channels/example"));
    assert.equal(store.get(ROUTE_CACHE_BUILD_VERSION_KEY), "sha-old-111");
    assert.ok(store.get(ROUTE_CACHE_SESSION_STORAGE_KEY));

    // Same build revision keeps cache intact
    assert.equal(syncRouteCacheBuildRevision("sha-old-111"), false);
    assert.ok(getCachedRoute("/api/channels/example"));

    // New container build revision invalidates both in-memory & sessionStorage caches
    assert.equal(syncRouteCacheBuildRevision("sha-new-222"), true);
    assert.equal(getCachedRoute("/api/channels/example"), null);
    assert.equal(store.get(ROUTE_CACHE_BUILD_VERSION_KEY), "sha-new-222");
    assert.equal(store.get(ROUTE_CACHE_SESSION_STORAGE_KEY), undefined);
  } finally {
    invalidateRouteCache();
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test("Pass 77: backfillDemoVaultMedia regenerates missing blurDataUrl locally on existing demo media with zero network fetches", async () => {
  const envKeys = [
    "DATABASE_URL",
    "PGHOST",
    "MEDIA_ROOT",
    "DEMO_DATA_DIR",
    "LOCAL_DEMO_MODE",
  ];
  const saved: Record<string, string | undefined> = {};
  for (const key of envKeys) {
    saved[key] = process.env[key];
    delete process.env[key];
  }

  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "loc-al-demo-p77-"));
  process.env.DEMO_DATA_DIR = tempDir;
  resetDemoStoreCacheForTests();

  try {
    const store = await ensureDemoStoreLoaded();

    // Store a real local PNG into demo media root and attach to a block with blurDataUrl = null
    const pngBuffer = await sharp({
      create: {
        width: 80,
        height: 80,
        channels: 3,
        background: { r: 22, g: 22, b: 22 },
      },
    })
      .png()
      .toBuffer();

    const stored = await storeMediaBuffer(pngBuffer, {
      originalFilename: "legacy-mirrored.png",
    });

    const targetBlock = store.blocks.find((b) => b.type === "Image");
    assert.ok(targetBlock, "Expected a seeded Image block in demo store");
    const targetBlockId = targetBlock.id;
    targetBlock.localFilePath = stored.localFilePath;
    targetBlock.thumbFilePath = stored.thumbFilePath;
    targetBlock.blurDataUrl = null;

    const result = await backfillDemoVaultMedia();
    assert.ok(
      result.blocksLqipBackfilled >= 1,
      `Expected >= 1 backfilled block LQIP, got ${result.blocksLqipBackfilled}`
    );
    const updatedBlock = store.blocks.find((b) => b.id === targetBlockId);
    assert.ok(
      typeof updatedBlock?.blurDataUrl === "string" &&
        updatedBlock.blurDataUrl.startsWith("data:image/webp;base64,"),
      "Expected target block blurDataUrl to be populated after demo backfill"
    );
  } finally {
    resetDemoStoreCacheForTests();
    for (const key of envKeys) {
      if (saved[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved[key];
      }
    }
    await fsp.rm(tempDir, { recursive: true, force: true });
  }
});

test("Pass 77: worker-safe boundary, upgrade cache purge, collaborator refresh self-heal, Docker build revision, and Settings maintenance contracts", () => {
  // Worker-safe modules must remain 100% free of next/* and server-only imports
  for (const modPath of [
    "src/lib/vault-upgrade-backfill.ts",
    "src/lib/build-revision.ts",
    "src/lib/block-repair.ts",
  ]) {
    const src = readSrc(modPath);
    assert.doesNotMatch(src, /from\s+["']next\//, `${modPath} must not import next/*`);
    assert.doesNotMatch(
      src,
      /["']server-only["']/,
      `${modPath} must not import server-only`
    );
  }

  // Block repair uses cursor pagination rather than stopping at 400 rows
  const blockRepairSrc = readSrc("src/lib/block-repair.ts");
  assert.match(blockRepairSrc, /gt\(blocks\.id,\s*cursorId\)/);
  assert.match(blockRepairSrc, /while\s*\(scanned\s*<\s*maxScan\)/);

  // Backfill API route enforces same-origin CSRF + session authentication
  const backfillRouteSrc = readSrc("src/app/api/sync/backfill/route.ts");
  assert.match(backfillRouteSrc, /isAllowedCookieOrigin\(request\)/);
  assert.match(backfillRouteSrc, /getOptionalSession\(request\)/);
  assert.match(backfillRouteSrc, /runVaultUpgradeBackfill/);
  assert.match(backfillRouteSrc, /backfillDemoVaultMedia/);

  // Channel refresh route performs fail-closed collaborator self-heal & arenaSlug fallback
  const refreshRouteSrc = readSrc("src/app/api/channels/[slug]/refresh/route.ts");
  assert.match(refreshRouteSrc, /createArenaV3ClientForUser/);
  assert.match(refreshRouteSrc, /detectArenaRemoteCollaboratorCanAdd/);
  assert.match(refreshRouteSrc, /upsertChannelCollaborator/);
  assert.match(refreshRouteSrc, /invalidateMediaAuthCache/);
  assert.match(refreshRouteSrc, /channels\.arenaSlug/);

  // Worker boots with upgrade cache purge and enqueues deduplicated vault upgrade backfill
  const workerSrc = readSrc("src/worker/index.ts");
  assert.match(workerSrc, /case\s+"backfill-vault-upgrade":/);
  assert.match(workerSrc, /purgeStaleHttpCachesOnUpgrade/);
  assert.match(workerSrc, /enqueueVaultUpgradeBackfill/);

  // Docker workflow & Dockerfile inject LOC_AL_BUILD_REVISION in pure ASCII
  const workflowSrc = readSrc(".github/workflows/docker-publish.yml");
  const dockerfileSrc = readSrc("docker/Dockerfile");
  assert.match(workflowSrc, /LOC_AL_BUILD_REVISION=\$\{\{\s*github\.sha\s*\}\}/);
  assert.match(dockerfileSrc, /ARG LOC_AL_BUILD_REVISION=unknown/);
  assert.match(dockerfileSrc, /ENV LOC_AL_BUILD_REVISION=\$\{LOC_AL_BUILD_REVISION\}/);
  for (const [label, content] of [
    ["docker-publish.yml", workflowSrc],
    ["docker/Dockerfile", dockerfileSrc],
  ]) {
    for (let i = 0; i < content.length; i += 1) {
      assert.ok(
        content.charCodeAt(i) <= 0x7f,
        `${label} must be 100% pure ASCII (found char ${content.charCodeAt(i)} at index ${i})`
      );
    }
  }

  // Health route, RootLayout meta tag, and Settings maintenance button are wired
  const healthSrc = readSrc("src/app/api/health/route.ts");
  const layoutSrc = readSrc("src/app/layout.tsx");
  const settingsSrc = readSrc("src/components/settings/ArenaConnectionSection.tsx");
  assert.match(healthSrc, /buildRevision/);
  assert.match(layoutSrc, /<meta name="loc-al-build" content=\{buildRevision\} \/>/);
  assert.match(settingsSrc, /\/api\/sync\/backfill/);
  assert.match(settingsSrc, /Backfill media &amp; caches|Backfill media & caches/);
});
