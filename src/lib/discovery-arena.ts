import {
  mirrorDiscoveryThumbnailFromUrl,
  upsertDiscoveryItem,
} from "@/lib/cache-budget";
import type { BridgeRemoteBlockPreview } from "@/lib/types";

if (typeof window !== "undefined") {
  throw new Error("discovery-arena.ts must never be imported in client code.");
}

/**
 * Organically caches Are.na blocks that the user explicitly viewed (via live Feed
 * or on-demand "Load More" pagination) into the ephemeral `discovery_items` table
 * and `<MEDIA_ROOT>/discovery-cache/`.
 *
 * STRICT AUP COMPLIANCE:
 * This helper is ONLY invoked in direct response to interactive user requests.
 * It must NEVER be scheduled or called from background cron/worker sweeps.
 */
export async function cacheViewedArenaBlocks(
  blocks: readonly BridgeRemoteBlockPreview[],
  options?: { maxItems?: number }
): Promise<{ cachedCount: number }> {
  const maxItems = Math.max(1, Math.min(30, options?.maxItems ?? 16));
  const unique = new Map<number, BridgeRemoteBlockPreview>();

  for (const block of blocks) {
    if (!block || typeof block.arenaBlockId !== "number") continue;
    if (!unique.has(block.arenaBlockId)) {
      unique.set(block.arenaBlockId, block);
    }
    if (unique.size >= maxItems) break;
  }

  let cachedCount = 0;

  for (const block of unique.values()) {
    const isGif = Boolean(
      block.imageContentType?.toLowerCase() === "image/gif" ||
        /\.gif(?:\?|$|#)/i.test(block.previewImageUrl || "") ||
        /\.gif(?:\?|$|#)/i.test(block.thumbnailUrl || "")
    );
    const remoteThumbUrl = isGif
      ? block.previewImageUrl || block.thumbnailUrl || null
      : block.thumbnailUrl || block.previewImageUrl || null;
    const thumb = remoteThumbUrl
      ? await mirrorDiscoveryThumbnailFromUrl(remoteThumbUrl)
      : null;

    const fallbackMediaUrls = Array.from(
      new Set(
        [block.previewImageUrl, block.thumbnailUrl].filter(
          (u): u is string => typeof u === "string" && /^https?:\/\//i.test(u.trim())
        )
      )
    );

    const published = block.updatedAt ? new Date(block.updatedAt) : new Date();
    const validPublished = Number.isNaN(published.getTime())
      ? new Date()
      : published;

    try {
      await upsertDiscoveryItem({
        source: "arena_view_cache",
        externalId: `arena_block:${block.arenaBlockId}`,
        type: block.type,
        title: block.title,
        descriptionMd: block.descriptionMd,
        contentMd: block.contentMd,
        sourceUrl: block.sourceUrl || block.arenaUrl,
        authorName: block.authorName || null,
        authorSlug: block.authorSlug || null,
        arenaBlockId: block.arenaBlockId,
        remoteThumbUrl,
        thumbPath: thumb?.thumbPath ?? null,
        blurDataUrl: thumb?.blurDataUrl ?? null,
        thumbBytes: thumb?.thumbBytes ?? 0,
        connectionsCount: 0,
        publishedAt: validPublished,
        metadataJson: {
          arenaUrl: block.arenaUrl,
          rawArenaType: block.rawArenaType,
          originalImageUrl: block.previewImageUrl || null,
          thumbnailUrl: block.thumbnailUrl || null,
          imageContentType: block.imageContentType ?? null,
          attachmentUrl: block.attachmentUrl ?? null,
          attachmentFilename: block.attachmentFilename ?? null,
          attachmentContentType: block.attachmentContentType ?? null,
          attachmentFileSize: block.attachmentFileSize ?? null,
          embedHtml: block.embedHtml ?? null,
          fallbackMediaUrls,
        },
      });
      cachedCount += 1;
    } catch {
      // Organic caching is best-effort and must never fail user-facing feed responses.
    }
  }

  return { cachedCount };
}
