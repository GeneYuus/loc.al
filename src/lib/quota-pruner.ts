import path from "node:path";
import { ArenaApiError, ArenaNotFoundError, type Block as ArenaBlock } from "@aredotna/sdk";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  arenaCredentials,
  arenaHttpCache,
  blocks,
  channels,
  connections,
  pruneAuditLog,
  userPreferences,
  users,
} from "@/db/schema";
import { buildArenaBlockUrl } from "@/lib/arena-bridge-parser";
import { resolveArenaTokenForUser } from "@/lib/arena-credentials";
import {
  createArenaV3Client,
  type ArenaV3Client,
} from "@/lib/arena-v3-client";
import {
  computeNextScheduledRunAt,
  DEFAULT_PRUNE_INTERVAL_MINUTES,
} from "@/lib/autopilot";
import { ssrfSafeFetch } from "@/lib/scraper";
import {
  readMediaFile,
  storeMediaBuffer,
  verifyMediaFileSha256,
} from "@/lib/storage";
import {
  mapLocalVisibilityToArena,
  type SyncBaselineSnapshot,
} from "@/lib/sync-engine";
import type {
  ArenaTokenScope,
  BlockType,
  BridgeJobProgress,
  BridgeSyncMode,
  PruneAuditLogEntry,
  PruneCandidateItem,
  PruneDryRunResponse,
  PruneRunResponse,
  PruneSkipReason,
  QuotaSummaryResponse,
  RestoreArchivedConnectionResponse,
} from "@/lib/types";

if (typeof window !== "undefined") {
  throw new Error("quota-pruner must never be imported in client code.");
}

export const DEFAULT_ONLINE_BLOCK_CAP = 200;
export const DEFAULT_PRUNE_HIGH_WATER = 185;
export const DEFAULT_PRUNE_LOW_WATER = 160;

const MAX_IMAGE_MIRROR_BYTES = 50 * 1024 * 1024;
const MAX_ATTACHMENT_MIRROR_BYTES = 50 * 1024 * 1024;

export interface PruneCandidateRecord {
  connectionId: string;
  blockId: string;
  blockAuthorId?: string;
  channelId: string;
  channelOwnerId?: string;
  channelSlug: string;
  channelTitle: string;
  channelBridgeSyncMode: BridgeSyncMode;
  channelProtectFromPrune: boolean;
  ownerUsername: string;
  blockTitle: string | null;
  blockType: BlockType;
  blockContentMd: string | null;
  blockHasContentMd?: boolean;
  blockSourceUrl: string | null;
  blockLocalFilePath: string | null;
  blockLocalVerifiedSha256: string | null;
  blockArenaBlockId: number | null;
  blockArenaSnapshotJson: Record<string, unknown> | null;
  blockHasArenaSnapshot?: boolean;
  blockProtectFromPrune: boolean;
  connectionArenaConnectionId: number | null;
  connectionIsPinned: boolean;
  connectionProtectFromPrune: boolean;
  connectionLocalVerifiedSha256: string | null;
  connectedAt: Date;
  /**
   * True when this block is connected to ANY channel or connection (including
   * peer connections on other channels) that is pinned or marked protect_from_prune.
   */
  blockHasShieldedOrPinnedPeer: boolean;
}

export interface SafetyGateEvaluation {
  eligible: boolean;
  skipReason: PruneSkipReason | null;
  skipMessage: string | null;
  verifiedSha256: string | null;
  mediaRequired: boolean;
}

export function requiresLocalMediaVerification(blockType: BlockType): boolean {
  return blockType === "Image" || blockType === "Attachment";
}

function hasValidArenaSnapshot(
  snapshot: Record<string, unknown> | null | undefined
): boolean {
  return Boolean(
    snapshot &&
      typeof snapshot === "object" &&
      !Array.isArray(snapshot) &&
      Object.keys(snapshot).length > 0
  );
}

function hasPersistedBlockMetadata(record: PruneCandidateRecord): boolean {
  return Boolean(
    record.blockTitle !== null ||
      record.blockHasContentMd ||
      record.blockContentMd !== null ||
      record.blockSourceUrl !== null ||
      record.blockLocalFilePath !== null ||
      record.blockArenaBlockId !== null
  );
}

/**
 * Pure 4-check Hard Safety Gate for online block-space auto-pruning.
 * NEVER authorizes `DELETE /v3/connections/{id}` unless ALL 4 checks pass:
 * 1. `auto_prune_enabled = true` (when enforced) AND `arena_credentials.scope = 'write'`.
 * 2. Block metadata, `arena_snapshot_json`, and local connection with `arena_connection_id` exist in PostgreSQL.
 * 3. If `Image` or `Attachment`, `local_file_path` exists under `MEDIA_ROOT` AND live disk SHA-256 matches `local_verified_sha256`.
 * 4. Neither the block, the connection (`is_pinned = false`), the parent channel, nor any peer channel/connection for the same block has `protect_from_prune = true` or `is_pinned = true`.
 */
export function evaluatePruneSafetyGate(params: {
  candidate: PruneCandidateRecord;
  autoPruneEnabled: boolean;
  tokenScope: ArenaTokenScope | null | undefined;
  liveDiskSha256: string | null;
  enforceAutoPruneEnabled?: boolean;
  expectedAuthorId?: string;
}): SafetyGateEvaluation {
  const {
    candidate,
    autoPruneEnabled,
    tokenScope,
    liveDiskSha256,
    expectedAuthorId,
  } = params;
  const enforceAutoPrune = params.enforceAutoPruneEnabled ?? true;
  const mediaRequired = requiresLocalMediaVerification(candidate.blockType);

  // Check 0: Never count or auto-prune blocks authored by another user or inside another user's mirrored channel
  if (
    expectedAuthorId &&
    ((candidate.blockAuthorId && candidate.blockAuthorId !== expectedAuthorId) ||
      (candidate.channelOwnerId && candidate.channelOwnerId !== expectedAuthorId))
  ) {
    return {
      eligible: false,
      skipReason: "not_authored_by_user",
      skipMessage:
        "External mirrored block or channel belongs to another user and does not count against your online block cap.",
      verifiedSha256: null,
      mediaRequired,
    };
  }

  // Check 1: Account auto-prune flag + write scope
  if (enforceAutoPrune && !autoPruneEnabled) {
    return {
      eligible: false,
      skipReason: "auto_prune_disabled",
      skipMessage: "Auto-prune is disabled in your Sync & Quota preferences.",
      verifiedSha256: null,
      mediaRequired,
    };
  }

  if (tokenScope !== "write") {
    return {
      eligible: false,
      skipReason: "read_only_token",
      skipMessage: "Write-scoped Are.na token is required to remove online connections.",
      verifiedSha256: null,
      mediaRequired,
    };
  }

  // Check 4 (Shield & Pin Guards evaluated early so users always see why protected items are safe)
  if (candidate.connectionIsPinned) {
    return {
      eligible: false,
      skipReason: "pinned_connection",
      skipMessage: "Pinned connection is permanently excluded from auto-pruning.",
      verifiedSha256: null,
      mediaRequired,
    };
  }

  if (candidate.blockProtectFromPrune) {
    return {
      eligible: false,
      skipReason: "shielded_block",
      skipMessage: "Block is shielded from auto-pruning.",
      verifiedSha256: null,
      mediaRequired,
    };
  }

  if (candidate.connectionProtectFromPrune) {
    return {
      eligible: false,
      skipReason: "shielded_connection",
      skipMessage: "Connection is shielded from auto-pruning.",
      verifiedSha256: null,
      mediaRequired,
    };
  }

  if (candidate.channelProtectFromPrune) {
    return {
      eligible: false,
      skipReason: "shielded_channel",
      skipMessage: "Parent channel is shielded from auto-pruning.",
      verifiedSha256: null,
      mediaRequired,
    };
  }

  if (candidate.blockHasShieldedOrPinnedPeer) {
    return {
      eligible: false,
      skipReason: "multi_channel_shielded",
      skipMessage:
        "Block is connected to another shielded or pinned channel; skipped for safety.",
      verifiedSha256: null,
      mediaRequired,
    };
  }

  // Check 2: PostgreSQL archive completeness
  if (candidate.connectionArenaConnectionId === null) {
    return {
      eligible: false,
      skipReason: "missing_arena_connection_id",
      skipMessage: "Connection has no remote Are.na connection ID.",
      verifiedSha256: null,
      mediaRequired,
    };
  }

  const hasSnapshot =
    candidate.blockHasArenaSnapshot !== undefined
      ? candidate.blockHasArenaSnapshot
      : hasValidArenaSnapshot(candidate.blockArenaSnapshotJson);

  if (!hasPersistedBlockMetadata(candidate) || !hasSnapshot) {
    return {
      eligible: false,
      skipReason: "missing_metadata_or_snapshot",
      skipMessage:
        "Block metadata or Are.na snapshot JSON is incomplete in PostgreSQL.",
      verifiedSha256: null,
      mediaRequired,
    };
  }

  // Check 3: Live disk SHA-256 verification for Image / Attachment blocks
  const storedSha =
    candidate.blockLocalVerifiedSha256?.trim().toLowerCase() ||
    candidate.connectionLocalVerifiedSha256?.trim().toLowerCase() ||
    null;

  if (mediaRequired) {
    if (!candidate.blockLocalFilePath || !liveDiskSha256) {
      return {
        eligible: false,
        skipReason: "missing_media_file",
        skipMessage:
          "Local /data/media file is missing or unreadable; refusing to prune online copy.",
        verifiedSha256: null,
        mediaRequired,
      };
    }

    const normalizedLive = liveDiskSha256.trim().toLowerCase();
    if (!storedSha || normalizedLive !== storedSha) {
      return {
        eligible: false,
        skipReason: "sha256_mismatch",
        skipMessage:
          "Live disk SHA-256 does not match verified archive checksum; refusing to prune.",
        verifiedSha256: null,
        mediaRequired,
      };
    }

    return {
      eligible: true,
      skipReason: null,
      skipMessage: null,
      verifiedSha256: normalizedLive,
      mediaRequired,
    };
  }

  return {
    eligible: true,
    skipReason: null,
    skipMessage: null,
    verifiedSha256: storedSha ?? liveDiskSha256?.trim().toLowerCase() ?? null,
    mediaRequired,
  };
}

export function computeTargetPruneCount(params: {
  effectiveOnlineCount: number;
  pruneHighWater: number;
  pruneLowWater: number;
}): { overHighWater: boolean; targetPruneCount: number } {
  const safeHigh = Math.max(1, params.pruneHighWater);
  const safeLow = Math.max(0, Math.min(params.pruneLowWater, safeHigh - 1));
  const overHighWater = params.effectiveOnlineCount >= safeHigh;
  const targetPruneCount = overHighWater
    ? Math.max(0, params.effectiveOnlineCount - safeLow)
    : 0;
  return { overHighWater, targetPruneCount };
}

export interface AutoPruneExecutorDeps {
  autoPruneEnabled: boolean;
  tokenScope: ArenaTokenScope | null | undefined;
  activeOnlineCount: number;
  pruneHighWater: number;
  pruneLowWater: number;
  expectedAuthorId?: string;
  candidatesOrderedOldestFirst: PruneCandidateRecord[];
  verifyDiskSha256: (relativePath: string | null) => Promise<string | null>;
  mirrorMissingMedia?: (
    candidate: PruneCandidateRecord
  ) => Promise<{ localFilePath: string; localVerifiedSha256: string } | null>;
  deleteRemoteConnection: (arenaConnectionId: number) => Promise<void>;
  recordPrunedConnection: (input: {
    candidate: PruneCandidateRecord;
    verifiedSha256: string | null;
    onlineCountBefore: number;
    onlineCountAfter: number;
  }) => Promise<{ auditLogId: string }>;
  onProgress?: (progress: BridgeJobProgress) => Promise<void> | void;
}

/**
 * Pure, dependency-injected auto-pruner executor used both in production and in
 * unit tests to verify every safety gate without requiring external services.
 */
export async function executeAutoPrunePlan(
  deps: AutoPruneExecutorDeps
): Promise<PruneRunResponse> {
  const {
    autoPruneEnabled,
    tokenScope,
    activeOnlineCount,
    pruneHighWater,
    pruneLowWater,
    candidatesOrderedOldestFirst,
  } = deps;

  if (!autoPruneEnabled) {
    return {
      executed: false,
      prunedCount: 0,
      skippedCount: 0,
      onlineCountBefore: activeOnlineCount,
      onlineCountAfter: activeOnlineCount,
      prunedItems: [],
      skippedItems: [],
      notice: "Auto-prune is disabled in your Sync & Quota preferences.",
    };
  }

  if (tokenScope !== "write") {
    return {
      executed: false,
      prunedCount: 0,
      skippedCount: 0,
      onlineCountBefore: activeOnlineCount,
      onlineCountAfter: activeOnlineCount,
      prunedItems: [],
      skippedItems: [],
      notice:
        "A write-scoped Are.na token is required before auto-pruning online connections.",
    };
  }

  const { overHighWater, targetPruneCount } = computeTargetPruneCount({
    effectiveOnlineCount: activeOnlineCount,
    pruneHighWater,
    pruneLowWater,
  });

  if (!overHighWater || targetPruneCount <= 0) {
    return {
      executed: true,
      prunedCount: 0,
      skippedCount: 0,
      onlineCountBefore: activeOnlineCount,
      onlineCountAfter: activeOnlineCount,
      prunedItems: [],
      skippedItems: [],
      notice: `Active online count (${activeOnlineCount}) is below the high-water threshold (${pruneHighWater}). No connections pruned.`,
    };
  }

  let currentOnlineCount = activeOnlineCount;
  const prunedItems: PruneRunResponse["prunedItems"] = [];
  const skippedItems: PruneRunResponse["skippedItems"] = [];
  const prunedBlockIdsInPass = new Set<string>();

  for (const rawCandidate of candidatesOrderedOldestFirst) {
    if (prunedItems.length >= targetPruneCount || currentOnlineCount <= pruneLowWater) {
      break;
    }

    // Multi-channel rule: prune only the oldest eligible connection per block in a pass
    if (prunedBlockIdsInPass.has(rawCandidate.blockId)) {
      continue;
    }

    let candidate: PruneCandidateRecord = rawCandidate;

    // Fast pre-check on non-media gates (author, pin, shield, snapshot, connection ID)
    const preCheck = evaluatePruneSafetyGate({
      candidate,
      autoPruneEnabled,
      tokenScope,
      liveDiskSha256: requiresLocalMediaVerification(candidate.blockType)
        ? candidate.blockLocalVerifiedSha256 ?? "pending-live-check"
        : null,
      enforceAutoPruneEnabled: true,
      expectedAuthorId: deps.expectedAuthorId,
    });

    if (
      !preCheck.eligible &&
      preCheck.skipReason !== "missing_media_file" &&
      preCheck.skipReason !== "sha256_mismatch"
    ) {
      skippedItems.push({
        connectionId: candidate.connectionId,
        blockId: candidate.blockId,
        reason: preCheck.skipReason!,
        message: preCheck.skipMessage ?? "Skipped by safety gate.",
      });
      continue;
    }

    // Live disk SHA-256 verification (and mirror-before-prune if media is missing locally)
    let liveDiskSha256: string | null = null;
    if (requiresLocalMediaVerification(candidate.blockType)) {
      liveDiskSha256 = await deps.verifyDiskSha256(candidate.blockLocalFilePath);

      const storedSha =
        candidate.blockLocalVerifiedSha256?.trim().toLowerCase() ||
        candidate.connectionLocalVerifiedSha256?.trim().toLowerCase() ||
        null;

      const needsMirrorFirst =
        !candidate.blockLocalFilePath ||
        !liveDiskSha256 ||
        !storedSha;

      if (needsMirrorFirst && deps.mirrorMissingMedia) {
        const mirrored = await deps.mirrorMissingMedia(candidate).catch(() => null);
        if (mirrored) {
          candidate = {
            ...candidate,
            blockLocalFilePath: mirrored.localFilePath,
            blockLocalVerifiedSha256: mirrored.localVerifiedSha256,
            connectionLocalVerifiedSha256: mirrored.localVerifiedSha256,
          };
          liveDiskSha256 = await deps.verifyDiskSha256(
            candidate.blockLocalFilePath
          );
        }
      }
    }

    const finalCheck = evaluatePruneSafetyGate({
      candidate,
      autoPruneEnabled,
      tokenScope,
      liveDiskSha256,
      enforceAutoPruneEnabled: true,
      expectedAuthorId: deps.expectedAuthorId,
    });

    if (!finalCheck.eligible || candidate.connectionArenaConnectionId === null) {
      skippedItems.push({
        connectionId: candidate.connectionId,
        blockId: candidate.blockId,
        reason: finalCheck.skipReason ?? "missing_arena_connection_id",
        message: finalCheck.skipMessage ?? "Refused by archive-first safety gate.",
      });
      continue;
    }

    // All 4 hard safety gates passed: execute rate-limited remote connection deletion
    await deps.deleteRemoteConnection(candidate.connectionArenaConnectionId);

    const countBefore = currentOnlineCount;
    const countAfter = Math.max(0, currentOnlineCount - 1);
    const { auditLogId } = await deps.recordPrunedConnection({
      candidate,
      verifiedSha256: finalCheck.verifiedSha256,
      onlineCountBefore: countBefore,
      onlineCountAfter: countAfter,
    });

    currentOnlineCount = countAfter;
    prunedBlockIdsInPass.add(candidate.blockId);

    prunedItems.push({
      auditLogId,
      connectionId: candidate.connectionId,
      blockId: candidate.blockId,
      channelId: candidate.channelId,
      blockTitle: candidate.blockTitle,
      channelTitle: candidate.channelTitle,
      arenaConnectionId: candidate.connectionArenaConnectionId,
      verifiedSha256: finalCheck.verifiedSha256,
    });

    await deps.onProgress?.({
      phase: "auto-pruning",
      processed: prunedItems.length,
      total: targetPruneCount,
      percent: Math.min(
        98,
        Math.round((prunedItems.length / Math.max(targetPruneCount, 1)) * 95)
      ),
      message: `Pruned ${prunedItems.length} of ${targetPruneCount} oldest online connections (all local files preserved)…`,
    });
  }

  return {
    executed: true,
    prunedCount: prunedItems.length,
    skippedCount: skippedItems.length,
    onlineCountBefore: activeOnlineCount,
    onlineCountAfter: currentOnlineCount,
    prunedItems,
    skippedItems,
    notice:
      prunedItems.length > 0
        ? `Pruned ${prunedItems.length} oldest online ${prunedItems.length === 1 ? "connection" : "connections"} (${activeOnlineCount} → ${currentOnlineCount}). All blocks and /data/media files remain permanently archived locally.`
        : skippedItems.length > 0
          ? `No eligible connections could be pruned (${skippedItems.length} oldest items were shielded, pinned, or failed local media verification).`
          : "No eligible online connections required pruning.",
  };
}

function extractRemoteMediaCandidateFromSnapshot(
  blockType: BlockType,
  snapshot: Record<string, unknown> | null | undefined
): { url: string; filename?: string } | null {
  if (!snapshot || typeof snapshot !== "object") return null;

  if (blockType === "Image") {
    const img = snapshot.image as Record<string, unknown> | undefined;
    if (img && typeof img === "object") {
      const original = img.original as Record<string, unknown> | undefined;
      const large = img.large as Record<string, unknown> | undefined;
      const url =
        (typeof img.src === "string" && img.src) ||
        (original && typeof original.url === "string" && original.url) ||
        (large && typeof large.src === "string" && large.src) ||
        null;
      if (url) {
        return {
          url,
          filename:
            typeof img.filename === "string" ? img.filename : undefined,
        };
      }
    }
  }

  if (blockType === "Attachment") {
    const att = snapshot.attachment as Record<string, unknown> | undefined;
    if (att && typeof att === "object" && typeof att.url === "string") {
      return {
        url: att.url,
        filename: typeof att.filename === "string" ? att.filename : undefined,
      };
    }
  }

  return null;
}

async function mirrorMissingMediaForCandidate(
  candidate: PruneCandidateRecord,
  client: ArenaV3Client
): Promise<{ localFilePath: string; localVerifiedSha256: string } | null> {
  if (!requiresLocalMediaVerification(candidate.blockType)) {
    return null;
  }

  let snapshot = candidate.blockArenaSnapshotJson;
  if (!snapshot && candidate.blockHasArenaSnapshot) {
    const [row] = await db
      .select({ arenaSnapshotJson: blocks.arenaSnapshotJson })
      .from(blocks)
      .where(eq(blocks.id, candidate.blockId))
      .limit(1);
    snapshot = row?.arenaSnapshotJson ?? null;
  }

  let remoteSource = extractRemoteMediaCandidateFromSnapshot(
    candidate.blockType,
    snapshot
  );

  // If snapshot lacks a fresh URL, fetch the live block from Are.na first
  if (!remoteSource && candidate.blockArenaBlockId) {
    try {
      const freshBlock = await client.blocks.get(candidate.blockArenaBlockId);
      const freshRecord = freshBlock as unknown as Record<string, unknown>;
      remoteSource = extractRemoteMediaCandidateFromSnapshot(
        candidate.blockType,
        freshRecord
      );
    } catch {
      return null;
    }
  }

  if (!remoteSource?.url) {
    return null;
  }

  const maxBytes =
    candidate.blockType === "Attachment"
      ? MAX_ATTACHMENT_MIRROR_BYTES
      : MAX_IMAGE_MIRROR_BYTES;

  const { body } = await ssrfSafeFetch(remoteSource.url, {
    maxBytes,
    timeoutMs: 15_000,
  });

  const stored = await storeMediaBuffer(body, {
    originalFilename: remoteSource.filename,
  });

  const verifiedSha = await verifyMediaFileSha256(stored.localFilePath);
  if (!verifiedSha || verifiedSha !== stored.sha256) {
    return null;
  }

  await db
    .update(blocks)
    .set({
      localFilePath: stored.localFilePath,
      thumbFilePath: stored.thumbFilePath,
      mimeType: stored.mimeType,
      fileSizeBytes: stored.fileSizeBytes,
      width: stored.width,
      height: stored.height,
      localVerifiedSha256: verifiedSha,
    })
    .where(eq(blocks.id, candidate.blockId));

  await db
    .update(connections)
    .set({
      localVerifiedSha256: verifiedSha,
    })
    .where(eq(connections.blockId, candidate.blockId));

  return {
    localFilePath: stored.localFilePath,
    localVerifiedSha256: verifiedSha,
  };
}

const REMOTE_COUNT_CACHE_TTL_MS = 90_000;

function remoteCountCacheKey(userId: string): string {
  return `quota:remote_me_block_count:${userId}`;
}

async function readCachedRemoteOnlineBlockCount(
  userId: string
): Promise<number | null> {
  try {
    const [row] = await db
      .select({
        bodyJson: arenaHttpCache.bodyJson,
        expiresAt: arenaHttpCache.expiresAt,
      })
      .from(arenaHttpCache)
      .where(eq(arenaHttpCache.cacheKey, remoteCountCacheKey(userId)))
      .limit(1);
    if (row && row.expiresAt.getTime() > Date.now()) {
      const count = (row.bodyJson as { count?: unknown } | null)?.count;
      if (typeof count === "number" && Number.isFinite(count)) {
        return count;
      }
    }
  } catch {
    // Cache read errors are non-fatal
  }
  return null;
}

async function writeCachedRemoteOnlineBlockCount(
  userId: string,
  count: number
): Promise<void> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + REMOTE_COUNT_CACHE_TTL_MS);
  try {
    await db
      .insert(arenaHttpCache)
      .values({
        cacheKey: remoteCountCacheKey(userId),
        etag: null,
        statusCode: 200,
        bodyJson: { count },
        expiresAt,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: arenaHttpCache.cacheKey,
        set: {
          bodyJson: { count },
          expiresAt,
          updatedAt: now,
        },
      });
  } catch {
    // Cache write errors are non-fatal
  }
}

async function fetchRemoteOnlineBlockCount(
  client: ArenaV3Client,
  userId?: string,
  options?: { skipCache?: boolean }
): Promise<number | null> {
  if (!client.isAuthenticated) return null;

  if (userId && !options?.skipCache) {
    const cached = await readCachedRemoteOnlineBlockCount(userId);
    if (cached !== null) {
      return cached;
    }
  }

  let resolvedCount: number | null = null;
  try {
    const me = await client.me.get();
    const rawCounts = me.counts as Record<string, unknown> | undefined;
    if (rawCounts) {
      if (typeof rawCounts.blocks === "number" && Number.isFinite(rawCounts.blocks)) {
        resolvedCount = rawCounts.blocks;
      } else if (
        typeof rawCounts.total_blocks === "number" &&
        Number.isFinite(rawCounts.total_blocks)
      ) {
        resolvedCount = rawCounts.total_blocks;
      }
    }

    // Fallback: lightweight ETag-cached count probe via GET /v3/users/{id}/contents?type=Block&per=1
    if (resolvedCount === null && typeof me.id === "number") {
      const probe = await client.users.contents(me.id, {
        type: "Block",
        per: 1,
        page: 1,
      });
      if (
        typeof probe.meta?.total_count === "number" &&
        Number.isFinite(probe.meta.total_count)
      ) {
        resolvedCount = probe.meta.total_count;
      }
    }
  } catch {
    // Offline or Are.na unreachable — fall back cleanly to local count
  }

  if (resolvedCount !== null && userId && !options?.skipCache) {
    await writeCachedRemoteOnlineBlockCount(userId, resolvedCount);
  }
  return resolvedCount;
}

interface LoadedQuotaContext {
  userId: string;
  username: string;
  connected: boolean;
  tokenScope: ArenaTokenScope | null;
  autoPruneEnabled: boolean;
  onlineBlockCap: number;
  pruneHighWater: number;
  pruneLowWater: number;
  pruneIntervalMinutes: number;
  lastAutoPruneAt: string | null;
  activeOnlineLocalCount: number;
  externalSyncedBlockCount: number;
  remoteMeBlockCount: number | null;
  effectiveOnlineCount: number;
  candidatesOrderedOldestFirst: PruneCandidateRecord[];
  client: ArenaV3Client;
}

async function loadUserQuotaContext(
  userId: string,
  options?: {
    clientOverride?: ArenaV3Client;
    skipRemoteCountProbe?: boolean;
  }
): Promise<LoadedQuotaContext> {
  const [
    userRows,
    prefRows,
    credRows,
    resolved,
    activeRows,
    externalCountRows,
  ] = await Promise.all([
    db
      .select({ id: users.id, username: users.username })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1),
    db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .limit(1),
    db
      .select({
        scope: arenaCredentials.scope,
        arenaUserId: arenaCredentials.arenaUserId,
      })
      .from(arenaCredentials)
      .where(eq(arenaCredentials.userId, userId))
      .limit(1),
    options?.clientOverride
      ? Promise.resolve(null)
      : resolveArenaTokenForUser(userId),
    // Query active online synced connections STRICTLY for blocks authored by `userId`
    // inside `userId`'s own synced channels (pull_mirror + bidirectional).
    // Omits heavy `content_md` and `arena_snapshot_json` payloads from the hot scan.
    db
      .select({
        connectionId: connections.id,
        blockId: blocks.id,
        blockAuthorId: blocks.authorId,
        channelId: channels.id,
        channelOwnerId: channels.ownerId,
        channelSlug: channels.slug,
        channelTitle: channels.title,
        channelBridgeSyncMode: channels.bridgeSyncMode,
        channelProtectFromPrune: channels.protectFromPrune,
        blockTitle: blocks.title,
        blockType: blocks.type,
        blockHasContentMd: sql<boolean>`${blocks.contentMd} IS NOT NULL`,
        blockSourceUrl: blocks.sourceUrl,
        blockLocalFilePath: blocks.localFilePath,
        blockLocalVerifiedSha256: blocks.localVerifiedSha256,
        blockArenaBlockId: blocks.arenaBlockId,
        blockHasArenaSnapshot: sql<boolean>`${blocks.arenaSnapshotJson} IS NOT NULL AND ${blocks.arenaSnapshotJson}::text <> '{}' AND ${blocks.arenaSnapshotJson}::text <> 'null'`,
        blockProtectFromPrune: blocks.protectFromPrune,
        connectionArenaConnectionId: connections.arenaConnectionId,
        connectionIsPinned: connections.isPinned,
        connectionProtectFromPrune: connections.protectFromPrune,
        connectionLocalVerifiedSha256: connections.localVerifiedSha256,
        connectedAt: connections.connectedAt,
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .where(
        and(
          eq(channels.ownerId, userId),
          eq(blocks.authorId, userId),
          ne(channels.bridgeSyncMode, "none"),
          isNotNull(connections.arenaConnectionId),
          isNull(connections.onlinePrunedAt),
          ne(connections.syncState, "archived_local_only"),
          ne(blocks.type, "Channel")
        )
      )
      .orderBy(asc(connections.connectedAt), asc(connections.id)),
    // Count distinct external synced blocks (authored by other users) in SQL
    db
      .select({
        count: sql<number>`count(distinct ${blocks.id})::int`,
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .where(
        and(
          ne(blocks.authorId, userId),
          ne(channels.bridgeSyncMode, "none"),
          isNull(connections.onlinePrunedAt),
          ne(connections.syncState, "archived_local_only"),
          ne(blocks.type, "Channel")
        )
      ),
  ]);

  const userRow = userRows[0];
  const prefRow = prefRows[0];
  const credRow = credRows[0];
  const client =
    options?.clientOverride ??
    createArenaV3Client({ resolved: resolved ?? undefined, mode: "interactive" });

  const autoPruneEnabled = Boolean(prefRow?.autoPruneEnabled ?? false);
  const onlineBlockCap = prefRow?.onlineBlockCap ?? DEFAULT_ONLINE_BLOCK_CAP;
  const pruneHighWater = prefRow?.pruneHighWater ?? DEFAULT_PRUNE_HIGH_WATER;
  const pruneLowWater = prefRow?.pruneLowWater ?? DEFAULT_PRUNE_LOW_WATER;
  const pruneIntervalMinutes =
    prefRow?.pruneIntervalMinutes ?? DEFAULT_PRUNE_INTERVAL_MINUTES;
  const lastAutoPruneAt = prefRow?.lastAutoPruneAt
    ? prefRow.lastAutoPruneAt.toISOString()
    : null;
  const externalSyncedBlockCount = Number(externalCountRows[0]?.count ?? 0);

  // Build peer-shield lookup so multi-channel blocks touching ANY shielded/pinned
  // channel or connection across the user's account are strictly excluded.
  const blockIds = Array.from(new Set(activeRows.map((r) => r.blockId)));
  const shieldedOrPinnedBlockIds = new Set<string>();

  const [peerRows, remoteMeBlockCount] = await Promise.all([
    blockIds.length > 0
      ? db
          .select({
            blockId: connections.blockId,
            isPinned: connections.isPinned,
            connProtect: connections.protectFromPrune,
            chanProtect: channels.protectFromPrune,
          })
          .from(connections)
          .innerJoin(channels, eq(connections.channelId, channels.id))
          .where(
            and(
              eq(channels.ownerId, userId),
              inArray(connections.blockId, blockIds),
              isNull(connections.onlinePrunedAt),
              ne(connections.syncState, "archived_local_only")
            )
          )
      : Promise.resolve([]),
    !credRow
      ? Promise.resolve(null)
      : options?.skipRemoteCountProbe
        ? readCachedRemoteOnlineBlockCount(userId)
        : fetchRemoteOnlineBlockCount(client, userId, {
            skipCache: Boolean(options?.clientOverride),
          }),
  ]);

  for (const peer of peerRows) {
    if (peer.isPinned || peer.connProtect || peer.chanProtect) {
      shieldedOrPinnedBlockIds.add(peer.blockId);
    }
  }

  const username = userRow?.username ?? "local";
  const candidatesOrderedOldestFirst: PruneCandidateRecord[] = activeRows.map(
    (r) => ({
      ...r,
      blockContentMd: null,
      blockArenaSnapshotJson: null,
      ownerUsername: username,
      blockHasShieldedOrPinnedPeer:
        !r.connectionIsPinned &&
        !r.connectionProtectFromPrune &&
        !r.channelProtectFromPrune &&
        shieldedOrPinnedBlockIds.has(r.blockId),
    })
  );

  // Count distinct authored blocks (a block connected to 3 channels counts as 1 block, not 3)
  const activeOnlineLocalCount = blockIds.length;

  const effectiveOnlineCount =
    remoteMeBlockCount !== null
      ? Math.max(activeOnlineLocalCount, remoteMeBlockCount)
      : activeOnlineLocalCount;

  return {
    userId,
    username,
    connected: Boolean(credRow),
    tokenScope: credRow?.scope ?? null,
    autoPruneEnabled,
    onlineBlockCap,
    pruneHighWater,
    pruneLowWater,
    pruneIntervalMinutes,
    lastAutoPruneAt,
    activeOnlineLocalCount,
    externalSyncedBlockCount,
    remoteMeBlockCount,
    effectiveOnlineCount,
    candidatesOrderedOldestFirst,
    client,
  };
}

function toCandidateItem(
  candidate: PruneCandidateRecord,
  evalResult: SafetyGateEvaluation
): PruneCandidateItem {
  return {
    connectionId: candidate.connectionId,
    blockId: candidate.blockId,
    channelId: candidate.channelId,
    channelSlug: candidate.channelSlug,
    channelTitle: candidate.channelTitle,
    ownerUsername: candidate.ownerUsername,
    blockTitle: candidate.blockTitle,
    blockType: candidate.blockType,
    arenaBlockId: candidate.blockArenaBlockId,
    arenaConnectionId: candidate.connectionArenaConnectionId,
    connectedAt: candidate.connectedAt.toISOString(),
    localFilePath: candidate.blockLocalFilePath,
    verifiedSha256: evalResult.verifiedSha256 ?? candidate.blockLocalVerifiedSha256,
    mediaRequired: evalResult.mediaRequired,
    eligible: evalResult.eligible,
    skipReason: evalResult.skipReason,
    skipMessage: evalResult.skipMessage,
  };
}

async function loadPruneAuditEntries(
  userId: string,
  ownerUsername: string,
  limit = 50
): Promise<PruneAuditLogEntry[]> {
  const rows = await db
    .select({
      id: pruneAuditLog.id,
      userId: pruneAuditLog.userId,
      blockId: pruneAuditLog.blockId,
      channelId: pruneAuditLog.channelId,
      arenaBlockId: pruneAuditLog.arenaBlockId,
      arenaConnectionId: pruneAuditLog.arenaConnectionId,
      verifiedSha256: pruneAuditLog.verifiedSha256,
      onlineCountBefore: pruneAuditLog.onlineCountBefore,
      onlineCountAfter: pruneAuditLog.onlineCountAfter,
      prunedAt: pruneAuditLog.prunedAt,
      restoredAt: pruneAuditLog.restoredAt,
      channelSlug: channels.slug,
      channelTitle: channels.title,
      blockTitle: blocks.title,
      blockType: blocks.type,
      connectionId: connections.id,
    })
    .from(pruneAuditLog)
    .innerJoin(channels, eq(pruneAuditLog.channelId, channels.id))
    .innerJoin(blocks, eq(pruneAuditLog.blockId, blocks.id))
    .leftJoin(
      connections,
      and(
        eq(connections.blockId, pruneAuditLog.blockId),
        eq(connections.channelId, pruneAuditLog.channelId)
      )
    )
    .where(eq(pruneAuditLog.userId, userId))
    .orderBy(desc(pruneAuditLog.prunedAt))
    .limit(limit);

  return rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    blockId: row.blockId,
    channelId: row.channelId,
    connectionId: row.connectionId ?? null,
    channelSlug: row.channelSlug,
    channelTitle: row.channelTitle,
    ownerUsername,
    blockTitle: row.blockTitle,
    blockType: row.blockType,
    arenaBlockId: row.arenaBlockId,
    arenaConnectionId: row.arenaConnectionId,
    verifiedSha256: row.verifiedSha256,
    onlineCountBefore: row.onlineCountBefore,
    onlineCountAfter: row.onlineCountAfter,
    prunedAt: row.prunedAt.toISOString(),
    restoredAt: row.restoredAt ? row.restoredAt.toISOString() : null,
  }));
}

async function verifyMediaPathsWithConcurrency(
  paths: Array<string | null>,
  concurrency = 4
): Promise<Map<string, string | null>> {
  const uniquePaths = Array.from(
    new Set(paths.filter((p): p is string => Boolean(p)))
  );
  const results = new Map<string, string | null>();
  if (uniquePaths.length === 0) return results;

  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, uniquePaths.length) },
    async () => {
      while (cursor < uniquePaths.length) {
        const current = uniquePaths[cursor++];
        const sha = await verifyMediaFileSha256(current);
        results.set(current, sha);
      }
    }
  );
  await Promise.all(workers);
  return results;
}

/**
 * Computes the complete Quota & Auto-Pruner overview for `GET /api/sync/quota`.
 * Relies on persisted `local_verified_sha256` for fast read-only preview (no serial disk hashing);
 * full live disk SHA-256 verification runs during `dry-run` and `execute`.
 */
export async function getQuotaSummaryForUser(
  userId: string,
  options?: { clientOverride?: ArenaV3Client; skipRemoteCountProbe?: boolean }
): Promise<QuotaSummaryResponse> {
  const ctx = await loadUserQuotaContext(userId, options);
  const [rateLimit, auditLog] = await Promise.all([
    ctx.client.getRateLimitTelemetry(),
    loadPruneAuditEntries(userId, ctx.username, 50),
  ]);
  const { overHighWater, targetPruneCount } = computeTargetPruneCount({
    effectiveOnlineCount: ctx.effectiveOnlineCount,
    pruneHighWater: ctx.pruneHighWater,
    pruneLowWater: ctx.pruneLowWater,
  });

  const nextEligibleQueue: PruneCandidateItem[] = [];
  let skippedProtectedCount = 0;
  const seenBlockIds = new Set<string>();

  for (const candidate of ctx.candidatesOrderedOldestFirst) {
    if (seenBlockIds.has(candidate.blockId)) continue;

    // Fast read-only preview relies on persisted local_verified_sha256 without blocking disk SHA-256 loops
    const previewSha = requiresLocalMediaVerification(candidate.blockType)
      ? candidate.blockLocalFilePath
        ? (candidate.blockLocalVerifiedSha256 ?? candidate.connectionLocalVerifiedSha256)
        : null
      : null;

    const evaluation = evaluatePruneSafetyGate({
      candidate,
      autoPruneEnabled: true,
      tokenScope: "write",
      liveDiskSha256: previewSha,
      enforceAutoPruneEnabled: false,
      expectedAuthorId: userId,
    });

    if (evaluation.eligible) {
      seenBlockIds.add(candidate.blockId);
      if (nextEligibleQueue.length < 15) {
        nextEligibleQueue.push(toCandidateItem(candidate, evaluation));
      }
    } else if (
      evaluation.skipReason === "pinned_connection" ||
      evaluation.skipReason === "shielded_block" ||
      evaluation.skipReason === "shielded_connection" ||
      evaluation.skipReason === "shielded_channel" ||
      evaluation.skipReason === "multi_channel_shielded"
    ) {
      skippedProtectedCount += 1;
    }
  }

  return {
    connected: ctx.connected,
    writeEnabled: ctx.tokenScope === "write",
    autoPruneEnabled: ctx.autoPruneEnabled,
    onlineBlockCap: ctx.onlineBlockCap,
    pruneHighWater: ctx.pruneHighWater,
    pruneLowWater: ctx.pruneLowWater,
    activeOnlineLocalCount: ctx.activeOnlineLocalCount,
    externalSyncedBlockCount: ctx.externalSyncedBlockCount,
    remoteMeBlockCount: ctx.remoteMeBlockCount,
    effectiveOnlineCount: ctx.effectiveOnlineCount,
    overHighWater,
    targetPruneCount,
    skippedProtectedCount,
    rateLimit,
    nextEligibleQueue,
    auditLog,
    pruneIntervalMinutes: ctx.pruneIntervalMinutes,
    lastAutoPruneAt: ctx.lastAutoPruneAt,
    nextAutoPruneAt:
      ctx.connected && ctx.autoPruneEnabled && ctx.tokenScope === "write"
        ? computeNextScheduledRunAt(ctx.pruneIntervalMinutes, ctx.lastAutoPruneAt)
        : null,
  };
}

/**
 * Evaluates the exact list of oldest connections that would be pruned without
 * making any write calls to Are.na (`POST /api/sync/prune/dry-run`).
 */
export async function runPruneDryRunForUser(
  userId: string,
  options?: { clientOverride?: ArenaV3Client; skipRemoteCountProbe?: boolean }
): Promise<PruneDryRunResponse> {
  const ctx = await loadUserQuotaContext(userId, options);
  const { overHighWater, targetPruneCount } = computeTargetPruneCount({
    effectiveOnlineCount: ctx.effectiveOnlineCount,
    pruneHighWater: ctx.pruneHighWater,
    pruneLowWater: ctx.pruneLowWater,
  });

  const eligibleToPrune: PruneCandidateItem[] = [];
  const skippedCandidates: PruneCandidateItem[] = [];
  const seenBlockIds = new Set<string>();

  // When below high-water mark, still preview up to 25 oldest skipped candidates
  const desiredCount = overHighWater ? targetPruneCount : 0;

  // Pre-verify disk SHA-256 with bounded concurrency (4) for candidate batch
  const previewWindowSize = overHighWater
    ? Math.max(desiredCount * 2, 40)
    : 30;
  const mediaPathsToVerify = ctx.candidatesOrderedOldestFirst
    .slice(0, previewWindowSize)
    .filter((c) => requiresLocalMediaVerification(c.blockType))
    .map((c) => c.blockLocalFilePath);
  const shaCache = await verifyMediaPathsWithConcurrency(mediaPathsToVerify, 4);

  for (const candidate of ctx.candidatesOrderedOldestFirst) {
    if (overHighWater && eligibleToPrune.length >= desiredCount) {
      break;
    }
    if (!overHighWater && skippedCandidates.length >= 25) {
      break;
    }
    if (seenBlockIds.has(candidate.blockId)) {
      continue;
    }

    let liveDiskSha: string | null = null;
    if (requiresLocalMediaVerification(candidate.blockType)) {
      if (candidate.blockLocalFilePath) {
        if (shaCache.has(candidate.blockLocalFilePath)) {
          liveDiskSha = shaCache.get(candidate.blockLocalFilePath) ?? null;
        } else {
          liveDiskSha = await verifyMediaFileSha256(candidate.blockLocalFilePath);
          shaCache.set(candidate.blockLocalFilePath, liveDiskSha);
        }
      }
    }

    const evaluation = evaluatePruneSafetyGate({
      candidate,
      autoPruneEnabled: true,
      tokenScope: "write",
      liveDiskSha256: liveDiskSha,
      enforceAutoPruneEnabled: false,
      expectedAuthorId: userId,
    });

    if (evaluation.eligible) {
      seenBlockIds.add(candidate.blockId);
      if (overHighWater) {
        eligibleToPrune.push(toCandidateItem(candidate, evaluation));
      }
    } else {
      skippedCandidates.push(toCandidateItem(candidate, evaluation));
    }
  }

  let blockedReason: string | null = null;
  if (!ctx.connected) {
    blockedReason = "Connect an Are.na account in Setup before pruning.";
  } else if (ctx.tokenScope !== "write") {
    blockedReason =
      "Write-scoped Are.na token required. Your current token is read-only.";
  } else if (!ctx.autoPruneEnabled) {
    blockedReason =
      "Enable Auto-Prune in your Quota settings above before confirming prune execution.";
  } else if (!overHighWater) {
    blockedReason = `Active online count (${ctx.effectiveOnlineCount}) is below your high-water trigger (${ctx.pruneHighWater}). Lower the high-water threshold or wait until more blocks sync.`;
  } else if (eligibleToPrune.length === 0) {
    blockedReason =
      "No oldest connections passed all 4 safety gates (items are shielded, pinned, or missing verified local media).";
  }

  const canExecute = blockedReason === null && eligibleToPrune.length > 0;
  const projectedCountAfterPrune = Math.max(
    0,
    ctx.effectiveOnlineCount - eligibleToPrune.length
  );

  return {
    activeOnlineLocalCount: ctx.activeOnlineLocalCount,
    remoteMeBlockCount: ctx.remoteMeBlockCount,
    effectiveOnlineCount: ctx.effectiveOnlineCount,
    onlineBlockCap: ctx.onlineBlockCap,
    pruneHighWater: ctx.pruneHighWater,
    pruneLowWater: ctx.pruneLowWater,
    targetPruneCount,
    projectedCountAfterPrune,
    canExecute,
    blockedReason,
    eligibleToPrune,
    skippedCandidates,
  };
}

/**
 * Executes the archive-first auto-pruner for a user against PostgreSQL, `/data/media`,
 * and Are.na v3 (`DELETE /v3/connections/{id}`).
 */
export async function runAutoPruneForUser(params: {
  userId: string;
  clientOverride?: ArenaV3Client;
  skipRemoteCountProbe?: boolean;
  onProgress?: (progress: BridgeJobProgress) => Promise<void> | void;
}): Promise<PruneRunResponse> {
  const ctx = await loadUserQuotaContext(params.userId, {
    clientOverride: params.clientOverride,
    skipRemoteCountProbe: params.skipRemoteCountProbe,
  });

  return executeAutoPrunePlan({
    autoPruneEnabled: ctx.autoPruneEnabled,
    tokenScope: ctx.tokenScope,
    activeOnlineCount: ctx.effectiveOnlineCount,
    pruneHighWater: ctx.pruneHighWater,
    pruneLowWater: ctx.pruneLowWater,
    expectedAuthorId: params.userId,
    candidatesOrderedOldestFirst: ctx.candidatesOrderedOldestFirst,
    verifyDiskSha256: (relativePath) => verifyMediaFileSha256(relativePath),
    mirrorMissingMedia: (candidate) =>
      mirrorMissingMediaForCandidate(candidate, ctx.client),
    deleteRemoteConnection: async (arenaConnectionId) => {
      try {
        await ctx.client.connections.delete(arenaConnectionId);
      } catch (error) {
        // If Are.na already removed this connection (HTTP 404), proceed to archive locally
        const isNotFound =
          error instanceof ArenaNotFoundError ||
          (error instanceof ArenaApiError && error.status === 404);
        if (!isNotFound) {
          throw error;
        }
      }
    },
    recordPrunedConnection: async ({
      candidate,
      verifiedSha256,
      onlineCountBefore,
      onlineCountAfter,
    }) => {
      const now = new Date();

      // 1. Mark local connection archived_local_only (NEVER delete local rows or media!)
      await db
        .update(connections)
        .set({
          onlinePrunedAt: now,
          syncState: "archived_local_only",
          arenaConnectionId: null,
          ...(verifiedSha256 ? { localVerifiedSha256: verifiedSha256 } : {}),
        })
        .where(eq(connections.id, candidate.connectionId));

      // 2. If block has no remaining active online connections, mark block archived_local_only too
      const remainingActive = await db
        .select({ id: connections.id })
        .from(connections)
        .where(
          and(
            eq(connections.blockId, candidate.blockId),
            isNotNull(connections.arenaConnectionId),
            isNull(connections.onlinePrunedAt),
            ne(connections.syncState, "archived_local_only")
          )
        )
        .limit(1);

      if (remainingActive.length === 0) {
        await db
          .update(blocks)
          .set({
            onlinePrunedAt: now,
            syncState: "archived_local_only",
            ...(verifiedSha256 ? { localVerifiedSha256: verifiedSha256 } : {}),
          })
          .where(eq(blocks.id, candidate.blockId));
      }

      // 3. Insert immutable audit entry
      const [inserted] = await db
        .insert(pruneAuditLog)
        .values({
          userId: params.userId,
          blockId: candidate.blockId,
          channelId: candidate.channelId,
          arenaBlockId: candidate.blockArenaBlockId,
          arenaConnectionId: candidate.connectionArenaConnectionId,
          verifiedSha256,
          onlineCountBefore,
          onlineCountAfter,
          prunedAt: now,
          restoredAt: null,
        })
        .returning({ id: pruneAuditLog.id });

      return { auditLogId: inserted.id };
    },
    onProgress: params.onProgress,
  });
}

/**
 * Re-pushes an `archived_local_only` block/connection back to its Are.na channel
 * (uploading local `/data/media` bytes via presigned S3 if needed), sets
 * `protect_from_prune = true` on both block & connection so it won't be immediately
 * re-pruned, and stamps `restored_at` on the matching `prune_audit_log` rows.
 */
export async function restoreArchivedConnectionToArena(params: {
  userId: string;
  connectionId: string;
  clientOverride?: ArenaV3Client;
}): Promise<RestoreArchivedConnectionResponse> {
  const [cred] = await db
    .select({ scope: arenaCredentials.scope })
    .from(arenaCredentials)
    .where(eq(arenaCredentials.userId, params.userId))
    .limit(1);

  if (!cred || cred.scope !== "write") {
    throw new Error(
      "A write-scoped Are.na token is required to restore archived blocks back to Are.na."
    );
  }

  const [row] = await db
    .select({
      connection: connections,
      channel: channels,
      block: blocks,
    })
    .from(connections)
    .innerJoin(channels, eq(connections.channelId, channels.id))
    .innerJoin(blocks, eq(connections.blockId, blocks.id))
    .where(eq(connections.id, params.connectionId))
    .limit(1);

  if (!row) {
    throw new Error("Archived connection not found.");
  }

  if (row.channel.ownerId !== params.userId) {
    throw new Error("You do not have permission to restore this connection.");
  }

  const resolved = await resolveArenaTokenForUser(params.userId);
  const client =
    params.clientOverride ?? createArenaV3Client({ resolved });

  // Ensure the target channel exists remotely on Are.na
  let targetArenaChannelId = row.channel.arenaChannelId;
  if (!targetArenaChannelId) {
    const createdChannel = await client.channels.create({
      title: row.channel.title,
      visibility: mapLocalVisibilityToArena(row.channel.visibility),
      ...(row.channel.descriptionMd
        ? { description: row.channel.descriptionMd }
        : {}),
    });
    targetArenaChannelId = createdChannel.id;
    await db
      .update(channels)
      .set({
        arenaChannelId: createdChannel.id,
        arenaSlug: createdChannel.slug,
        lastSyncedAt: new Date(),
      })
      .where(eq(channels.id, row.channel.id));
  }

  const { block, connection, channel } = row;
  let restoredArenaBlockId = block.arenaBlockId;
  let restoredArenaConnectionId: number | null = null;
  let remoteUpdatedAt: string | null = null;
  let reuploadedViaMedia = false;

  // Attempt lightweight reconnect first if block still exists on Are.na
  if (restoredArenaBlockId) {
    try {
      const connRes = await client.connections.create({
        connectable_id: restoredArenaBlockId,
        connectable_type: "Block",
        channel_ids: [targetArenaChannelId],
        silent: true,
      });
      restoredArenaConnectionId = connRes.data?.[0]?.id ?? null;
    } catch (error) {
      const isGone =
        error instanceof ArenaNotFoundError ||
        (error instanceof ArenaApiError &&
          (error.status === 404 || error.status === 410 || error.status === 422));
      if (!isGone) {
        throw error;
      }
      // Remote block was garbage-collected after all connections were pruned; re-create it below
      restoredArenaBlockId = null;
    }
  }

  if (!restoredArenaBlockId) {
    let createdRemote: ArenaBlock | null = null;

    if (
      block.localFilePath &&
      (block.type === "Image" || block.type === "Attachment")
    ) {
      const fileBuffer = await readMediaFile(block.localFilePath);
      const filename =
        (block.title && /\.[a-z0-9]{1,8}$/i.test(block.title)
          ? block.title
          : path.basename(block.localFilePath)) || "upload.bin";
      const contentType = block.mimeType || "application/octet-stream";

      createdRemote = await client.uploadFileToArena({
        filename,
        contentType,
        data: new Uint8Array(fileBuffer),
        channels: [{ id: targetArenaChannelId }],
        ...(block.title ? { title: block.title } : {}),
        ...(block.descriptionMd ? { description: block.descriptionMd } : {}),
        ...(block.altText ? { altText: block.altText } : {}),
        silent: true,
      });
      reuploadedViaMedia = true;
    } else if (
      block.sourceUrl &&
      (block.type === "Link" || block.type === "Media")
    ) {
      createdRemote = await client.blocks.create({
        value: block.sourceUrl,
        ...(block.title ? { title: block.title } : {}),
        ...(block.descriptionMd ? { description: block.descriptionMd } : {}),
        original_source_url: block.sourceUrl,
        channels: [{ id: targetArenaChannelId }],
        silent: true,
      });
    } else {
      const textValue = (
        block.contentMd ||
        block.descriptionMd ||
        block.title ||
        ""
      ).trim();
      if (!textValue) {
        throw new Error(
          "This archived block has no file, URL, or text content to restore."
        );
      }
      createdRemote = await client.blocks.create({
        value: textValue,
        ...(block.title ? { title: block.title } : {}),
        ...(block.descriptionMd ? { description: block.descriptionMd } : {}),
        channels: [{ id: targetArenaChannelId }],
        silent: true,
      });
    }

    restoredArenaBlockId = createdRemote.id;
    restoredArenaConnectionId = createdRemote.connection?.id ?? null;
    remoteUpdatedAt = createdRemote.updated_at ?? null;
  }

  const now = new Date();
  const baseline: SyncBaselineSnapshot = {
    title: block.title,
    descriptionMd: block.descriptionMd,
    contentMd: block.contentMd,
    remoteUpdatedAt: remoteUpdatedAt ?? now.toISOString(),
  };

  await db
    .update(blocks)
    .set({
      arenaBlockId: restoredArenaBlockId,
      arenaSourceUrl: buildArenaBlockUrl(restoredArenaBlockId),
      syncState: "synced",
      onlinePrunedAt: null,
      protectFromPrune: true,
      arenaSnapshotJson: {
        ...(block.arenaSnapshotJson ?? {}),
        id: restoredArenaBlockId,
        updated_at: remoteUpdatedAt ?? now.toISOString(),
        syncBaseline: baseline,
      },
      updatedAt: now,
    })
    .where(eq(blocks.id, block.id));

  await db
    .update(connections)
    .set({
      arenaConnectionId: restoredArenaConnectionId,
      syncState: "synced",
      onlinePrunedAt: null,
      protectFromPrune: true,
    })
    .where(eq(connections.id, connection.id));

  // Stamp restored_at on any matching prune_audit_log rows for this block+channel
  await db
    .update(pruneAuditLog)
    .set({ restoredAt: now })
    .where(
      and(
        eq(pruneAuditLog.userId, params.userId),
        eq(pruneAuditLog.blockId, block.id),
        eq(pruneAuditLog.channelId, channel.id),
        isNull(pruneAuditLog.restoredAt)
      )
    );

  return {
    restored: true,
    connectionId: connection.id,
    blockId: block.id,
    channelId: channel.id,
    arenaBlockId: restoredArenaBlockId,
    arenaConnectionId: restoredArenaConnectionId,
    protectFromPrune: true,
    restoredAt: now.toISOString(),
    notice: reuploadedViaMedia
      ? "Re-uploaded local media to Are.na and shielded this block from auto-pruning."
      : "Restored block back onto Are.na and shielded it from auto-pruning.",
  };
}
