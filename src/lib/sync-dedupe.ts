/**
 * Worker-safe deduplication, single-flight lock key, and freshness helpers
 * ensuring `loc.al` never double-syncs an active run or re-fetches unchanged
 * Are.na channels, blocks, or verified local media assets.
 */

export const ACTIVE_SYNC_STALE_TTL_MS = 15 * 60 * 1000;

/**
 * Schema watermark indicating a channel's Are.na-synced connection positions
 * have been normalized to canonical ascending top-to-bottom visual order
 * (`localPosition = -remoteArenaPosition`).
 */
export const CANONICAL_POSITION_ORDER_VERSION = 2;

/**
 * Maps an Are.na v3 `connection.position` (where higher positive integers sit
 * visually at the TOP of a board and `1` sits at the bottom) into `loc.al`'s
 * canonical ascending `connections.position` order (where smaller numbers sit
 * visually at the TOP).
 *
 * - Positive Are.na positions `N` map to `-N` so `ORDER BY position ASC` renders
 *   exact Are.na top-to-bottom order (`-50, -49, ..., -1`) and new Are.na blocks
 *   (`51 -> -51`) prepend O(1) without shifting deeper pages.
 * - Already-negative positions are preserved idempotently.
 * - When `remotePosition` is missing/null, falls back to `fallbackVisualRank`
 *   (1-based visual index from a `position_desc` sweep).
 */
export function mapArenaPositionToLocalPosition(
  remotePosition: number | null | undefined,
  fallbackVisualRank: number
): number {
  if (typeof remotePosition === "number" && Number.isFinite(remotePosition)) {
    if (remotePosition > 0) {
      return -remotePosition;
    }
    return remotePosition;
  }
  return Number.isFinite(fallbackVisualRank) ? fallbackVisualRank : 0;
}

export function parseIsoTimestampMs(
  value: string | Date | null | undefined
): number {
  if (!value) return 0;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Returns true when an already-synced channel does not need its contents
 * paginated from the Are.na API again.
 */
export function isChannelSyncUpToDate(params: {
  remoteUpdatedAt: string | Date | null | undefined;
  localLastSyncedAt: string | Date | null | undefined;
  forceFull?: boolean;
  needsOwnerRepair?: boolean;
  needsTimestampRepair?: boolean;
  needsPositionRepair?: boolean;
  remoteBlockCount?: number | null;
  localBlockCount?: number | null;
}): boolean {
  if (
    params.forceFull ||
    params.needsOwnerRepair ||
    params.needsTimestampRepair ||
    params.needsPositionRepair
  ) {
    return false;
  }
  if (
    typeof params.remoteBlockCount === "number" &&
    Number.isFinite(params.remoteBlockCount) &&
    typeof params.localBlockCount === "number" &&
    Number.isFinite(params.localBlockCount) &&
    params.remoteBlockCount !== params.localBlockCount
  ) {
    return false;
  }
  const localMs = parseIsoTimestampMs(params.localLastSyncedAt);
  const remoteMs = parseIsoTimestampMs(params.remoteUpdatedAt);
  if (localMs <= 0 || remoteMs <= 0) {
    return false;
  }
  return remoteMs <= localMs;
}

/**
 * Returns true when an already-mirrored Are.na block does not need to be
 * re-fetched from Are.na or re-downloaded from `images.are.na`.
 */
export function isBlockSyncUpToDate(params: {
  remoteUpdatedAt?: string | Date | null;
  localSnapshotUpdatedAt?: string | Date | null;
  blockType: string;
  hasVerifiedLocalMedia: boolean;
  forceRefresh?: boolean;
  needsOwnerRepair?: boolean;
  needsMediaRepair?: boolean;
}): boolean {
  if (
    params.forceRefresh ||
    params.needsOwnerRepair ||
    params.needsMediaRepair
  ) {
    return false;
  }

  const requiresLocalMedia =
    params.blockType === "Image" || params.blockType === "Attachment";
  if (requiresLocalMedia && !params.hasVerifiedLocalMedia) {
    return false;
  }

  const remoteMs = parseIsoTimestampMs(params.remoteUpdatedAt);
  const localMs = parseIsoTimestampMs(params.localSnapshotUpdatedAt);

  // If caller did not pass a remote timestamp (e.g. direct mirror-by-ID without
  // refresh), an already-mirrored local block with verified media is reused directly.
  if (remoteMs <= 0) {
    return true;
  }
  if (localMs <= 0) {
    return false;
  }
  return remoteMs <= localMs;
}

/**
 * Returns true if a `queued` or `running` sync run is still within the active
 * staleness TTL and should block duplicate sync triggers. Runs older than the
 * TTL are treated as stale (e.g. after a container crash) so they self-heal.
 */
export function isActiveSyncRunFresh(
  startedAt: string | Date | null | undefined,
  now: Date = new Date(),
  ttlMs: number = ACTIVE_SYNC_STALE_TTL_MS
): boolean {
  const startedMs = parseIsoTimestampMs(startedAt);
  if (startedMs <= 0) return false;
  return now.getTime() - startedMs < ttlMs;
}

/**
 * Normalizes a channel URL, slug, or numeric ID into a stable BullMQ-safe key
 * so concurrent mirror triggers for the same channel coalesce cleanly.
 */
export function normalizeChannelSyncLockKey(channelInput: string): string {
  const trimmed = channelInput.trim().toLowerCase();
  const withoutProtocol = trimmed.replace(/^https?:\/\/(www\.)?are\.na\//, "");
  const withoutQuery = withoutProtocol.split(/[?#]/)[0] ?? "";
  const segments = withoutQuery.split("/").filter(Boolean);
  const canonical = segments.length > 0 ? segments[segments.length - 1] : trimmed;
  return canonical.replace(/[^a-z0-9_-]/g, "_").slice(0, 96) || "channel";
}

export function buildActiveUserSyncJobId(userId: string): string {
  return `active-sync-${userId}`;
}

export function buildChannelSyncJobId(channelInput: string): string {
  return `sync-channel-${normalizeChannelSyncLockKey(channelInput)}`;
}

/**
 * Normalizes an Are.na group URL, slug, or numeric ID into a stable BullMQ-safe key.
 */
export function normalizeGroupSyncLockKey(groupInput: string): string {
  const trimmed = groupInput.trim().toLowerCase();
  const withoutProtocol = trimmed
    .replace(/^https?:\/\/(www\.)?are\.na\/group\//, "")
    .replace(/^https?:\/\/(www\.)?are\.na\//, "");
  const withoutQuery = withoutProtocol.split(/[?#]/)[0] ?? "";
  const segments = withoutQuery.split("/").filter(Boolean);
  const canonical = segments.length > 0 ? segments[segments.length - 1] : trimmed;
  return canonical.replace(/[^a-z0-9_-]/g, "_").slice(0, 96) || "group";
}

export function buildGroupSyncJobId(
  userId: string,
  groupInput: string
): string {
  const safeUser = userId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "user";
  return `sync-group-${safeUser}-${normalizeGroupSyncLockKey(groupInput)}`;
}

export function buildBlockMirrorJobId(arenaBlockId: number): string {
  return `bridge-block-${Math.trunc(arenaBlockId)}`;
}
