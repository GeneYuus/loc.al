import path from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { blocks, discoveryItems } from "@/db/schema";
import { inspectArenaTarget } from "@/lib/arena-bridge";
import {
  extractAttachmentUrlFromSnapshot,
  extractFallbackMediaUrlsFromSnapshot,
} from "@/lib/arena-bridge-parser";
import { visibleBlockSql } from "@/lib/auth";
import {
  cacheDiscoveryAssetFromUrl,
  isEphemeralDiscoveryThumbPath,
  mirrorDiscoveryThumbnailFromUrl,
  upsertDiscoveryItem,
} from "@/lib/cache-budget";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import { isSafeHttpUrl, toMediaUrl } from "@/lib/media-url";
import { ssrfSafeFetch } from "@/lib/scraper";
import {
  generateBlurDataUrlFromMediaPath,
  mediaFileExistsAndNonEmpty,
  storeMediaBuffer,
} from "@/lib/storage";

if (typeof window !== "undefined") {
  throw new Error("media-heal.ts must never be imported in client code.");
}

const MAX_VAULT_HEAL_BYTES = 50 * 1024 * 1024;

export interface MediaHealResult {
  healed: boolean;
  alreadyHealthy?: boolean;
  localFilePath: string | null;
  thumbFilePath: string | null;
  localMediaUrl: string | null;
  thumbMediaUrl: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  fallbackMediaUrls: string[];
}

function dedupeHttpUrls(candidates: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    if (!raw || typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!isSafeHttpUrl(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function extractFilenameFromUrl(url: string, fallbackTitle?: string | null): string | undefined {
  try {
    const parsed = new URL(url);
    const base = decodeURIComponent(path.posix.basename(parsed.pathname));
    if (base && base !== "/" && base.includes(".")) {
      return base;
    }
  } catch {
    // ignore URL parsing error
  }
  if (fallbackTitle && /\.[a-z0-9]{1,8}$/i.test(fallbackTitle.trim())) {
    return fallbackTitle.trim();
  }
  return undefined;
}

/**
 * On-demand self-healer for a saved vault block whose local file or preview is
 * missing, unmirrored (still an external https URL), or unreadable on disk.
 * Strictly enforces `visibleBlockSql(viewerId)` and only downloads from stored
 * Are.na snapshot URLs or live Are.na v3 block metadata via `ssrfSafeFetch`.
 */
export async function healVaultBlockMedia(params: {
  blockId: string;
  viewerId: string | null;
  mode?: "image" | "asset";
}): Promise<MediaHealResult | null> {
  const mode = params.mode ?? "image";

  const [row] = await db
    .select({
      id: blocks.id,
      type: blocks.type,
      title: blocks.title,
      localFilePath: blocks.localFilePath,
      thumbFilePath: blocks.thumbFilePath,
      blurDataUrl: blocks.blurDataUrl,
      mimeType: blocks.mimeType,
      fileSizeBytes: blocks.fileSizeBytes,
      arenaBlockId: blocks.arenaBlockId,
      arenaSnapshotJson: blocks.arenaSnapshotJson,
    })
    .from(blocks)
    .where(and(eq(blocks.id, params.blockId), visibleBlockSql(params.viewerId)))
    .limit(1);

  if (!row) return null;

  const snapshot =
    row.arenaSnapshotJson && typeof row.arenaSnapshotJson === "object"
      ? (row.arenaSnapshotJson as Record<string, unknown>)
      : null;
  let fallbackMediaUrls = extractFallbackMediaUrlsFromSnapshot(snapshot);
  let attachmentUrl = extractAttachmentUrlFromSnapshot(snapshot);

  const localIsRelative = Boolean(
    row.localFilePath && !/^https?:\/\//i.test(row.localFilePath)
  );
  const thumbIsRelative = Boolean(
    row.thumbFilePath && !/^https?:\/\//i.test(row.thumbFilePath)
  );

  const [localExists, thumbExists] = await Promise.all([
    localIsRelative ? mediaFileExistsAndNonEmpty(row.localFilePath) : Promise.resolve(false),
    thumbIsRelative ? mediaFileExistsAndNonEmpty(row.thumbFilePath) : Promise.resolve(false),
  ]);

  if (mode === "asset" && localExists) {
    return {
      healed: false,
      alreadyHealthy: true,
      localFilePath: row.localFilePath,
      thumbFilePath: thumbExists ? row.thumbFilePath : null,
      localMediaUrl: toMediaUrl(row.localFilePath),
      thumbMediaUrl: thumbExists ? toMediaUrl(row.thumbFilePath) : null,
      mimeType: row.mimeType,
      fileSizeBytes: row.fileSizeBytes,
      fallbackMediaUrls,
    };
  }

  if (mode === "image" && (thumbExists || localExists)) {
    if (!row.blurDataUrl) {
      const lqipSource = thumbExists ? row.thumbFilePath : row.localFilePath;
      const generatedLqip = await generateBlurDataUrlFromMediaPath(lqipSource);
      if (generatedLqip) {
        await db
          .update(blocks)
          .set({ blurDataUrl: generatedLqip })
          .where(eq(blocks.id, row.id))
          .catch(() => {});
      }
    }
    return {
      healed: false,
      alreadyHealthy: true,
      localFilePath: localExists ? row.localFilePath : null,
      thumbFilePath: thumbExists ? row.thumbFilePath : null,
      localMediaUrl: localExists ? toMediaUrl(row.localFilePath) : null,
      thumbMediaUrl: thumbExists ? toMediaUrl(row.thumbFilePath) : null,
      mimeType: row.mimeType,
      fileSizeBytes: row.fileSizeBytes,
      fallbackMediaUrls,
    };
  }

  // Build ordered candidate URLs from stored snapshot / remote paths
  const candidateUrls = dedupeHttpUrls(
    row.type === "Attachment" && mode === "asset"
      ? [
          attachmentUrl,
          row.localFilePath,
          ...fallbackMediaUrls,
          row.thumbFilePath,
        ]
      : [
          ...fallbackMediaUrls,
          row.localFilePath,
          row.thumbFilePath,
          attachmentUrl,
        ]
  );

  const tryDownloadAndStore = async (urls: string[]) => {
    for (const url of urls) {
      try {
        const res = await ssrfSafeFetch(url, {
          accept: mode === "asset" ? "*/*" : "image/*,*/*;q=0.8",
          maxBytes: MAX_VAULT_HEAL_BYTES,
          timeoutMs: 20_000,
        });
        if (res.status < 200 || res.status >= 300 || res.body.length === 0) {
          continue;
        }
        const filename = extractFilenameFromUrl(
          res.finalUrl || url,
          row.title
        );
        const stored = await storeMediaBuffer(res.body, {
          originalFilename: filename,
        });
        return stored;
      } catch {
        // Try next candidate URL
      }
    }
    return null;
  };

  let stored = await tryDownloadAndStore(candidateUrls);

  // If stored URLs failed or were missing, refresh live CDN URLs from Are.na v3
  if (!stored && typeof row.arenaBlockId === "number") {
    try {
      const inspected = await inspectArenaTarget(String(row.arenaBlockId), {
        page: 1,
        per: 1,
        actorUserId: params.viewerId,
      });
      const remote =
        inspected.blocks.find((b) => b.arenaBlockId === row.arenaBlockId) ??
        inspected.blocks[0];
      if (remote) {
        fallbackMediaUrls = dedupeHttpUrls([
          remote.previewImageUrl,
          remote.thumbnailUrl,
          ...fallbackMediaUrls,
        ]);
        attachmentUrl = remote.attachmentUrl || attachmentUrl;
        const freshUrls = dedupeHttpUrls(
          row.type === "Attachment" && mode === "asset"
            ? [
                remote.attachmentUrl,
                remote.previewImageUrl,
                remote.thumbnailUrl,
              ]
            : [
                remote.previewImageUrl,
                remote.thumbnailUrl,
                remote.attachmentUrl,
              ]
        ).filter((u) => !candidateUrls.includes(u));
        if (freshUrls.length > 0) {
          stored = await tryDownloadAndStore(freshUrls);
        }
      }
    } catch {
      // Live Are.na refresh is best-effort
    }
  }

  if (!stored) {
    return {
      healed: false,
      localFilePath: row.localFilePath,
      thumbFilePath: row.thumbFilePath,
      localMediaUrl: toMediaUrl(row.localFilePath),
      thumbMediaUrl: toMediaUrl(row.thumbFilePath),
      mimeType: row.mimeType,
      fileSizeBytes: row.fileSizeBytes,
      fallbackMediaUrls,
    };
  }

  const mergedSnapshot: Record<string, unknown> = {
    ...(snapshot ?? {}),
    ...(fallbackMediaUrls[0] ? { originalImageUrl: fallbackMediaUrls[0] } : {}),
    ...(attachmentUrl ? { attachmentUrl } : {}),
    ...(fallbackMediaUrls.length > 0 ? { fallbackMediaUrls } : {}),
  };

  await db
    .update(blocks)
    .set({
      localFilePath: stored.localFilePath,
      thumbFilePath: stored.thumbFilePath ?? (thumbExists ? row.thumbFilePath : null),
      blurDataUrl: stored.blurDataUrl ?? undefined,
      mimeType: stored.mimeType,
      fileSizeBytes: stored.fileSizeBytes,
      width: stored.width ?? undefined,
      height: stored.height ?? undefined,
      localVerifiedSha256: stored.sha256,
      arenaSnapshotJson: mergedSnapshot,
      updatedAt: new Date(),
    })
    .where(eq(blocks.id, row.id));

  for (const key of [
    row.localFilePath,
    row.thumbFilePath,
    stored.localFilePath,
    stored.thumbFilePath,
  ]) {
    if (key) invalidateMediaAuthCache(key);
  }

  const effectiveThumb = stored.thumbFilePath ?? (thumbExists ? row.thumbFilePath : null);
  return {
    healed: true,
    localFilePath: stored.localFilePath,
    thumbFilePath: effectiveThumb,
    localMediaUrl: toMediaUrl(stored.localFilePath),
    thumbMediaUrl: toMediaUrl(effectiveThumb),
    mimeType: stored.mimeType,
    fileSizeBytes: stored.fileSizeBytes,
    fallbackMediaUrls,
  };
}

/**
 * On-demand self-healer for ephemeral Explore / discovery items and live Are.na blocks.
 * Caches thumbnails (preserving animated GIFs/WebPs) or full assets (PDFs, EPUBs, full-res images)
 * strictly inside `<MEDIA_ROOT>/discovery-cache/` and persists references on `discovery_items`
 * so `/api/media/discovery-cache/...` serves them authoritatively from same origin.
 */
export async function healDiscoveryItemMedia(params: {
  discoveryItemId?: string | null;
  arenaBlockId?: number | null;
  viewerId: string | null;
  mode?: "image" | "asset";
}): Promise<MediaHealResult | null> {
  const mode = params.mode ?? "image";

  let row = params.discoveryItemId
    ? (
        await db
          .select()
          .from(discoveryItems)
          .where(eq(discoveryItems.id, params.discoveryItemId))
          .limit(1)
      )[0] ?? null
    : null;

  if (!row && typeof params.arenaBlockId === "number") {
    row =
      (
        await db
          .select()
          .from(discoveryItems)
          .where(eq(discoveryItems.arenaBlockId, params.arenaBlockId))
          .limit(1)
      )[0] ?? null;
  }

  // If this is a live Are.na block not yet in discovery_items, fetch metadata and create an entry
  if (!row && typeof params.arenaBlockId === "number") {
    try {
      const inspected = await inspectArenaTarget(String(params.arenaBlockId), {
        page: 1,
        per: 1,
        actorUserId: params.viewerId,
      });
      const remote =
        inspected.blocks.find((b) => b.arenaBlockId === params.arenaBlockId) ??
        inspected.blocks[0];
      if (!remote) return null;

      const isGif = Boolean(
        remote.imageContentType?.toLowerCase() === "image/gif" ||
          /\.gif(?:\?|$|#)/i.test(remote.previewImageUrl || "") ||
          /\.gif(?:\?|$|#)/i.test(remote.thumbnailUrl || "")
      );
      const remoteThumbUrl = isGif
        ? remote.previewImageUrl || remote.thumbnailUrl || null
        : remote.thumbnailUrl || remote.previewImageUrl || null;
      const thumb = remoteThumbUrl
        ? await mirrorDiscoveryThumbnailFromUrl(remoteThumbUrl)
        : null;
      const fallbackMediaUrls = dedupeHttpUrls([
        remote.previewImageUrl,
        remote.thumbnailUrl,
      ]);

      row = await upsertDiscoveryItem({
        source: "arena_view_cache",
        externalId: `arena_block:${remote.arenaBlockId}`,
        type: remote.type,
        title: remote.title,
        descriptionMd: remote.descriptionMd,
        contentMd: remote.contentMd,
        sourceUrl: remote.sourceUrl || remote.arenaUrl,
        authorName: remote.authorName || null,
        authorSlug: remote.authorSlug || null,
        arenaBlockId: remote.arenaBlockId,
        remoteThumbUrl,
        thumbPath: thumb?.thumbPath ?? null,
        blurDataUrl: thumb?.blurDataUrl ?? null,
        thumbBytes: thumb?.thumbBytes ?? 0,
        connectionsCount: 0,
        publishedAt: remote.updatedAt ? new Date(remote.updatedAt) : new Date(),
        metadataJson: {
          arenaUrl: remote.arenaUrl,
          rawArenaType: remote.rawArenaType,
          originalImageUrl: remote.previewImageUrl || null,
          thumbnailUrl: remote.thumbnailUrl || null,
          imageContentType: remote.imageContentType ?? null,
          attachmentUrl: remote.attachmentUrl ?? null,
          attachmentFilename: remote.attachmentFilename ?? null,
          attachmentContentType: remote.attachmentContentType ?? null,
          attachmentFileSize: remote.attachmentFileSize ?? null,
          embedHtml: remote.embedHtml ?? null,
          fallbackMediaUrls,
        },
      });
      if (thumb?.thumbPath) {
        invalidateMediaAuthCache(thumb.thumbPath);
      }
    } catch {
      return null;
    }
  }

  if (!row) return null;

  const meta: Record<string, unknown> =
    row.metadataJson && typeof row.metadataJson === "object"
      ? { ...(row.metadataJson as Record<string, unknown>) }
      : {};

  let cachedAssetPath =
    typeof meta.cachedAssetPath === "string" &&
    isEphemeralDiscoveryThumbPath(meta.cachedAssetPath)
      ? meta.cachedAssetPath
      : null;
  let cachedAssetMimeType =
    typeof meta.cachedAssetMimeType === "string"
      ? meta.cachedAssetMimeType
      : null;
  let attachmentUrl =
    typeof meta.attachmentUrl === "string" ? meta.attachmentUrl : null;
  let originalImageUrl =
    typeof meta.originalImageUrl === "string"
      ? meta.originalImageUrl
      : row.remoteThumbUrl;
  const metaFallbacks = Array.isArray(meta.fallbackMediaUrls)
    ? meta.fallbackMediaUrls.filter((u): u is string => typeof u === "string")
    : [];
  let fallbackMediaUrls = dedupeHttpUrls([
    ...metaFallbacks,
    originalImageUrl,
    row.remoteThumbUrl,
  ]);

  const [thumbExists, assetExists] = await Promise.all([
    isEphemeralDiscoveryThumbPath(row.thumbPath)
      ? mediaFileExistsAndNonEmpty(row.thumbPath)
      : Promise.resolve(false),
    cachedAssetPath
      ? mediaFileExistsAndNonEmpty(cachedAssetPath)
      : Promise.resolve(false),
  ]);

  if (mode === "image" && thumbExists) {
    if (!row.blurDataUrl && row.thumbPath) {
      const generatedLqip = await generateBlurDataUrlFromMediaPath(row.thumbPath);
      if (generatedLqip) {
        await db
          .update(discoveryItems)
          .set({ blurDataUrl: generatedLqip })
          .where(eq(discoveryItems.id, row.id))
          .catch(() => {});
      }
    }
    return {
      healed: false,
      alreadyHealthy: true,
      localFilePath: assetExists ? cachedAssetPath : row.thumbPath,
      thumbFilePath: row.thumbPath,
      localMediaUrl: toMediaUrl(assetExists ? cachedAssetPath : row.thumbPath),
      thumbMediaUrl: toMediaUrl(row.thumbPath),
      mimeType:
        cachedAssetMimeType ||
        (typeof meta.attachmentContentType === "string"
          ? meta.attachmentContentType
          : null) ||
        (typeof meta.imageContentType === "string"
          ? meta.imageContentType
          : null),
      fileSizeBytes: row.thumbBytes || null,
      fallbackMediaUrls,
    };
  }

  if (mode === "asset" && assetExists) {
    return {
      healed: false,
      alreadyHealthy: true,
      localFilePath: cachedAssetPath,
      thumbFilePath: thumbExists ? row.thumbPath : null,
      localMediaUrl: toMediaUrl(cachedAssetPath),
      thumbMediaUrl: thumbExists ? toMediaUrl(row.thumbPath) : null,
      mimeType: cachedAssetMimeType,
      fileSizeBytes:
        typeof meta.cachedAssetBytes === "number"
          ? meta.cachedAssetBytes
          : row.thumbBytes || null,
      fallbackMediaUrls,
    };
  }

  const refreshFromArena = async () => {
    if (typeof row.arenaBlockId !== "number") return;
    try {
      const inspected = await inspectArenaTarget(String(row.arenaBlockId), {
        page: 1,
        per: 1,
        actorUserId: params.viewerId,
      });
      const remote =
        inspected.blocks.find((b) => b.arenaBlockId === row.arenaBlockId) ??
        inspected.blocks[0];
      if (!remote) return;
      originalImageUrl = remote.previewImageUrl || originalImageUrl;
      attachmentUrl = remote.attachmentUrl || attachmentUrl;
      fallbackMediaUrls = dedupeHttpUrls([
        remote.previewImageUrl,
        remote.thumbnailUrl,
        ...fallbackMediaUrls,
      ]);
      meta.originalImageUrl = originalImageUrl;
      meta.thumbnailUrl = remote.thumbnailUrl || meta.thumbnailUrl || null;
      meta.imageContentType =
        remote.imageContentType ?? meta.imageContentType ?? null;
      meta.attachmentUrl = attachmentUrl;
      meta.attachmentFilename =
        remote.attachmentFilename ?? meta.attachmentFilename ?? null;
      meta.attachmentContentType =
        remote.attachmentContentType ?? meta.attachmentContentType ?? null;
      meta.attachmentFileSize =
        remote.attachmentFileSize ?? meta.attachmentFileSize ?? null;
      meta.embedHtml = remote.embedHtml ?? meta.embedHtml ?? null;
      meta.fallbackMediaUrls = fallbackMediaUrls;
    } catch {
      // best-effort live refresh
    }
  };

  let newThumbPath = thumbExists ? row.thumbPath : null;
  let newThumbBytes = thumbExists ? row.thumbBytes : 0;
  let newBlurDataUrl = row.blurDataUrl ?? null;
  let healedAny = false;

  // For legacy discovery rows missing attachmentUrl / image metadata, refresh from Are.na first
  if (
    row.type === "Attachment" &&
    mode === "asset" &&
    !attachmentUrl &&
    typeof row.arenaBlockId === "number"
  ) {
    await refreshFromArena();
  }

  if (mode === "asset") {
    let assetCandidates = dedupeHttpUrls(
      row.type === "Attachment"
        ? [attachmentUrl, originalImageUrl, ...fallbackMediaUrls]
        : [originalImageUrl, ...fallbackMediaUrls, attachmentUrl]
    );
    let cachedAsset = null;
    for (const url of assetCandidates) {
      cachedAsset = await cacheDiscoveryAssetFromUrl(url, {
        originalFilename:
          (typeof meta.attachmentFilename === "string"
            ? meta.attachmentFilename
            : null) ||
          extractFilenameFromUrl(url, row.title),
      });
      if (cachedAsset) break;
    }

    if (!cachedAsset && typeof row.arenaBlockId === "number") {
      await refreshFromArena();
      assetCandidates = dedupeHttpUrls(
        row.type === "Attachment"
          ? [attachmentUrl, originalImageUrl, ...fallbackMediaUrls]
          : [originalImageUrl, ...fallbackMediaUrls, attachmentUrl]
      );
      for (const url of assetCandidates) {
        cachedAsset = await cacheDiscoveryAssetFromUrl(url, {
          originalFilename:
            (typeof meta.attachmentFilename === "string"
              ? meta.attachmentFilename
              : null) ||
            extractFilenameFromUrl(url, row.title),
        });
        if (cachedAsset) break;
      }
    }

    if (cachedAsset) {
      cachedAssetPath = cachedAsset.assetPath;
      cachedAssetMimeType = cachedAsset.mimeType;
      meta.cachedAssetPath = cachedAsset.assetPath;
      meta.cachedAssetMimeType = cachedAsset.mimeType;
      meta.cachedAssetBytes = cachedAsset.assetBytes;
      healedAny = true;
    }
  }

  if (!newThumbPath) {
    let thumbCandidates = dedupeHttpUrls([
      row.remoteThumbUrl,
      originalImageUrl,
      ...fallbackMediaUrls,
    ]);
    let mirroredThumb = null;
    for (const url of thumbCandidates) {
      mirroredThumb = await mirrorDiscoveryThumbnailFromUrl(url);
      if (mirroredThumb) break;
    }
    if (!mirroredThumb && typeof row.arenaBlockId === "number") {
      await refreshFromArena();
      thumbCandidates = dedupeHttpUrls([
        originalImageUrl,
        row.remoteThumbUrl,
        ...fallbackMediaUrls,
      ]);
      for (const url of thumbCandidates) {
        mirroredThumb = await mirrorDiscoveryThumbnailFromUrl(url);
        if (mirroredThumb) break;
      }
    }
    if (mirroredThumb) {
      newThumbPath = mirroredThumb.thumbPath;
      newThumbBytes = mirroredThumb.thumbBytes;
      if (mirroredThumb.blurDataUrl) {
        newBlurDataUrl = mirroredThumb.blurDataUrl;
      }
      healedAny = true;
    }
  }

  if (healedAny || Object.keys(meta).length > 0) {
    await db
      .update(discoveryItems)
      .set({
        thumbPath: newThumbPath,
        blurDataUrl: newBlurDataUrl,
        thumbBytes:
          newThumbBytes +
          (typeof meta.cachedAssetBytes === "number" ? meta.cachedAssetBytes : 0),
        remoteThumbUrl: fallbackMediaUrls[0] ?? row.remoteThumbUrl,
        metadataJson: meta,
      })
      .where(eq(discoveryItems.id, row.id));

    for (const key of [row.thumbPath, newThumbPath, cachedAssetPath]) {
      if (key) invalidateMediaAuthCache(key);
    }
  }

  const preferredLocal = cachedAssetPath || newThumbPath;
  return {
    healed: healedAny,
    localFilePath: preferredLocal,
    thumbFilePath: newThumbPath,
    localMediaUrl: toMediaUrl(preferredLocal),
    thumbMediaUrl: toMediaUrl(newThumbPath),
    mimeType:
      cachedAssetMimeType ||
      (typeof meta.attachmentContentType === "string"
        ? meta.attachmentContentType
        : null) ||
      (typeof meta.imageContentType === "string"
        ? meta.imageContentType
        : null),
    fileSizeBytes:
      typeof meta.cachedAssetBytes === "number"
        ? meta.cachedAssetBytes
        : newThumbBytes || null,
    fallbackMediaUrls,
  };
}
