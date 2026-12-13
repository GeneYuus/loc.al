import type { ArenaFeedActivityItem, FeedGroupItem } from "@/lib/types";

export type UnifiedFeedEntry =
  | {
      source: "local";
      sortTimeMs: number;
      key: string;
      localGroup: FeedGroupItem;
    }
  | {
      source: "arena";
      sortTimeMs: number;
      key: string;
      arenaActivity: ArenaFeedActivityItem;
    };

/**
 * Merges local reverse-chronological channel activity groups and live Are.na
 * feed activities into a single chronological timeline (newest first).
 * Pure client-safe helper with zero server-only imports.
 */
export function mergeUnifiedFeedItems(
  localGroups: readonly FeedGroupItem[],
  arenaActivities: readonly ArenaFeedActivityItem[],
  filter: "all" | "local" | "arena" = "all"
): UnifiedFeedEntry[] {
  const entries: UnifiedFeedEntry[] = [];

  if (filter === "all" || filter === "local") {
    for (const group of localGroups) {
      const ts = new Date(group.latestConnectedAt).getTime();
      entries.push({
        source: "local",
        sortTimeMs: Number.isFinite(ts) ? ts : 0,
        key: `local:${group.id}`,
        localGroup: group,
      });
    }
  }

  if (filter === "all" || filter === "arena") {
    for (const activity of arenaActivities) {
      const ts = new Date(activity.createdAt).getTime();
      entries.push({
        source: "arena",
        sortTimeMs: Number.isFinite(ts) ? ts : 0,
        key: `arena:${activity.id}`,
        arenaActivity: activity,
      });
    }
  }

  entries.sort((a, b) => b.sortTimeMs - a.sortTimeMs);
  return entries;
}
