/**
 * Pure, worker-safe canonical Are.na timestamp helpers.
 *
 * Separates authentic Are.na chronology (`connectedAt`, `createdAt`, `updatedAt`)
 * from local vault mirror/ingestion time (`localAddedAt`) and ensures pull/mirror
 * sync never overwrites historical Are.na dates with the local sync clock.
 */

export function parseArenaTimestamp(
  value: string | Date | null | undefined
): Date | null {
  if (value == null) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms > 0 ? new Date(ms) : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms);
}

export function resolveCanonicalConnectionTime(params: {
  remoteConnectedAt?: string | Date | null;
  remoteBlockCreatedAt?: string | Date | null;
  remoteBlockUpdatedAt?: string | Date | null;
  existingConnectedAt?: Date | null;
  fallbackNow?: Date;
}): Date {
  return (
    parseArenaTimestamp(params.remoteConnectedAt) ??
    parseArenaTimestamp(params.remoteBlockCreatedAt) ??
    parseArenaTimestamp(params.remoteBlockUpdatedAt) ??
    parseArenaTimestamp(params.existingConnectedAt) ??
    params.fallbackNow ??
    new Date()
  );
}

export function resolveCanonicalBlockTimestamps(params: {
  remoteCreatedAt?: string | Date | null;
  remoteUpdatedAt?: string | Date | null;
  existingCreatedAt?: Date | null;
  existingUpdatedAt?: Date | null;
  fallbackNow?: Date;
}): { createdAt: Date; updatedAt: Date } {
  const fallback = params.fallbackNow ?? new Date();
  const remoteCreated = parseArenaTimestamp(params.remoteCreatedAt);
  const remoteUpdated = parseArenaTimestamp(params.remoteUpdatedAt);
  const existingCreated = parseArenaTimestamp(params.existingCreatedAt);
  const existingUpdated = parseArenaTimestamp(params.existingUpdatedAt);

  const createdAt =
    remoteCreated ?? existingCreated ?? remoteUpdated ?? fallback;
  const updatedAt =
    remoteUpdated ?? remoteCreated ?? existingUpdated ?? fallback;

  return { createdAt, updatedAt };
}

export function resolveCanonicalChannelTimestamps(params: {
  remoteCreatedAt?: string | Date | null;
  remoteUpdatedAt?: string | Date | null;
  existingCreatedAt?: Date | null;
  existingUpdatedAt?: Date | null;
  fallbackNow?: Date;
}): { createdAt: Date; updatedAt: Date } {
  // Identical strict precedence; never clamps updatedAt upward to Date.now().
  return resolveCanonicalBlockTimestamps(params);
}

/**
 * Window (2 minutes) used to detect connections whose stored `connectedAt`
 * was accidentally stamped with the channel's sync clock (`lastSyncedAt`).
 */
export const SYNC_STAMP_REPAIR_WINDOW_MS = 2 * 60 * 1000;

export function isLikelySyncStampedTimestamp(
  candidate: string | Date | null | undefined,
  referenceSyncTime: string | Date | null | undefined,
  windowMs: number = SYNC_STAMP_REPAIR_WINDOW_MS
): boolean {
  const c = parseArenaTimestamp(candidate);
  const r = parseArenaTimestamp(referenceSyncTime);
  if (!c || !r) return false;
  return Math.abs(c.getTime() - r.getTime()) <= windowMs;
}
