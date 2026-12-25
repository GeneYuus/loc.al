import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { blocks, mirroredGroups, users } from "@/db/schema";
import {
  DEFAULT_MEDIA_RECLAIM_CONCURRENCY,
  reclaimUnreferencedMediaFiles,
} from "@/lib/storage";

/**
 * Maximum number of candidate media files to reclaim inline inside an HTTP
 * request. Larger mirrored channel deletions (e.g. 10,000+ blocks) offload
 * unlinking to a background BullMQ worker (or detached async sweep) so the
 * HTTP delete commits and returns in <1s.
 */
export const INLINE_MEDIA_RECLAIM_LIMIT = 100;

/**
 * Maximum array size passed to PostgreSQL `IN (...)` queries.
 */
export const RECLAIM_QUERY_CHUNK_SIZE = 1000;

export function chunkItems<T>(
  items: readonly T[],
  size = RECLAIM_QUERY_CHUNK_SIZE
): T[][] {
  if (items.length === 0) return [];
  const safeSize = Math.max(1, Math.floor(size));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

export function normalizeMediaRelPath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^\/+/, "");
}

/**
 * Expands normalized relative media paths to include both bare (`sha256/...`)
 * and leading-slash (`/sha256/...`) variants so PostgreSQL `IN (...)` checks
 * match legacy and normalized rows identically.
 */
export function expandMediaPathVariants(
  paths: readonly string[]
): string[] {
  const expanded = new Set<string>();
  for (const raw of paths) {
    if (typeof raw !== "string") continue;
    const normalized = normalizeMediaRelPath(raw);
    if (!normalized) continue;
    expanded.add(normalized);
    expanded.add(`/${normalized}`);
  }
  return Array.from(expanded);
}

/**
 * Splits `local_file_path`, `thumb_file_path`, and `users.avatar_path` checks
 * into separate indexed `IN (...)` queries run in parallel per chunk (never a
 * multi-column `OR` scan), so PostgreSQL uses all three btree indexes directly.
 */
export async function findReferencedMediaPathsInDb(
  candidatePaths: readonly string[],
  queryDb: Pick<typeof db, "select"> = db
): Promise<Set<string>> {
  const stillReferenced = new Set<string>();
  const uniquePaths = Array.from(
    new Set(
      candidatePaths
        .map((p) => (typeof p === "string" ? normalizeMediaRelPath(p) : ""))
        .filter(Boolean)
    )
  );

  // Each normalized path expands to 2 variants (`path` and `/path`), so chunk at half size.
  const variantSafeChunkSize = Math.max(1, Math.floor(RECLAIM_QUERY_CHUNK_SIZE / 2));

  for (const pathChunk of chunkItems(uniquePaths, variantSafeChunkSize)) {
    if (pathChunk.length === 0) continue;
    const queryVariants = expandMediaPathVariants(pathChunk);

    const [localRefs, thumbRefs, avatarRefs, groupAvatarRefs] = await Promise.all([
      queryDb
        .select({ localFilePath: blocks.localFilePath })
        .from(blocks)
        .where(inArray(blocks.localFilePath, queryVariants)),
      queryDb
        .select({ thumbFilePath: blocks.thumbFilePath })
        .from(blocks)
        .where(inArray(blocks.thumbFilePath, queryVariants)),
      queryDb
        .select({ avatarPath: users.avatarPath })
        .from(users)
        .where(inArray(users.avatarPath, queryVariants)),
      queryDb
        .select({ avatarPath: mirroredGroups.avatarPath })
        .from(mirroredGroups)
        .where(inArray(mirroredGroups.avatarPath, queryVariants)),
    ]);

    for (const row of localRefs) {
      if (row.localFilePath) {
        stillReferenced.add(normalizeMediaRelPath(row.localFilePath));
      }
    }
    for (const row of thumbRefs) {
      if (row.thumbFilePath) {
        stillReferenced.add(normalizeMediaRelPath(row.thumbFilePath));
      }
    }
    for (const row of avatarRefs) {
      if (row.avatarPath) {
        stillReferenced.add(normalizeMediaRelPath(row.avatarPath));
      }
    }
    for (const row of groupAvatarRefs) {
      if (row.avatarPath) {
        stillReferenced.add(normalizeMediaRelPath(row.avatarPath));
      }
    }
  }

  return stillReferenced;
}

/**
 * Race-safe background media reclamation: re-verifies each chunk against
 * PostgreSQL immediately before unlinking on disk, so any asset re-uploaded or
 * re-mirrored while the cleanup job was queued is never removed.
 */
export async function reclaimMediaPathsWithDbRecheck(
  candidatePaths: readonly string[],
  options?: {
    concurrency?: number;
    queryDb?: Pick<typeof db, "select">;
    onChunkProgress?: (info: {
      processedPaths: number;
      totalPaths: number;
      removedFiles: number;
      freedBytes: number;
    }) => Promise<void> | void;
  }
): Promise<{
  checkedPaths: number;
  removedFiles: number;
  freedBytes: number;
}> {
  const uniquePaths = Array.from(
    new Set(
      candidatePaths
        .map((p) => (typeof p === "string" ? normalizeMediaRelPath(p) : ""))
        .filter(Boolean)
    )
  );

  if (uniquePaths.length === 0) {
    return { checkedPaths: 0, removedFiles: 0, freedBytes: 0 };
  }

  let processedPaths = 0;
  let totalRemoved = 0;
  let totalFreedBytes = 0;

  for (const chunk of chunkItems(uniquePaths, RECLAIM_QUERY_CHUNK_SIZE)) {
    const stillReferenced = await findReferencedMediaPathsInDb(
      chunk,
      options?.queryDb ?? db
    );

    const reclaimed = await reclaimUnreferencedMediaFiles({
      candidatePaths: chunk,
      stillReferencedPaths: stillReferenced,
      concurrency: options?.concurrency ?? DEFAULT_MEDIA_RECLAIM_CONCURRENCY,
    });

    processedPaths += chunk.length;
    totalRemoved += reclaimed.removedFiles;
    totalFreedBytes += reclaimed.freedBytes;

    await options?.onChunkProgress?.({
      processedPaths,
      totalPaths: uniquePaths.length,
      removedFiles: totalRemoved,
      freedBytes: totalFreedBytes,
    });
  }

  return {
    checkedPaths: uniquePaths.length,
    removedFiles: totalRemoved,
    freedBytes: totalFreedBytes,
  };
}
