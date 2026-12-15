import type { BlockSummary, FeedGroupItem } from "@/lib/types";
import type { ChannelVisibility } from "@/lib/tokens";

export interface RawFeedConnectionRow {
  connectionId: string;
  connectedAt: string;
  actorUsername: string;
  actorFullName: string | null;
  channelId: string;
  channelSlug: string;
  channelTitle: string;
  channelVisibility: ChannelVisibility;
  channelOwnerUsername: string;
  channelBlockCount: number;
  channelArenaId: number | null;
  channelIsOwn?: boolean;
  block: BlockSummary;
}

const GROUP_WINDOW_MS = 6 * 60 * 60 * 1000;
const MAX_PREVIEW_BLOCKS_PER_GROUP = 8;

/**
 * Groups reverse-chronological connection rows into Are.na-style activity clusters
 * ("Connected N blocks to [Channel]") when consecutive rows target the same channel
 * within a 6-hour window.
 */
export function groupFeedEntries(
  rows: readonly RawFeedConnectionRow[],
  maxGroups = 24
): FeedGroupItem[] {
  const groups: FeedGroupItem[] = [];

  for (const row of rows) {
    const rowTime = new Date(row.connectedAt).getTime();
    const last = groups[groups.length - 1];

    const canMerge =
      Boolean(last) &&
      last.channel.id === row.channelId &&
      last.actorUsername === row.actorUsername &&
      Math.abs(new Date(last.latestConnectedAt).getTime() - rowTime) <=
        GROUP_WINDOW_MS;

    if (canMerge && last) {
      last.connectedCount += 1;
      if (last.blocks.length < MAX_PREVIEW_BLOCKS_PER_GROUP) {
        if (!last.blocks.some((b) => b.id === row.block.id)) {
          last.blocks.push(row.block);
        }
      }
      continue;
    }

    if (groups.length >= maxGroups) {
      break;
    }

    groups.push({
      id: `${row.channelId}:${row.connectionId}`,
      actorUsername: row.actorUsername,
      actorFullName: row.actorFullName,
      latestConnectedAt: row.connectedAt,
      connectedCount: 1,
      channel: {
        id: row.channelId,
        slug: row.channelSlug,
        title: row.channelTitle,
        visibility: row.channelVisibility,
        ownerUsername: row.channelOwnerUsername,
        blockCount: row.channelBlockCount,
        arenaChannelId: row.channelArenaId,
        isOwnChannel: row.channelIsOwn,
      },
      blocks: [row.block],
    });
  }

  return groups;
}

export type SmartBlockClassification =
  | { kind: "empty" }
  | { kind: "url"; url: string }
  | { kind: "text"; contentMd: string };

/**
 * Auto-detects whether raw pasted/typed input in the smart first-tile AddBlockCard
 * is a single http(s) URL or a Markdown text note.
 */
export function classifySmartBlockInput(raw: string): SmartBlockClassification {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { kind: "empty" };
  }

  // Single-line, whitespace-free http(s) URL -> scrape as URL/Link/Image/Media
  if (!/\s/.test(trimmed) && /^https?:\/\/.+/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.hostname.includes(".")
      ) {
        return { kind: "url", url: parsed.toString() };
      }
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.hostname
      ) {
        return { kind: "url", url: parsed.toString() };
      }
    } catch {
      // Fall through to text note
    }
  }

  return { kind: "text", contentMd: trimmed };
}
