import type { BlockDetail, BlockSummary } from "@/lib/types";

const MAX_CACHE_ENTRIES = 250;

const detailCache = new Map<string, BlockDetail>();
const previewCache = new Map<string, BlockSummary>();
const inflightFetches = new Map<string, Promise<BlockDetail | null>>();

function setBounded<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
}

export function getCachedBlockDetail(blockId: string | null | undefined): BlockDetail | null {
  if (!blockId) return null;
  return detailCache.get(blockId) ?? null;
}

export function setCachedBlockDetail(detail: BlockDetail): void {
  setBounded(detailCache, detail.id, detail);
  if (detail.arenaBlockId) {
    setBounded(detailCache, `arena-${detail.arenaBlockId}`, detail);
  }
  const existingPreview =
    previewCache.get(detail.id) ??
    (detail.arenaBlockId
      ? previewCache.get(`arena-${detail.arenaBlockId}`)
      : undefined);
  if (existingPreview) {
    const syncedPreview: BlockSummary = {
      ...existingPreview,
      connectionCount: detail.connectionCount,
      commentCount: detail.commentCount,
      remoteChannels: detail.remoteChannels ?? existingPreview.remoteChannels,
    };
    setBounded(previewCache, syncedPreview.id, syncedPreview);
    if (syncedPreview.arenaBlockId) {
      setBounded(
        previewCache,
        `arena-${syncedPreview.arenaBlockId}`,
        syncedPreview
      );
    }
  }
}

export function invalidateCachedBlockDetail(
  blockId: string | null | undefined,
  options?: { clearPreview?: boolean }
): void {
  if (!blockId) return;
  const existing = detailCache.get(blockId);
  detailCache.delete(blockId);
  inflightFetches.delete(blockId);
  if (existing?.arenaBlockId) {
    detailCache.delete(`arena-${existing.arenaBlockId}`);
    inflightFetches.delete(`arena-${existing.arenaBlockId}`);
  }
  if (options?.clearPreview) {
    invalidateCachedBlockPreview(blockId, existing?.arenaBlockId ?? null);
  }
}

export function invalidateCachedBlockPreview(
  blockId: string | null | undefined,
  arenaBlockId?: number | null
): void {
  if (!blockId) return;
  const existing = previewCache.get(blockId);
  previewCache.delete(blockId);
  const resolvedArenaId = arenaBlockId ?? existing?.arenaBlockId ?? null;
  if (resolvedArenaId) {
    previewCache.delete(`arena-${resolvedArenaId}`);
  }
}

export function clearCachedBlockDetails(): void {
  detailCache.clear();
  inflightFetches.clear();
}

export function clearBlockCache(): void {
  detailCache.clear();
  previewCache.clear();
  inflightFetches.clear();
}

export function getCachedBlockPreview(blockId: string | null | undefined): BlockSummary | null {
  if (!blockId) return null;
  return previewCache.get(blockId) ?? null;
}

export function setCachedBlockPreview(summary: BlockSummary): void {
  setBounded(previewCache, summary.id, summary);
  if (summary.arenaBlockId) {
    setBounded(previewCache, `arena-${summary.arenaBlockId}`, summary);
  }
}

export function seedBlockPreviews(summaries: readonly BlockSummary[]): void {
  for (const summary of summaries) {
    setCachedBlockPreview(summary);
  }
}

export function buildOptimisticBlockDetail(
  summary: BlockSummary | null
): BlockDetail | null {
  if (!summary) return null;
  return {
    ...summary,
    connections: [],
    comments: [],
  };
}

/**
 * Resolves an immediate synchronous BlockDetail (full cache hit or optimistic
 * preview built from grid tile data) so the lightbox renders on frame 1 with 0ms lag.
 */
export function resolveInstantBlockDetail(
  blockId: string | null | undefined
): { detail: BlockDetail | null; isOptimistic: boolean } {
  if (!blockId) return { detail: null, isOptimistic: false };
  const cached = getCachedBlockDetail(blockId);
  if (cached) {
    return { detail: cached, isOptimistic: false };
  }
  const preview = getCachedBlockPreview(blockId);
  if (preview) {
    return { detail: buildOptimisticBlockDetail(preview), isOptimistic: true };
  }
  return { detail: null, isOptimistic: false };
}

/**
 * Deduplicated background fetch & cache fill for a block detail.
 * Used both on open and to prefetch adjacent `←`/`→` siblings.
 */
export function fetchAndCacheBlockDetail(
  blockId: string,
  options?: { force?: boolean }
): Promise<BlockDetail | null> {
  if (!options?.force) {
    const cached = getCachedBlockDetail(blockId);
    if (cached) return Promise.resolve(cached);
    const existing = inflightFetches.get(blockId);
    if (existing) return existing;
  }

  const promise = fetch(`/api/blocks/${encodeURIComponent(blockId)}`, {
    cache: "no-store",
  })
    .then(async (res) => {
      if (!res.ok) return null;
      const payload = (await res.json()) as { block?: BlockDetail };
      if (!payload.block) return null;
      setCachedBlockDetail(payload.block);
      return payload.block;
    })
    .catch(() => null)
    .finally(() => {
      if (inflightFetches.get(blockId) === promise) {
        inflightFetches.delete(blockId);
      }
    });

  inflightFetches.set(blockId, promise);
  return promise;
}
