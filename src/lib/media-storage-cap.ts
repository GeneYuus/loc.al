import { promises as fs } from "node:fs";
import path from "node:path";
import { inArray } from "drizzle-orm";
import { db, pool } from "@/db";
import { blocks } from "@/db/schema";
import {
  clearEphemeralDiscoveryCache,
  DISCOVERY_CACHE_DIR_NAME,
} from "@/lib/cache-budget";
import {
  getMediaRoot,
  reclaimUnreferencedMediaFiles,
  resolveMediaPath,
} from "@/lib/storage";

if (typeof window !== "undefined") {
  throw new Error("media-storage-cap.ts must never be imported in client code.");
}

export const DEFAULT_MEDIA_STORAGE_CAP_GB = 10;
export const MIN_MEDIA_STORAGE_CAP_GB = 1;
export const MAX_MEDIA_STORAGE_CAP_GB = 500;
export const STORAGE_EVICTION_TARGET_RATIO = 0.85;
export const NON_OWNED_MIRROR_SOFT_RATIO = 0.92;
const BYTES_PER_GB = 1024 * 1024 * 1024;
const ORPHAN_MIN_AGE_MS = 10 * 60 * 1000;

export type NonOwnedEvictionMode = "delete_blocks" | "dehydrate_media";

export interface MediaStorageCapConfig {
  capGb: number;
  capBytes: number;
  targetBytes: number;
  autoEvictNonOwnedMedia: boolean;
  evictionMode: NonOwnedEvictionMode;
  lastEvictionAt: string | null;
}

export interface MediaDiskUsage {
  totalBytes: number;
  sha256Bytes: number;
  thumbsBytes: number;
  discoveryCacheBytes: number;
  totalFiles: number;
}

export interface MediaStorageCapStatus extends MediaStorageCapConfig {
  disk: MediaDiskUsage;
  breakdown: {
    ownedBlocks: number;
    ownedDbBytes: number;
    nonOwnedBlocks: number;
    nonOwnedWithLocalFile: number;
    nonOwnedDbBytes: number;
  };
  percentUsed: number;
  overCap: boolean;
  ownedExceedsCap: boolean;
}

export interface MediaStorageEvictionResult {
  triggered: boolean;
  dryRun: boolean;
  evictionMode: NonOwnedEvictionMode;
  evictedBlocks: number;
  removedFiles: number;
  reclaimedBytes: number;
  orphanFilesRemoved: number;
  orphanBytesReclaimed: number;
  discoveryRowsCleared: number;
  discoveryBytesReclaimed: number;
  usedBytesBefore: number;
  usedBytesAfter: number;
  capBytes: number;
  targetBytes: number;
  ownedExceedsCap: boolean;
}

let activeEvictionPromise: Promise<MediaStorageEvictionResult> | null = null;
let mirrorSkipCache: { checkedAt: number; skip: boolean } | null = null;

export function clampStorageCapGb(value: number | null | undefined): number {
  const envRaw = Number.parseFloat(process.env.MEDIA_STORAGE_CAP_GB?.trim() || "");
  const fallback =
    Number.isFinite(envRaw) &&
    envRaw >= MIN_MEDIA_STORAGE_CAP_GB &&
    envRaw <= MAX_MEDIA_STORAGE_CAP_GB
      ? envRaw
      : DEFAULT_MEDIA_STORAGE_CAP_GB;
  const candidate =
    typeof value === "number" && Number.isFinite(value) ? value : fallback;
  const clamped = Math.max(
    MIN_MEDIA_STORAGE_CAP_GB,
    Math.min(MAX_MEDIA_STORAGE_CAP_GB, candidate)
  );
  return Math.round(clamped * 100) / 100;
}

export function normalizeEvictionMode(
  value: string | null | undefined
): NonOwnedEvictionMode {
  return value === "dehydrate_media" ? "dehydrate_media" : "delete_blocks";
}

export function invalidateStorageCapCache(): void {
  mirrorSkipCache = null;
}

export async function getEffectiveStorageCapConfig(): Promise<MediaStorageCapConfig> {
  const res = await pool.query<{
    media_storage_cap_gb: number | null;
    auto_evict_non_owned_media: boolean | null;
    non_owned_eviction_mode: string | null;
    last_storage_eviction_at: Date | null;
  }>(`
    SELECT
      up.media_storage_cap_gb,
      up.auto_evict_non_owned_media,
      up.non_owned_eviction_mode,
      up.last_storage_eviction_at
    FROM user_preferences up
    JOIN users u ON u.id = up.user_id
    ORDER BY u.is_local_owner DESC, up.updated_at DESC
    LIMIT 1
  `);

  const row = res.rows[0];
  const capGb = clampStorageCapGb(row?.media_storage_cap_gb ?? null);
  const capBytes = Math.round(capGb * BYTES_PER_GB);
  const targetBytes = Math.floor(capBytes * STORAGE_EVICTION_TARGET_RATIO);

  return {
    capGb,
    capBytes,
    targetBytes,
    autoEvictNonOwnedMedia: row?.auto_evict_non_owned_media ?? true,
    evictionMode: normalizeEvictionMode(row?.non_owned_eviction_mode),
    lastEvictionAt: row?.last_storage_eviction_at
      ? new Date(row.last_storage_eviction_at).toISOString()
      : null,
  };
}

async function measureDirRecursive(
  dirPath: string
): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return { bytes: 0, files: 0 };
  }

  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const sub = await measureDirRecursive(full);
      bytes += sub.bytes;
      files += sub.files;
    } else if (entry.isFile()) {
      try {
        const stat = await fs.stat(full);
        bytes += stat.size;
        files += 1;
      } catch {
        // Ignore transient unlinked files
      }
    }
  }
  return { bytes, files };
}

export async function getMediaDiskUsage(
  mediaRoot = getMediaRoot()
): Promise<MediaDiskUsage> {
  const [sha256, thumbs, discovery] = await Promise.all([
    measureDirRecursive(path.join(mediaRoot, "sha256")),
    measureDirRecursive(path.join(mediaRoot, "thumbs")),
    measureDirRecursive(path.join(mediaRoot, DISCOVERY_CACHE_DIR_NAME)),
  ]);

  return {
    totalBytes: sha256.bytes + thumbs.bytes + discovery.bytes,
    sha256Bytes: sha256.bytes,
    thumbsBytes: thumbs.bytes,
    discoveryCacheBytes: discovery.bytes,
    totalFiles: sha256.files + thumbs.files + discovery.files,
  };
}

const OWNERSHIP_CTE = `
  WITH local_users AS (
    SELECT id FROM users WHERE is_local_owner = true
    UNION SELECT DISTINCT user_id FROM arena_credentials
    UNION SELECT DISTINCT user_id FROM user_preferences
    UNION SELECT DISTINCT user_id FROM user_sessions
  ),
  owned_blocks AS (
    SELECT DISTINCT b.id
    FROM blocks b
    WHERE b.author_id IN (SELECT id FROM local_users)
       OR b.protect_from_prune = true
       OR EXISTS (
         SELECT 1
         FROM connections c
         JOIN channels ch ON ch.id = c.channel_id
         WHERE c.block_id = b.id
           AND (ch.owner_id IN (SELECT id FROM local_users) OR ch.protect_from_prune = true)
       )
  )
`;

export async function getMediaStorageCapStatus(
  mediaRoot = getMediaRoot()
): Promise<MediaStorageCapStatus> {
  const [config, disk, breakdownRes] = await Promise.all([
    getEffectiveStorageCapConfig(),
    getMediaDiskUsage(mediaRoot),
    pool.query<{
      is_owned: boolean;
      block_count: string;
      with_local_file: string;
      db_bytes: string;
    }>(`
      ${OWNERSHIP_CTE}
      SELECT
        (ob.id IS NOT NULL) AS is_owned,
        count(*)::text AS block_count,
        count(b.local_file_path)::text AS with_local_file,
        coalesce(sum(b.file_size_bytes), 0)::text AS db_bytes
      FROM blocks b
      LEFT JOIN owned_blocks ob ON ob.id = b.id
      GROUP BY 1
    `),
  ]);

  let ownedBlocks = 0;
  let ownedDbBytes = 0;
  let nonOwnedBlocks = 0;
  let nonOwnedWithLocalFile = 0;
  let nonOwnedDbBytes = 0;

  for (const row of breakdownRes.rows) {
    if (row.is_owned) {
      ownedBlocks = Number(row.block_count ?? 0);
      ownedDbBytes = Number(row.db_bytes ?? 0);
    } else {
      nonOwnedBlocks = Number(row.block_count ?? 0);
      nonOwnedWithLocalFile = Number(row.with_local_file ?? 0);
      nonOwnedDbBytes = Number(row.db_bytes ?? 0);
    }
  }

  const percentUsed =
    config.capBytes > 0
      ? Math.round((disk.totalBytes / config.capBytes) * 1000) / 10
      : 0;

  return {
    ...config,
    disk,
    breakdown: {
      ownedBlocks,
      ownedDbBytes,
      nonOwnedBlocks,
      nonOwnedWithLocalFile,
      nonOwnedDbBytes,
    },
    percentUsed,
    overCap: disk.totalBytes > config.capBytes,
    ownedExceedsCap: ownedDbBytes > config.capBytes,
  };
}

function normalizeRelPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!trimmed || /^https?:\/\//i.test(trimmed) || trimmed.startsWith("data:")) {
    return null;
  }
  return trimmed;
}

async function loadAllReferencedPaths(): Promise<Set<string>> {
  const res = await pool.query<{ p: string }>(`
    SELECT local_file_path AS p FROM blocks WHERE local_file_path IS NOT NULL
    UNION
    SELECT thumb_file_path AS p FROM blocks WHERE thumb_file_path IS NOT NULL
    UNION
    SELECT avatar_path AS p FROM users WHERE avatar_path IS NOT NULL
  `);
  const set = new Set<string>();
  for (const row of res.rows) {
    const norm = normalizeRelPath(row.p);
    if (norm) set.add(norm);
  }
  return set;
}

async function loadOwnedReferencedPaths(): Promise<Set<string>> {
  const res = await pool.query<{ p: string }>(`
    ${OWNERSHIP_CTE}
    SELECT b.local_file_path AS p
    FROM blocks b
    JOIN owned_blocks ob ON ob.id = b.id
    WHERE b.local_file_path IS NOT NULL
    UNION
    SELECT b.thumb_file_path AS p
    FROM blocks b
    JOIN owned_blocks ob ON ob.id = b.id
    WHERE b.thumb_file_path IS NOT NULL
    UNION
    SELECT avatar_path AS p FROM users WHERE avatar_path IS NOT NULL
  `);
  const set = new Set<string>();
  for (const row of res.rows) {
    const norm = normalizeRelPath(row.p);
    if (norm) set.add(norm);
  }
  return set;
}

async function findOrphanVaultFiles(
  mediaRoot: string,
  referencedPaths: ReadonlySet<string>
): Promise<Array<{ relPath: string; bytes: number }>> {
  const orphans: Array<{ relPath: string; bytes: number }> = [];
  const cutoffMs = Date.now() - ORPHAN_MIN_AGE_MS;

  const walk = async (subDir: string) => {
    const fullDir = path.join(mediaRoot, subDir);
    let entries;
    try {
      entries = await fs.readdir(fullDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = path.posix.join(subDir.replace(/\\/g, "/"), entry.name);
      const abs = path.join(fullDir, entry.name);
      if (entry.isDirectory()) {
        await walk(rel);
      } else if (entry.isFile()) {
        if (entry.name.includes(".tmp-")) continue;
        if (referencedPaths.has(rel)) continue;
        try {
          const stat = await fs.stat(abs);
          if (stat.mtimeMs < cutoffMs) {
            orphans.push({ relPath: rel, bytes: stat.size });
          }
        } catch {
          // Ignore transient race
        }
      }
    }
  };

  await walk("sha256");
  await walk("thumbs");
  return orphans;
}

async function runEvictionInternal(options?: {
  dryRun?: boolean;
  force?: boolean;
  requiredHeadroomBytes?: number;
  modeOverride?: NonOwnedEvictionMode;
  capGbOverride?: number;
  mediaRoot?: string;
}): Promise<MediaStorageEvictionResult> {
  const dryRun = Boolean(options?.dryRun);
  const force = Boolean(options?.force);
  const mediaRoot = options?.mediaRoot ?? getMediaRoot();
  const requiredHeadroomBytes = Math.max(
    0,
    Math.floor(options?.requiredHeadroomBytes ?? 0)
  );

  const status = await getMediaStorageCapStatus(mediaRoot);
  const effectiveCapGb =
    options?.capGbOverride !== undefined
      ? clampStorageCapGb(options.capGbOverride)
      : status.capGb;
  const capBytes = Math.round(effectiveCapGb * BYTES_PER_GB);
  const targetBytes = Math.max(
    0,
    Math.floor(capBytes * STORAGE_EVICTION_TARGET_RATIO) - requiredHeadroomBytes
  );
  const evictionMode = options?.modeOverride ?? status.evictionMode;
  const usedBytesBefore = status.disk.totalBytes;

  if (!dryRun && !force && !status.autoEvictNonOwnedMedia) {
    return {
      triggered: false,
      dryRun,
      evictionMode,
      evictedBlocks: 0,
      removedFiles: 0,
      reclaimedBytes: 0,
      orphanFilesRemoved: 0,
      orphanBytesReclaimed: 0,
      discoveryRowsCleared: 0,
      discoveryBytesReclaimed: 0,
      usedBytesBefore,
      usedBytesAfter: usedBytesBefore,
      capBytes,
      targetBytes,
      ownedExceedsCap: status.breakdown.ownedDbBytes > capBytes,
    };
  }

  const needsEviction =
    usedBytesBefore + requiredHeadroomBytes > capBytes ||
    (force && usedBytesBefore > targetBytes);

  if (!needsEviction) {
    return {
      triggered: false,
      dryRun,
      evictionMode,
      evictedBlocks: 0,
      removedFiles: 0,
      reclaimedBytes: 0,
      orphanFilesRemoved: 0,
      orphanBytesReclaimed: 0,
      discoveryRowsCleared: 0,
      discoveryBytesReclaimed: 0,
      usedBytesBefore,
      usedBytesAfter: usedBytesBefore,
      capBytes,
      targetBytes,
      ownedExceedsCap: status.breakdown.ownedDbBytes > capBytes,
    };
  }

  let runningBytes = usedBytesBefore;
  let orphanFilesRemoved = 0;
  let orphanBytesReclaimed = 0;
  let discoveryRowsCleared = 0;
  let discoveryBytesReclaimed = 0;

  // Tier 1: Sweep unreferenced orphan files in sha256/ and thumbs/
  const allRefs = await loadAllReferencedPaths();
  const orphans = await findOrphanVaultFiles(mediaRoot, allRefs);
  for (const orphan of orphans) {
    if (dryRun) {
      orphanFilesRemoved += 1;
      orphanBytesReclaimed += orphan.bytes;
      runningBytes = Math.max(0, runningBytes - orphan.bytes);
    } else {
      try {
        const abs = resolveMediaPath(orphan.relPath);
        await fs.unlink(abs);
        orphanFilesRemoved += 1;
        orphanBytesReclaimed += orphan.bytes;
        runningBytes = Math.max(0, runningBytes - orphan.bytes);
      } catch {
        // Skip if already removed
      }
    }
  }

  // Tier 2: Clear ephemeral discovery-cache if still above target
  if (runningBytes > targetBytes && status.disk.discoveryCacheBytes > 0) {
    if (dryRun) {
      discoveryBytesReclaimed = status.disk.discoveryCacheBytes;
      runningBytes = Math.max(0, runningBytes - discoveryBytesReclaimed);
    } else {
      const cleared = await clearEphemeralDiscoveryCache(mediaRoot);
      discoveryRowsCleared = cleared.clearedRows;
      discoveryBytesReclaimed = Math.max(
        cleared.clearedBytes,
        status.disk.discoveryCacheBytes
      );
      runningBytes = Math.max(0, runningBytes - discoveryBytesReclaimed);
    }
  }

  // Tier 3: Evict oldest non-owned channel blocks until runningBytes <= targetBytes
  const selectedBlockIds: string[] = [];
  const candidateMediaPaths = new Set<string>();
  let projectedBlockBytes = 0;

  if (runningBytes > targetBytes) {
    const ownedPaths = await loadOwnedReferencedPaths();
    const candidatesRes = await pool.query<{
      id: string;
      local_file_path: string | null;
      thumb_file_path: string | null;
      file_size_bytes: string | null;
    }>(`
      ${OWNERSHIP_CTE}
      SELECT
        b.id,
        b.local_file_path,
        b.thumb_file_path,
        b.file_size_bytes::text
      FROM blocks b
      LEFT JOIN owned_blocks ob ON ob.id = b.id
      WHERE ob.id IS NULL
        AND (b.local_file_path IS NOT NULL OR b.thumb_file_path IS NOT NULL)
      ORDER BY coalesce(b.local_added_at, b.created_at) ASC, coalesce(b.file_size_bytes, 0) DESC, b.id ASC
    `);

    const countedPaths = new Set<string>();
    for (const row of candidatesRes.rows) {
      if (runningBytes <= targetBytes) break;

      const localPath = normalizeRelPath(row.local_file_path);
      const thumbPath = normalizeRelPath(row.thumb_file_path);
      selectedBlockIds.push(row.id);

      let estFree = 0;
      if (localPath && !ownedPaths.has(localPath) && !countedPaths.has(localPath)) {
        countedPaths.add(localPath);
        candidateMediaPaths.add(localPath);
        const dbBytes = Number(row.file_size_bytes ?? 0);
        if (dbBytes > 0) {
          estFree += dbBytes;
        } else {
          try {
            const st = await fs.stat(resolveMediaPath(localPath));
            estFree += st.size;
          } catch {
            // Missing on disk
          }
        }
      }
      if (thumbPath && !ownedPaths.has(thumbPath) && !countedPaths.has(thumbPath)) {
        countedPaths.add(thumbPath);
        candidateMediaPaths.add(thumbPath);
        estFree += 35_000;
      }

      projectedBlockBytes += estFree;
      runningBytes = Math.max(0, runningBytes - estFree);
    }
  }

  if (dryRun) {
    return {
      triggered: true,
      dryRun: true,
      evictionMode,
      evictedBlocks: selectedBlockIds.length,
      removedFiles: orphanFilesRemoved + candidateMediaPaths.size,
      reclaimedBytes:
        orphanBytesReclaimed + discoveryBytesReclaimed + projectedBlockBytes,
      orphanFilesRemoved,
      orphanBytesReclaimed,
      discoveryRowsCleared,
      discoveryBytesReclaimed,
      usedBytesBefore,
      usedBytesAfter: runningBytes,
      capBytes,
      targetBytes,
      ownedExceedsCap: status.breakdown.ownedDbBytes > capBytes,
    };
  }

  let removedBlockFiles = 0;
  let reclaimedBlockBytes = 0;

  if (selectedBlockIds.length > 0) {
    const BATCH_SIZE = 500;
    for (let i = 0; i < selectedBlockIds.length; i += BATCH_SIZE) {
      const batch = selectedBlockIds.slice(i, i + BATCH_SIZE);
      if (evictionMode === "delete_blocks") {
        await db.delete(blocks).where(inArray(blocks.id, batch));
      } else {
        await db
          .update(blocks)
          .set({
            localFilePath: null,
            thumbFilePath: null,
            fileSizeBytes: null,
            localVerifiedSha256: null,
            updatedAt: new Date(),
          })
          .where(inArray(blocks.id, batch));
      }
    }

    const stillReferencedPaths = await loadAllReferencedPaths();
    const reclaimed = await reclaimUnreferencedMediaFiles({
      candidatePaths: candidateMediaPaths,
      stillReferencedPaths,
    });
    removedBlockFiles = reclaimed.removedFiles;
    reclaimedBlockBytes = reclaimed.freedBytes;
  }

  await pool
    .query(`UPDATE user_preferences SET last_storage_eviction_at = NOW()`)
    .catch(() => {});

  invalidateStorageCapCache();
  const afterDisk = await getMediaDiskUsage(mediaRoot);

  return {
    triggered: true,
    dryRun: false,
    evictionMode,
    evictedBlocks: selectedBlockIds.length,
    removedFiles: orphanFilesRemoved + removedBlockFiles,
    reclaimedBytes:
      orphanBytesReclaimed + discoveryBytesReclaimed + reclaimedBlockBytes,
    orphanFilesRemoved,
    orphanBytesReclaimed,
    discoveryRowsCleared,
    discoveryBytesReclaimed,
    usedBytesBefore,
    usedBytesAfter: afterDisk.totalBytes,
    capBytes,
    targetBytes,
    ownedExceedsCap: status.breakdown.ownedDbBytes > capBytes,
  };
}

export async function enforceMediaStorageCap(options?: {
  dryRun?: boolean;
  force?: boolean;
  requiredHeadroomBytes?: number;
  modeOverride?: NonOwnedEvictionMode;
  capGbOverride?: number;
  mediaRoot?: string;
}): Promise<MediaStorageEvictionResult> {
  if (options?.dryRun) {
    return runEvictionInternal(options);
  }
  if (activeEvictionPromise) {
    return activeEvictionPromise;
  }
  activeEvictionPromise = runEvictionInternal(options).finally(() => {
    activeEvictionPromise = null;
  });
  return activeEvictionPromise;
}

/**
 * Fast cached admission guard used during Are.na pull syncs for external
 * (non-owned) channels: skips pulling new external channels when disk usage
 * is already near or over the configured cap so evicted non-owned media is not
 * immediately re-downloaded.
 */
export async function shouldSkipNonOwnedMediaMirror(): Promise<boolean> {
  const now = Date.now();
  if (mirrorSkipCache && now - mirrorSkipCache.checkedAt < 30_000) {
    return mirrorSkipCache.skip;
  }
  try {
    const [config, disk] = await Promise.all([
      getEffectiveStorageCapConfig(),
      getMediaDiskUsage(),
    ]);
    const skip =
      config.autoEvictNonOwnedMedia &&
      disk.totalBytes >= Math.floor(config.capBytes * NON_OWNED_MIRROR_SOFT_RATIO);
    mirrorSkipCache = { checkedAt: now, skip };
    return skip;
  } catch {
    return false;
  }
}
