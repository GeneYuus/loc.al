import type { RemoteArenaChannelRef } from "@/lib/types";

export interface LocalChannelKeyRef {
  slug: string;
  ownerUsername?: string | null;
  arenaChannelId?: number | null;
}

/**
 * Deduplicates remote Are.na channels against local channels using canonical
 * owner/slug keys (and arenaChannelId when available) so both API responses
 * and client components compute the exact same merged connection list & count.
 */
export function dedupeRemoteChannelsWithLocal<T extends RemoteArenaChannelRef>(
  localChannels: ReadonlyArray<LocalChannelKeyRef>,
  remoteChannels: ReadonlyArray<T> | null | undefined
): T[] {
  if (!remoteChannels || remoteChannels.length === 0) {
    return [];
  }

  const localArenaIds = new Set<number>();
  const localOwnerSlugKeys = new Set<string>();
  const localSlugsOnly = new Set<string>();

  for (const local of localChannels) {
    if (typeof local.arenaChannelId === "number") {
      localArenaIds.add(local.arenaChannelId);
    }
    const slugLower = local.slug.trim().toLowerCase();
    if (!slugLower) continue;
    localSlugsOnly.add(slugLower);
    const ownerLower = local.ownerUsername?.trim().toLowerCase();
    if (ownerLower) {
      localOwnerSlugKeys.add(`${ownerLower}/${slugLower}`);
    }
  }

  const seenRemoteIds = new Set<number>();
  const seenRemoteKeys = new Set<string>();
  const deduped: T[] = [];

  for (const remote of remoteChannels) {
    if (typeof remote.id === "number") {
      if (localArenaIds.has(remote.id) || seenRemoteIds.has(remote.id)) {
        continue;
      }
    }

    const slugLower = (remote.slug || "").trim().toLowerCase();
    const ownerLower = (remote.ownerUsername || "").trim().toLowerCase();
    const compositeKey = ownerLower
      ? `${ownerLower}/${slugLower}`
      : slugLower;

    if (ownerLower && slugLower && localOwnerSlugKeys.has(compositeKey)) {
      continue;
    }
    if (!ownerLower && slugLower && localSlugsOnly.has(slugLower)) {
      continue;
    }
    if (compositeKey && seenRemoteKeys.has(compositeKey)) {
      continue;
    }

    if (typeof remote.id === "number") {
      seenRemoteIds.add(remote.id);
    }
    if (compositeKey) {
      seenRemoteKeys.add(compositeKey);
    }
    deduped.push(remote);
  }

  return deduped;
}

/**
 * Computes a consistent connection count for a block across list views,
 * table rows, search results, discovery cards, and the BlockLightbox.
 */
export function computeCanonicalBlockConnectionCount(input: {
  localVisibleCount?: number | null;
  localChannels?: ReadonlyArray<LocalChannelKeyRef> | null;
  remoteChannels?: ReadonlyArray<RemoteArenaChannelRef> | null;
  remoteConnectionCount?: number | null;
}): number {
  const localVisible = Math.max(0, Math.floor(input.localVisibleCount ?? 0));
  const remoteCountHint = Math.max(
    0,
    Math.floor(input.remoteConnectionCount ?? 0)
  );

  if (input.localChannels && input.remoteChannels) {
    const dedupedRemote = dedupeRemoteChannelsWithLocal(
      input.localChannels,
      input.remoteChannels
    );
    return Math.max(
      input.localChannels.length + dedupedRemote.length,
      localVisible,
      remoteCountHint
    );
  }

  const remoteArrayLen = input.remoteChannels?.length ?? 0;
  return Math.max(localVisible, remoteArrayLen, remoteCountHint);
}

/**
 * Computes consistent channel counts for remote or merged-remote profiles:
 * - When filtered by visibility or local-only origin, reflects the filtered list length
 *   so remote profiles match local profile filter behavior.
 * - When unfiltered, reflects the authoritative Are.na channel total.
 */
export function computeProfileChannelCount(input: {
  remoteTotalCount: number;
  filteredCount: number;
  visibility?: string | null;
  origin?: string | null;
  isPureRemote?: boolean;
}): number {
  if (input.isPureRemote && input.origin === "local") {
    return 0;
  }
  const hasVisibilityFilter =
    input.visibility === "open" ||
    input.visibility === "closed" ||
    input.visibility === "private";
  if (hasVisibilityFilter) {
    return Math.max(0, input.filteredCount);
  }
  return Math.max(0, input.remoteTotalCount, input.filteredCount);
}

/**
 * Single authoritative precedence rule for Profile social counts across both
 * the Info column and the View filter rail.
 */
export function resolveSocialCount(
  liveOverride: number | null | undefined,
  profileCount: number | null | undefined
): number | undefined {
  if (typeof liveOverride === "number" && Number.isFinite(liveOverride)) {
    return Math.max(0, Math.floor(liveOverride));
  }
  if (typeof profileCount === "number" && Number.isFinite(profileCount)) {
    return Math.max(0, Math.floor(profileCount));
  }
  return undefined;
}

const MONTH_NAMES_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * Deterministic UTC-based date formatter ("Dec 23, 2026") that produces
 * identical output on server and client, preventing React hydration mismatches.
 */
export function formatStableDate(
  value: string | number | Date | null | undefined,
  variant: "full" | "monthDay" | "monthYear" = "full"
): string {
  if (value === null || value === undefined || value === "") return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const month = MONTH_NAMES_SHORT[date.getUTCMonth()];
  const day = date.getUTCDate();
  const year = date.getUTCFullYear();

  if (variant === "monthDay") {
    return `${month} ${day}`;
  }
  if (variant === "monthYear") {
    return `${month} ${year}`;
  }
  return `${month} ${day}, ${year}`;
}
