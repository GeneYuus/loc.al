import type { ArenaSyncFeedback } from "@/lib/types";

export type ArenaSyncToastListener = (feedback: ArenaSyncFeedback) => void;

const DEDUPE_WINDOW_MS = 400;

const listeners = new Set<ArenaSyncToastListener>();
const recentDedupeKeys = new Map<string, number>();

function isValidFeedback(
  value: unknown
): value is ArenaSyncFeedback {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  const validStatus =
    rec.status === "synced" ||
    rec.status === "queued" ||
    rec.status === "local_only" ||
    rec.status === "error";
  const validAction =
    rec.action === "connected" ||
    rec.action === "disconnected" ||
    rec.action === "created" ||
    rec.action === "updated";
  return validStatus && validAction;
}

function buildDedupeKey(feedback: ArenaSyncFeedback): string {
  return [
    feedback.status,
    feedback.action,
    feedback.channelTitle?.trim() ?? "",
    feedback.reason?.trim() ?? "",
  ].join("|");
}

function pruneExpiredDedupeKeys(now: number): void {
  if (recentDedupeKeys.size < 32) return;
  for (const [key, timestamp] of recentDedupeKeys.entries()) {
    if (now - timestamp > DEDUPE_WINDOW_MS * 2) {
      recentDedupeKeys.delete(key);
    }
  }
}

/**
 * Emits an Are.na sync feedback event to the root `SyncToastProvider`.
 * Safely ignores null/undefined payloads and deduplicates rapid identical
 * events within 400ms.
 */
export function emitArenaSyncToast(
  feedback?: ArenaSyncFeedback | null
): boolean {
  if (!isValidFeedback(feedback)) {
    return false;
  }

  const now = Date.now();
  const key = buildDedupeKey(feedback);
  const lastSeen = recentDedupeKeys.get(key);
  if (lastSeen !== undefined && now - lastSeen < DEDUPE_WINDOW_MS) {
    return false;
  }

  recentDedupeKeys.set(key, now);
  pruneExpiredDedupeKeys(now);

  for (const listener of listeners) {
    try {
      listener(feedback);
    } catch {
      // Isolate individual listener failures
    }
  }
  return true;
}

/**
 * Subscribes to Are.na sync feedback toast events. Returns an unsubscribe callback.
 */
export function subscribeArenaSyncToast(
  listener: ArenaSyncToastListener
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Resets internal deduplication timestamps (used in unit tests).
 */
export function resetArenaSyncToastBus(): void {
  recentDedupeKeys.clear();
}
