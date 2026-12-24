import {
  and,
  asc,
  eq,
  gt,
  isNotNull,
  isNull,
  ne,
  or,
  type SQL,
} from "drizzle-orm";
import { db } from "@/db";
import { arenaHttpCache, blocks, discoveryItems } from "@/db/schema";
import {
  getSharedArenaHttpCacheStore,
  REDIS_ARENA_CACHE_PREFIX,
} from "@/lib/arena-http-cache";
import { repairDatabaseBlocks } from "@/lib/block-repair";
import { getBuildRevision } from "@/lib/build-revision";
import { getSharedRedisClient, markSharedRedisUnavailable } from "@/lib/redis";
import { generateBlurDataUrlFromMediaPath } from "@/lib/storage";
import { runBoundedQueue } from "@/lib/upload-queue";

export { getBuildRevision };

if (typeof window !== "undefined") {
  throw new Error("vault-upgrade-backfill must never be imported in client code.");
}

export const VAULT_UPGRADE_REDIS_WATERMARK_KEY = "loc_al:upgrade:last_revision";
export const VAULT_UPGRADE_PG_SENTINEL_KEY = "system:upgrade:last_revision";

const DEFAULT_LQIP_BATCH_SIZE = 50;
const DEFAULT_LQIP_CONCURRENCY = 4;
const DEFAULT_MAX_BLOCKS_PER_SWEEP = 1_500;
const DEFAULT_MAX_DISCOVERY_PER_SWEEP = 500;

export interface UpgradeCachePurgeResult {
  upgraded: boolean;
  previousRevision: string | null;
  currentRevision: string;
  httpCachePurged: boolean;
  redisKeysDeleted: number;
}

export interface LocalMediaLqipBackfillResult {
  blocksScanned: number;
  blocksBackfilled: number;
  discoveryScanned: number;
  discoveryBackfilled: number;
}

export interface VaultUpgradeBackfillResult {
  buildRevision: string;
  upgraded: boolean;
  previousRevision: string | null;
  httpCachePurged: boolean;
  redisKeysDeleted: number;
  blocksLqipBackfilled: number;
  discoveryLqipBackfilled: number;
  blocksDeterministicallyRepaired: number;
  blocksRepairScanned: number;
}


function isLocalRelativeMediaPath(value: string | null | undefined): value is string {
  return Boolean(value && value.trim() && !/^https?:\/\//i.test(value.trim()));
}

async function purgeAllRedisArenaCacheKeys(): Promise<number> {
  const redis = getSharedRedisClient();
  if (!redis || redis.status !== "ready") {
    return 0;
  }

  let deleted = 0;
  const pattern = `${REDIS_ARENA_CACHE_PREFIX}*`;
  try {
    let cursor = "0";
    let iterations = 0;
    do {
      const [nextCursor, keys] = await redis.scan(
        cursor,
        "MATCH",
        pattern,
        "COUNT",
        200
      );
      cursor = nextCursor;
      if (keys.length > 0) {
        const count = await redis.del(...keys);
        deleted += Number(count) || 0;
      }
      iterations += 1;
    } while (cursor !== "0" && iterations < 200);
  } catch {
    markSharedRedisUnavailable();
  }
  return deleted;
}

/**
 * Checks whether the running container build revision has changed since the last
 * boot against this persistent Redis + PostgreSQL volume. When a newer revision
 * is detected (or when `force` is true), purges ONLY the `arena:v3:*` Redis HTTP
 * cache namespace (leaving BullMQ job queues untouched), clears L1 memory cache,
 * and clears stale rows from `arena_http_cache` while updating the sentinel watermark.
 */
export async function purgeStaleHttpCachesOnUpgrade(options?: {
  currentRevision?: string;
  force?: boolean;
}): Promise<UpgradeCachePurgeResult> {
  const currentRevision = options?.currentRevision ?? getBuildRevision();
  const force = options?.force === true;

  let previousRevision: string | null = null;
  const redis = getSharedRedisClient();
  if (redis && redis.status === "ready") {
    try {
      previousRevision = await redis.get(VAULT_UPGRADE_REDIS_WATERMARK_KEY);
    } catch {
      markSharedRedisUnavailable();
    }
  }

  if (!previousRevision) {
    try {
      const [row] = await db
        .select({ bodyJson: arenaHttpCache.bodyJson })
        .from(arenaHttpCache)
        .where(eq(arenaHttpCache.cacheKey, VAULT_UPGRADE_PG_SENTINEL_KEY))
        .limit(1);
      if (
        row?.bodyJson &&
        typeof row.bodyJson === "object" &&
        "revision" in row.bodyJson &&
        typeof (row.bodyJson as { revision?: unknown }).revision === "string"
      ) {
        previousRevision = (row.bodyJson as { revision: string }).revision;
      }
    } catch {
      // Non-fatal if DB is temporarily unreachable
    }
  }

  const upgraded = previousRevision !== currentRevision;
  if (!upgraded && !force) {
    return {
      upgraded: false,
      previousRevision,
      currentRevision,
      httpCachePurged: false,
      redisKeysDeleted: 0,
    };
  }

  // 1. Clear L1 + Redis L2 `arena:v3:*` keys (preserving BullMQ keys completely)
  const store = getSharedArenaHttpCacheStore();
  await store.deleteByPrefix("").catch(() => {});
  const redisKeysDeleted = await purgeAllRedisArenaCacheKeys();

  // 2. Clear PostgreSQL `arena_http_cache` rows (excluding sentinel) & stamp new revision
  const now = new Date();
  const farFuture = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
  try {
    await db
      .delete(arenaHttpCache)
      .where(ne(arenaHttpCache.cacheKey, VAULT_UPGRADE_PG_SENTINEL_KEY));
    await db
      .insert(arenaHttpCache)
      .values({
        cacheKey: VAULT_UPGRADE_PG_SENTINEL_KEY,
        etag: null,
        statusCode: 200,
        bodyJson: { revision: currentRevision, upgradedAt: now.toISOString() },
        expiresAt: farFuture,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: arenaHttpCache.cacheKey,
        set: {
          bodyJson: { revision: currentRevision, upgradedAt: now.toISOString() },
          expiresAt: farFuture,
          updatedAt: now,
        },
      });
  } catch {
    // Best-effort DB cache purge
  }

  // 3. Persist watermark in Redis when ready
  if (redis && redis.status === "ready") {
    try {
      await redis.set(VAULT_UPGRADE_REDIS_WATERMARK_KEY, currentRevision);
    } catch {
      markSharedRedisUnavailable();
    }
  }

  return {
    upgraded,
    previousRevision,
    currentRevision,
    httpCachePurged: true,
    redisKeysDeleted,
  };
}

/**
 * Zero-network local disk LQIP backfill for already-mirrored `blocks` and
 * `discovery_items` whose `blur_data_url` is still NULL after upgrading from
 * pre-Pass 65 Docker images. Reads existing local thumbnails/originals directly
 * from `MEDIA_ROOT` in bounded concurrent batches with zero Are.na API calls.
 */
export async function backfillLocalMediaBlurDataUrls(options?: {
  maxBlocks?: number;
  maxDiscovery?: number;
  batchSize?: number;
  concurrency?: number;
  generateLqipFn?: (relativePath: string) => Promise<string | null>;
}): Promise<LocalMediaLqipBackfillResult> {
  const maxBlocks = Math.max(0, options?.maxBlocks ?? DEFAULT_MAX_BLOCKS_PER_SWEEP);
  const maxDiscovery = Math.max(
    0,
    options?.maxDiscovery ?? DEFAULT_MAX_DISCOVERY_PER_SWEEP
  );
  const batchSize = Math.max(1, options?.batchSize ?? DEFAULT_LQIP_BATCH_SIZE);
  const concurrency = Math.max(1, options?.concurrency ?? DEFAULT_LQIP_CONCURRENCY);
  const generateLqip =
    options?.generateLqipFn ??
    ((relativePath: string) => generateBlurDataUrlFromMediaPath(relativePath));

  let blocksScanned = 0;
  let blocksBackfilled = 0;
  let blockCursorId: string | null = null;

  while (blocksScanned < maxBlocks) {
    const limit = Math.min(batchSize, maxBlocks - blocksScanned);
    const baseWhere = and(
      isNull(blocks.blurDataUrl),
      or(isNotNull(blocks.thumbFilePath), isNotNull(blocks.localFilePath))
    );
    const whereClause: SQL | undefined = blockCursorId
      ? and(baseWhere, gt(blocks.id, blockCursorId))
      : baseWhere;

    const batch = await db
      .select({
        id: blocks.id,
        thumbFilePath: blocks.thumbFilePath,
        localFilePath: blocks.localFilePath,
      })
      .from(blocks)
      .where(whereClause)
      .orderBy(asc(blocks.id))
      .limit(limit);

    if (batch.length === 0) break;

    blocksScanned += batch.length;
    blockCursorId = batch[batch.length - 1]!.id;

    await runBoundedQueue(batch, concurrency, async (row) => {
      const candidates = [row.thumbFilePath, row.localFilePath].filter(
        isLocalRelativeMediaPath
      );
      if (candidates.length === 0) return;

      for (const candidate of candidates) {
        const lqip = await generateLqip(candidate);
        if (lqip) {
          await db
            .update(blocks)
            .set({ blurDataUrl: lqip })
            .where(eq(blocks.id, row.id));
          blocksBackfilled += 1;
          return;
        }
      }
    });

    if (batch.length < limit) break;
  }

  let discoveryScanned = 0;
  let discoveryBackfilled = 0;
  let discCursorId: string | null = null;

  while (discoveryScanned < maxDiscovery) {
    const limit = Math.min(batchSize, maxDiscovery - discoveryScanned);
    const baseWhere = and(
      isNull(discoveryItems.blurDataUrl),
      isNotNull(discoveryItems.thumbPath)
    );
    const whereClause: SQL | undefined = discCursorId
      ? and(baseWhere, gt(discoveryItems.id, discCursorId))
      : baseWhere;

    const batch = await db
      .select({
        id: discoveryItems.id,
        thumbPath: discoveryItems.thumbPath,
      })
      .from(discoveryItems)
      .where(whereClause)
      .orderBy(asc(discoveryItems.id))
      .limit(limit);

    if (batch.length === 0) break;

    discoveryScanned += batch.length;
    discCursorId = batch[batch.length - 1]!.id;

    await runBoundedQueue(batch, concurrency, async (row) => {
      if (!isLocalRelativeMediaPath(row.thumbPath)) return;
      const lqip = await generateLqip(row.thumbPath);
      if (lqip) {
        await db
          .update(discoveryItems)
          .set({ blurDataUrl: lqip })
          .where(eq(discoveryItems.id, row.id));
        discoveryBackfilled += 1;
      }
    });

    if (batch.length < limit) break;
  }

  return {
    blocksScanned,
    blocksBackfilled,
    discoveryScanned,
    discoveryBackfilled,
  };
}

/**
 * Full zero-network vault upgrade backfill executed automatically on worker boot
 * and on demand from Settings -> Account & Are.na:
 * 1. Detects container build upgrades and purges stale Redis/PostgreSQL HTTP caches.
 * 2. Backfills missing `blur_data_url` previews from existing local media on disk.
 * 3. Sweeps deterministic block repairs across the full vault beyond 400 rows.
 */
export async function runVaultUpgradeBackfill(options?: {
  forceCachePurge?: boolean;
  maxBlocks?: number;
  maxDiscovery?: number;
}): Promise<VaultUpgradeBackfillResult> {
  const cacheResult = await purgeStaleHttpCachesOnUpgrade({
    force: options?.forceCachePurge === true,
  });

  const lqipResult = await backfillLocalMediaBlurDataUrls({
    maxBlocks: options?.maxBlocks,
    maxDiscovery: options?.maxDiscovery,
  });

  const repairResult = await repairDatabaseBlocks({
    deterministicOnly: true,
    maxWebEnrich: 0,
  });

  return {
    buildRevision: cacheResult.currentRevision,
    upgraded: cacheResult.upgraded,
    previousRevision: cacheResult.previousRevision,
    httpCachePurged: cacheResult.httpCachePurged,
    redisKeysDeleted: cacheResult.redisKeysDeleted,
    blocksLqipBackfilled: lqipResult.blocksBackfilled,
    discoveryLqipBackfilled: lqipResult.discoveryBackfilled,
    blocksDeterministicallyRepaired: repairResult.deterministicFixed,
    blocksRepairScanned: repairResult.scanned,
  };
}
