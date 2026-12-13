import type {
  ArenaActivityActor,
  ArenaFeedActivityItem,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
  FeedGroupItem,
} from "@/lib/types";

export const ARENA_ACTIVITY_GROUP_WINDOW_MS = 30 * 60 * 1000;

export interface ArenaActivityGroup {
  id: string;
  primaryActivityId: number;
  kind: string;
  actionLabel: string;
  actor: ArenaActivityActor;
  targetChannel: BridgeRemoteChannelPreview | null;
  parentChannel: BridgeRemoteChannelPreview | null;
  latestCreatedAt: string;
  earliestCreatedAt: string;
  connectedCount: number;
  blocks: BridgeRemoteBlockPreview[];
  activities: ArenaFeedActivityItem[];
  commentBody: string | null;
  subjectLabel: string | null;
  arenaUrl: string | null;
}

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
      arenaGroup: ArenaActivityGroup;
      /** Leading activity in this group (retained for backwards compatibility). */
      arenaActivity: ArenaFeedActivityItem;
    };

function parseTimestampMs(iso: string): number {
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function normalizeSlug(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/**
 * Collapses consecutive live Are.na activities by the same `actor.slug`
 * targeting the same `targetChannel.slug` within a 30-minute window into a
 * single `ArenaActivityGroup` with deduplicated `blocks[]`, `connectedCount`,
 * `actor`, `targetChannel`, and `latestCreatedAt`.
 *
 * Ungrouped single-block or channel/comment actions become single-item groups.
 * Pure client-safe helper with zero server-only imports.
 */
export function groupArenaActivities(
  activities: readonly ArenaFeedActivityItem[],
  windowMs: number = ARENA_ACTIVITY_GROUP_WINDOW_MS
): ArenaActivityGroup[] {
  const groups: ArenaActivityGroup[] = [];

  for (const activity of activities) {
    const activityMs = parseTimestampMs(activity.createdAt);
    const last = groups[groups.length - 1];

    const sameActor =
      Boolean(last) &&
      normalizeSlug(last.actor.slug) !== "" &&
      normalizeSlug(last.actor.slug) === normalizeSlug(activity.actor.slug);

    const sameTargetChannel =
      Boolean(last?.targetChannel && activity.targetChannel) &&
      normalizeSlug(last!.targetChannel!.slug) !== "" &&
      normalizeSlug(last!.targetChannel!.slug) ===
        normalizeSlug(activity.targetChannel!.slug) &&
      normalizeSlug(last!.targetChannel!.ownerSlug) ===
        normalizeSlug(activity.targetChannel!.ownerSlug);

    const isMergeableKind =
      Boolean(last) &&
      !last.commentBody &&
      !activity.commentBody &&
      last.actionLabel === activity.actionLabel;

    const anchorMs = last ? parseTimestampMs(last.latestCreatedAt) : 0;
    const withinWindow =
      Boolean(last) && Math.abs(anchorMs - activityMs) <= windowMs;

    if (last && sameActor && sameTargetChannel && isMergeableKind && withinWindow) {
      last.connectedCount += 1;
      last.activities.push(activity);

      if (
        activity.block &&
        !last.blocks.some((b) => b.arenaBlockId === activity.block!.arenaBlockId)
      ) {
        last.blocks.push(activity.block);
      }

      if (activityMs > parseTimestampMs(last.latestCreatedAt)) {
        last.latestCreatedAt = activity.createdAt;
      }
      if (activityMs < parseTimestampMs(last.earliestCreatedAt)) {
        last.earliestCreatedAt = activity.createdAt;
      }
      continue;
    }

    groups.push({
      id: String(activity.id),
      primaryActivityId: activity.id,
      kind: activity.kind,
      actionLabel: activity.actionLabel,
      actor: activity.actor,
      targetChannel: activity.targetChannel,
      parentChannel: activity.parentChannel,
      latestCreatedAt: activity.createdAt,
      earliestCreatedAt: activity.createdAt,
      connectedCount: 1,
      blocks: activity.block ? [activity.block] : [],
      activities: [activity],
      commentBody: activity.commentBody,
      subjectLabel: activity.subjectLabel,
      arenaUrl: activity.arenaUrl,
    });
  }

  return groups;
}

/**
 * Merges local reverse-chronological channel activity groups and grouped live
 * Are.na feed activities into a single chronological timeline (newest first).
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
      entries.push({
        source: "local",
        sortTimeMs: parseTimestampMs(group.latestConnectedAt),
        key: `local:${group.id}`,
        localGroup: group,
      });
    }
  }

  if (filter === "all" || filter === "arena") {
    const groupedArena = groupArenaActivities(arenaActivities);
    for (const arenaGroup of groupedArena) {
      entries.push({
        source: "arena",
        sortTimeMs: parseTimestampMs(arenaGroup.latestCreatedAt),
        key: `arena:${arenaGroup.id}`,
        arenaGroup,
        arenaActivity: arenaGroup.activities[0],
      });
    }
  }

  entries.sort((a, b) => b.sortTimeMs - a.sortTimeMs);
  return entries;
}
