import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { asc, eq, inArray, sql } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { discoveryItems, type DiscoveryItem } from "@/db/schema";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import { ssrfSafeFetch } from "@/lib/scraper";
import {
  detectAllowedFileType,
  generateBlurDataUrl,
  getMediaRoot,
  isAnimatedWebpBuffer,
  looksLikeSvgBuffer,
  sanitizeSvg,
} from "@/lib/storage";
import type { BlockType, EphemeralDiscoverySource } from "@/lib/types";

if (typeof window !== "undefined") {
  throw new Error("cache-budget.ts must never be imported in client code.");
}

export const DISCOVERY_CACHE_DIR_NAME = "discovery-cache";
export const DISCOVERY_GC_TRIGGER_RATIO = 0.95;
export const DISCOVERY_GC_TARGET_RATIO = 0.85;
export const DEFAULT_DISCOVERY_CACHE_MAX_GB = 10;
const MAX_DISCOVERY_THUMB_FETCH_BYTES = 12 * 1024 * 1024;
const MAX_DISCOVERY_ASSET_FETCH_BYTES = 32 * 1024 * 1024;
const DISCOVERY_THUMB_EDGE_PX = 800;
const BYTES_PER_GB = 1024 * 1024 * 1024;

export function getDefaultDiscoveryCacheMaxGb(): number {
  const raw = Number.parseFloat(process.env.DISCOVERY_CACHE_MAX_GB?.trim() || "");
  if (Number.isFinite(raw) && raw >= 0.25 && raw <= 500) {
    return raw;
  }
  return DEFAULT_DISCOVERY_CACHE_MAX_GB;
}

export function gbToBytes(gb: number): number {
  const clamped = Math.max(0.25, Math.min(500, Number.isFinite(gb) ? gb : 10));
  return Math.round(clamped * BYTES_PER_GB);
}

/**
 * Returns true ONLY if `relativePath` is strictly confined inside `discovery-cache/`.
 * Permanent vault paths (`sha256/...`, `thumbs/...`) MUST always return false.
 */
export function isEphemeralDiscoveryThumbPath(
  relativePath: string | null | undefined
): boolean {
  if (!relativePath || typeof relativePath !== "string") return false;
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (normalized.includes("..")) return false;
  return (
    normalized.startsWith(`${DISCOVERY_CACHE_DIR_NAME}/`) &&
    normalized.length > `${DISCOVERY_CACHE_DIR_NAME}/`.length
  );
}

/**
 * Resolves a relative path strictly inside `<mediaRoot>/discovery-cache/`.
 * Throws immediately if the path attempts to escape or target permanent vault folders.
 */
export function resolveEphemeralCachePath(
  relativePath: string,
  mediaRoot = getMediaRoot()
): string {
  if (!isEphemeralDiscoveryThumbPath(relativePath)) {
    throw new Error(
      `Refusing non-ephemeral path "${relativePath}". Only ${DISCOVERY_CACHE_DIR_NAME}/ paths may be modified by discovery cache.`
    );
  }
  const cacheRoot = path.resolve(mediaRoot, DISCOVERY_CACHE_DIR_NAME);
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const resolved = path.resolve(mediaRoot, normalized);

  if (!resolved.startsWith(cacheRoot + path.sep)) {
    throw new Error("Resolved discovery cache path escapes discovery-cache root.");
  }
  return resolved;
}

async function writeAtomicFile(targetPath: string, data: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  await fs.writeFile(tmpPath, data);
  await fs.rename(tmpPath, targetPath);
}

function isGifHeader(buffer: Buffer): boolean {
  if (buffer.length < 6) return false;
  const sig = buffer.subarray(0, 6).toString("ascii");
  return sig === "GIF87a" || sig === "GIF89a";
}

/**
 * Converts a static image buffer into a bounded WebP thumbnail inside `<mediaRoot>/discovery-cache/`,
 * while preserving animated GIFs and animated WebPs verbatim so motion plays in Explore.
 */
export async function cacheDiscoveryThumbnailBuffer(
  buffer: Buffer,
  mediaRoot = getMediaRoot()
): Promise<{
  thumbPath: string;
  thumbBytes: number;
  blurDataUrl: string | null;
} | null> {
  if (!buffer || buffer.length === 0) return null;

  try {
    // Preserve sanitized SVGs directly without passing them through Sharp / librsvg,
    // which can hang or OOM on complex vector filters, large viewBoxes, or deep <use> graphs.
    if (
      looksLikeSvgBuffer(buffer) &&
      buffer.length <= MAX_DISCOVERY_THUMB_FETCH_BYTES
    ) {
      const sanitizedSvgBuf = Buffer.from(
        sanitizeSvg(buffer.toString("utf8")),
        "utf8"
      );
      const hash = createHash("sha256").update(sanitizedSvgBuf).digest("hex");
      const prefix = hash.slice(0, 2);
      const thumbPath = `${DISCOVERY_CACHE_DIR_NAME}/${prefix}/${hash}.svg`;
      const absPath = resolveEphemeralCachePath(thumbPath, mediaRoot);
      try {
        const stat = await fs.stat(absPath);
        return { thumbPath, thumbBytes: stat.size, blurDataUrl: null };
      } catch {
        await writeAtomicFile(absPath, sanitizedSvgBuf);
        return {
          thumbPath,
          thumbBytes: sanitizedSvgBuf.length,
          blurDataUrl: null,
        };
      }
    }

    // Preserve animated GIFs and animated WebPs directly without flattening frames,
    // while still generating a static frame-0 LQIP blurDataUrl for instant frosted load-in.
    if (isGifHeader(buffer) && buffer.length <= MAX_DISCOVERY_THUMB_FETCH_BYTES) {
      const hash = createHash("sha256").update(buffer).digest("hex");
      const prefix = hash.slice(0, 2);
      const thumbPath = `${DISCOVERY_CACHE_DIR_NAME}/${prefix}/${hash}.gif`;
      const absPath = resolveEphemeralCachePath(thumbPath, mediaRoot);
      const blurDataUrl = await generateBlurDataUrl(
        sharp(buffer, {
          animated: false,
          pages: 1,
          failOn: "none",
          limitInputPixels: 40_000_000,
        })
      );
      try {
        const stat = await fs.stat(absPath);
        return { thumbPath, thumbBytes: stat.size, blurDataUrl };
      } catch {
        await writeAtomicFile(absPath, buffer);
        return { thumbPath, thumbBytes: buffer.length, blurDataUrl };
      }
    }

    if (
      isAnimatedWebpBuffer(buffer) &&
      buffer.length <= MAX_DISCOVERY_THUMB_FETCH_BYTES
    ) {
      const hash = createHash("sha256").update(buffer).digest("hex");
      const prefix = hash.slice(0, 2);
      const thumbPath = `${DISCOVERY_CACHE_DIR_NAME}/${prefix}/${hash}.webp`;
      const absPath = resolveEphemeralCachePath(thumbPath, mediaRoot);
      const blurDataUrl = await generateBlurDataUrl(
        sharp(buffer, {
          animated: false,
          pages: 1,
          failOn: "none",
          limitInputPixels: 40_000_000,
        })
      );
      try {
        const stat = await fs.stat(absPath);
        return { thumbPath, thumbBytes: stat.size, blurDataUrl };
      } catch {
        await writeAtomicFile(absPath, buffer);
        return { thumbPath, thumbBytes: buffer.length, blurDataUrl };
      }
    }

    const baseSharp = sharp(buffer, {
      animated: false,
      failOn: "none",
      limitInputPixels: 40_000_000,
    });

    const [webpBuffer, blurDataUrl] = await Promise.all([
      baseSharp
        .clone()
        .rotate()
        .resize({
          width: DISCOVERY_THUMB_EDGE_PX,
          height: DISCOVERY_THUMB_EDGE_PX,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: 82 })
        .toBuffer(),
      generateBlurDataUrl(baseSharp),
    ]);

    const hash = createHash("sha256").update(webpBuffer).digest("hex");
    const prefix = hash.slice(0, 2);
    const thumbPath = `${DISCOVERY_CACHE_DIR_NAME}/${prefix}/${hash}.webp`;
    const absPath = resolveEphemeralCachePath(thumbPath, mediaRoot);

    try {
      const stat = await fs.stat(absPath);
      return { thumbPath, thumbBytes: stat.size, blurDataUrl };
    } catch {
      await writeAtomicFile(absPath, webpBuffer);
      return { thumbPath, thumbBytes: webpBuffer.length, blurDataUrl };
    }
  } catch {
    return null;
  }
}

/**
 * Downloads a remote thumbnail through the SSRF-safe fetcher and stores a compressed
 * ephemeral WebP (or lossless animated GIF/WebP) inside `<MEDIA_ROOT>/discovery-cache/`.
 */
export async function mirrorDiscoveryThumbnailFromUrl(
  remoteUrl: string | null | undefined,
  mediaRoot = getMediaRoot()
): Promise<{
  thumbPath: string;
  thumbBytes: number;
  blurDataUrl: string | null;
} | null> {
  if (!remoteUrl || !/^https?:\/\//i.test(remoteUrl.trim())) {
    return null;
  }
  try {
    const res = await ssrfSafeFetch(remoteUrl.trim(), {
      accept: "image/*,*/*;q=0.8",
      maxBytes: MAX_DISCOVERY_THUMB_FETCH_BYTES,
      timeoutMs: 10_000,
    });
    if (res.status < 200 || res.status >= 300 || res.body.length === 0) {
      return null;
    }
    return await cacheDiscoveryThumbnailBuffer(res.body, mediaRoot);
  } catch {
    return null;
  }
}

/**
 * Downloads a remote Explore attachment or full-res asset (PDF, EPUB, GIF, image, etc.)
 * through the SSRF-safe fetcher, validates it via `detectAllowedFileType` (blocking
 * executables/scripts/HTML), and caches it inside `<MEDIA_ROOT>/discovery-cache/`.
 */
export async function cacheDiscoveryAssetFromUrl(
  remoteUrl: string | null | undefined,
  options?: { originalFilename?: string; mediaRoot?: string }
): Promise<{
  assetPath: string;
  assetBytes: number;
  mimeType: string;
  extension: string;
} | null> {
  if (!remoteUrl || !/^https?:\/\//i.test(remoteUrl.trim())) {
    return null;
  }
  const mediaRoot = options?.mediaRoot ?? getMediaRoot();
  try {
    const res = await ssrfSafeFetch(remoteUrl.trim(), {
      accept: "*/*",
      maxBytes: MAX_DISCOVERY_ASSET_FETCH_BYTES,
      timeoutMs: 20_000,
    });
    if (res.status < 200 || res.status >= 300 || res.body.length === 0) {
      return null;
    }

    let urlFilename = options?.originalFilename;
    if (!urlFilename) {
      try {
        const parsed = new URL(res.finalUrl || remoteUrl.trim());
        urlFilename = decodeURIComponent(path.posix.basename(parsed.pathname));
      } catch {
        urlFilename = undefined;
      }
    }

    const detected = detectAllowedFileType(res.body, urlFilename);
    const finalBody =
      detected.mimeType === "image/svg+xml"
        ? Buffer.from(sanitizeSvg(res.body.toString("utf8")), "utf8")
        : res.body;
    const hash = createHash("sha256").update(finalBody).digest("hex");
    const prefix = hash.slice(0, 2);
    const assetPath = `${DISCOVERY_CACHE_DIR_NAME}/${prefix}/${hash}.${detected.extension}`;
    const absPath = resolveEphemeralCachePath(assetPath, mediaRoot);

    try {
      const stat = await fs.stat(absPath);
      return {
        assetPath,
        assetBytes: stat.size,
        mimeType: detected.mimeType,
        extension: detected.extension,
      };
    } catch {
      await writeAtomicFile(absPath, finalBody);
      return {
        assetPath,
        assetBytes: finalBody.length,
        mimeType: detected.mimeType,
        extension: detected.extension,
      };
    }
  } catch {
    return null;
  }
}

export interface UpsertDiscoveryItemInput {
  source: EphemeralDiscoverySource;
  externalId: string;
  type: BlockType;
  title?: string | null;
  descriptionMd?: string | null;
  contentMd?: string | null;
  sourceUrl?: string | null;
  authorName?: string | null;
  authorSlug?: string | null;
  arenaBlockId?: number | null;
  remoteThumbUrl?: string | null;
  thumbPath?: string | null;
  blurDataUrl?: string | null;
  thumbBytes?: number;
  connectionsCount?: number;
  publishedAt?: Date;
  metadataJson?: Record<string, unknown> | null;
}

export async function upsertDiscoveryItem(
  input: UpsertDiscoveryItemInput
): Promise<DiscoveryItem> {
  const now = new Date();
  const safeThumbPath = isEphemeralDiscoveryThumbPath(input.thumbPath)
    ? input.thumbPath!
    : null;
  const safeThumbBytes = safeThumbPath ? Math.max(0, Math.floor(input.thumbBytes ?? 0)) : 0;

  const [row] = await db
    .insert(discoveryItems)
    .values({
      source: input.source,
      externalId: input.externalId,
      type: input.type,
      title: input.title ?? null,
      descriptionMd: input.descriptionMd ?? null,
      contentMd: input.contentMd ?? null,
      sourceUrl: input.sourceUrl ?? null,
      authorName: input.authorName ?? null,
      authorSlug: input.authorSlug ?? null,
      arenaBlockId: input.arenaBlockId ?? null,
      remoteThumbUrl: input.remoteThumbUrl ?? null,
      thumbPath: safeThumbPath,
      blurDataUrl: input.blurDataUrl ?? null,
      thumbBytes: safeThumbBytes,
      connectionsCount: Math.max(0, Math.floor(input.connectionsCount ?? 0)),
      publishedAt: input.publishedAt ?? now,
      fetchedAt: now,
      metadataJson: input.metadataJson ?? null,
    })
    .onConflictDoUpdate({
      target: [discoveryItems.source, discoveryItems.externalId],
      set: {
        type: input.type,
        title: input.title ?? null,
        descriptionMd: input.descriptionMd ?? null,
        contentMd: input.contentMd ?? null,
        sourceUrl: input.sourceUrl ?? null,
        authorName: input.authorName ?? null,
        authorSlug: input.authorSlug ?? null,
        arenaBlockId: input.arenaBlockId ?? null,
        remoteThumbUrl: input.remoteThumbUrl ?? null,
        ...(safeThumbPath
          ? { thumbPath: safeThumbPath, thumbBytes: safeThumbBytes }
          : {}),
        ...(input.blurDataUrl ? { blurDataUrl: input.blurDataUrl } : {}),
        connectionsCount: Math.max(0, Math.floor(input.connectionsCount ?? 0)),
        publishedAt: input.publishedAt ?? now,
        fetchedAt: now,
        metadataJson: input.metadataJson ?? null,
      },
    })
    .returning();

  return row;
}

export interface DiscoveryCacheGcCandidate {
  id: string;
  thumbPath: string | null;
  thumbBytes: number;
  lastShownAt: Date | null;
  fetchedAt: Date;
}

export interface DiscoveryCacheGcPlan {
  triggered: boolean;
  totalBytesBefore: number;
  triggerThresholdBytes: number;
  targetBytes: number;
  projectedBytesAfter: number;
  reclaimedBytes: number;
  evictIds: string[];
  evictPaths: string[];
}

/**
 * Pure LRU eviction planner with hysteresis:
 * - Triggers ONLY when `totalBytesBefore > maxBytes * triggerRatio` (default 95%).
 * - Evicts oldest least-recently-shown items (`lastShownAt ASC NULLS FIRST, fetchedAt ASC`)
 *   down to `maxBytes * targetRatio` (default 85%).
 * - Strictly ignores any path that is not inside `discovery-cache/`.
 */
export function computeDiscoveryCacheGcPlan(
  candidates: readonly DiscoveryCacheGcCandidate[],
  maxBytes: number,
  options?: { triggerRatio?: number; targetRatio?: number }
): DiscoveryCacheGcPlan {
  const safeMax = Math.max(1, Math.floor(maxBytes));
  const triggerRatio = options?.triggerRatio ?? DISCOVERY_GC_TRIGGER_RATIO;
  const targetRatio = options?.targetRatio ?? DISCOVERY_GC_TARGET_RATIO;
  const triggerThresholdBytes = Math.floor(safeMax * triggerRatio);
  const targetBytes = Math.floor(safeMax * targetRatio);

  const totalBytesBefore = candidates.reduce(
    (sum, item) => sum + Math.max(0, item.thumbBytes || 0),
    0
  );

  if (totalBytesBefore <= triggerThresholdBytes) {
    return {
      triggered: false,
      totalBytesBefore,
      triggerThresholdBytes,
      targetBytes,
      projectedBytesAfter: totalBytesBefore,
      reclaimedBytes: 0,
      evictIds: [],
      evictPaths: [],
    };
  }

  // Sort oldest least-recently-shown first (null lastShownAt first, then oldest timestamp, then oldest fetchedAt)
  const ordered = [...candidates].sort((a, b) => {
    const aShown = a.lastShownAt ? a.lastShownAt.getTime() : -1;
    const bShown = b.lastShownAt ? b.lastShownAt.getTime() : -1;
    if (aShown !== bShown) return aShown - bShown;
    const aFetched = a.fetchedAt.getTime();
    const bFetched = b.fetchedAt.getTime();
    if (aFetched !== bFetched) return aFetched - bFetched;
    return a.id.localeCompare(b.id);
  });

  const evictIds: string[] = [];
  const evictPaths: string[] = [];
  let runningBytes = totalBytesBefore;

  for (const item of ordered) {
    if (runningBytes <= targetBytes) break;
    evictIds.push(item.id);
    if (isEphemeralDiscoveryThumbPath(item.thumbPath)) {
      evictPaths.push(item.thumbPath!);
    }
    runningBytes = Math.max(0, runningBytes - Math.max(0, item.thumbBytes || 0));
  }

  return {
    triggered: true,
    totalBytesBefore,
    triggerThresholdBytes,
    targetBytes,
    projectedBytesAfter: runningBytes,
    reclaimedBytes: Math.max(0, totalBytesBefore - runningBytes),
    evictIds,
    evictPaths,
  };
}

/**
 * Unlinks ONLY ephemeral thumbnail files strictly inside `<mediaRoot>/discovery-cache/`.
 * Never touches `<mediaRoot>/sha256/` or `<mediaRoot>/thumbs/`.
 */
export async function executeEphemeralFileEviction(
  relativePaths: readonly string[],
  mediaRoot = getMediaRoot()
): Promise<{ deletedFiles: number; skippedPaths: string[] }> {
  let deletedFiles = 0;
  const skippedPaths: string[] = [];

  for (const relPath of relativePaths) {
    if (!isEphemeralDiscoveryThumbPath(relPath)) {
      skippedPaths.push(relPath);
      continue;
    }
    try {
      const absPath = resolveEphemeralCachePath(relPath, mediaRoot);
      await fs.unlink(absPath);
      deletedFiles += 1;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== "ENOENT") {
        skippedPaths.push(relPath);
      }
    }
  }

  return { deletedFiles, skippedPaths };
}

export async function runDiscoveryCacheGc(options?: {
  maxGb?: number;
  mediaRoot?: string;
}): Promise<{
  triggered: boolean;
  evictedItems: number;
  deletedFiles: number;
  reclaimedBytes: number;
  usedBytesBefore: number;
  usedBytesAfter: number;
}> {
  const maxGb = options?.maxGb ?? getDefaultDiscoveryCacheMaxGb();
  const maxBytes = gbToBytes(maxGb);
  const mediaRoot = options?.mediaRoot ?? getMediaRoot();

  const rows = await db
    .select({
      id: discoveryItems.id,
      thumbPath: discoveryItems.thumbPath,
      thumbBytes: discoveryItems.thumbBytes,
      lastShownAt: discoveryItems.lastShownAt,
      fetchedAt: discoveryItems.fetchedAt,
    })
    .from(discoveryItems)
    .orderBy(asc(discoveryItems.lastShownAt), asc(discoveryItems.fetchedAt));

  const plan = computeDiscoveryCacheGcPlan(rows, maxBytes);
  if (!plan.triggered || plan.evictIds.length === 0) {
    return {
      triggered: false,
      evictedItems: 0,
      deletedFiles: 0,
      reclaimedBytes: 0,
      usedBytesBefore: plan.totalBytesBefore,
      usedBytesAfter: plan.totalBytesBefore,
    };
  }

  // Delete ephemeral DB rows first, then unlink files not still referenced by remaining items
  await db
    .delete(discoveryItems)
    .where(inArray(discoveryItems.id, plan.evictIds));

  const remainingRefSet = new Set(
    rows
      .filter((r) => !plan.evictIds.includes(r.id) && r.thumbPath)
      .map((r) => r.thumbPath!)
  );
  const unreferencedPaths = Array.from(
    new Set(plan.evictPaths.filter((p) => !remainingRefSet.has(p)))
  );

  const { deletedFiles } = await executeEphemeralFileEviction(
    unreferencedPaths,
    mediaRoot
  );
  for (const p of unreferencedPaths) {
    invalidateMediaAuthCache(p);
  }

  return {
    triggered: true,
    evictedItems: plan.evictIds.length,
    deletedFiles,
    reclaimedBytes: plan.reclaimedBytes,
    usedBytesBefore: plan.totalBytesBefore,
    usedBytesAfter: plan.projectedBytesAfter,
  };
}

/**
 * Purges ALL rows in `discovery_items` and wipes ONLY `<mediaRoot>/discovery-cache/`.
 * Permanent vault `blocks` rows and `<mediaRoot>/sha256` / `/thumbs` are strictly untouched.
 */
export async function clearEphemeralDiscoveryCache(
  mediaRoot = getMediaRoot()
): Promise<{ clearedRows: number; clearedBytes: number }> {
  const [summary] = await db
    .select({
      count: sql<number>`count(*)::int`,
      bytes: sql<number>`coalesce(sum(${discoveryItems.thumbBytes}), 0)::bigint`,
    })
    .from(discoveryItems);

  const clearedRows = Number(summary?.count ?? 0);
  const clearedBytes = Number(summary?.bytes ?? 0);

  await db.delete(discoveryItems);
  invalidateMediaAuthCache();

  const cacheDir = path.resolve(mediaRoot, DISCOVERY_CACHE_DIR_NAME);
  if (cacheDir.startsWith(path.resolve(mediaRoot) + path.sep)) {
    await fs.rm(cacheDir, { recursive: true, force: true }).catch(() => {});
  }

  return { clearedRows, clearedBytes };
}

export async function getDiscoveryCacheUsageSummary(maxGb?: number): Promise<{
  usedBytes: number;
  maxBytes: number;
  maxGb: number;
  percentUsed: number;
  itemCount: number;
  countsBySource: {
    arena_view_cache: number;
    miniflux_rss: number;
    local_folder: number;
  };
}> {
  const effectiveMaxGb = maxGb ?? getDefaultDiscoveryCacheMaxGb();
  const maxBytes = gbToBytes(effectiveMaxGb);

  const rows = await db
    .select({
      source: discoveryItems.source,
      count: sql<number>`count(*)::int`,
      bytes: sql<number>`coalesce(sum(${discoveryItems.thumbBytes}), 0)::bigint`,
    })
    .from(discoveryItems)
    .groupBy(discoveryItems.source);

  const countsBySource = {
    arena_view_cache: 0,
    miniflux_rss: 0,
    local_folder: 0,
  };
  let usedBytes = 0;
  let itemCount = 0;

  for (const row of rows) {
    const count = Number(row.count ?? 0);
    const bytes = Number(row.bytes ?? 0);
    usedBytes += bytes;
    itemCount += count;
    if (row.source in countsBySource) {
      countsBySource[row.source] = count;
    }
  }

  const percentUsed =
    maxBytes > 0 ? Math.min(100, Math.round((usedBytes / maxBytes) * 1000) / 10) : 0;

  return {
    usedBytes,
    maxBytes,
    maxGb: effectiveMaxGb,
    percentUsed,
    itemCount,
    countsBySource,
  };
}

export async function markDiscoveryItemsShown(
  ids: readonly string[]
): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(discoveryItems)
    .set({
      lastShownAt: new Date(),
      seenCount: sql`${discoveryItems.seenCount} + 1`,
    })
    .where(inArray(discoveryItems.id, [...ids]));
}

export async function getDiscoveryItemById(
  id: string
): Promise<DiscoveryItem | null> {
  const [row] = await db
    .select()
    .from(discoveryItems)
    .where(eq(discoveryItems.id, id))
    .limit(1);
  return row ?? null;
}
