import type {
  BlockSummary,
  ChannelSummary,
  ConnectionWithBlock,
} from "@/lib/types";

const RESERVED_TOP_SEGMENTS = new Set([
  "api",
  "block",
  "bridge",
  "groups",
  "login",
  "notifications",
  "search",
  "settings",
  "setup",
  "tokens",
]);

const RESERVED_PROFILE_SUBROUTES = new Set(["following"]);

export interface ChannelRouteMatch {
  username: string;
  slug: string;
}

/**
 * Extracts `{ username, slug }` from a channel pathname (`/[username]/[slug]`),
 * returning `null` for non-channel routes (home, search, bridge, profile following, etc.).
 */
export function extractChannelRouteFromPathname(
  pathname: string | null | undefined
): ChannelRouteMatch | null {
  if (!pathname) return null;
  const cleanPath = pathname.split("?")[0]?.split("#")[0] ?? "";
  const segments = cleanPath.split("/").filter(Boolean);
  if (segments.length !== 2) return null;

  let rawUsername: string;
  let rawSlug: string;
  try {
    rawUsername = decodeURIComponent(segments[0]).trim();
    rawSlug = decodeURIComponent(segments[1]).trim();
  } catch {
    return null;
  }

  if (!rawUsername || !rawSlug) return null;
  if (RESERVED_TOP_SEGMENTS.has(rawUsername.toLowerCase())) return null;
  if (RESERVED_PROFILE_SUBROUTES.has(rawSlug.toLowerCase())) return null;

  return { username: rawUsername, slug: rawSlug };
}

/**
 * Matches the active pathname against the signed-in user's owned channels.
 * Never returns external mirrored Are.na channels (`isOwnChannel === false`).
 */
export function resolveCurrentOwnedChannel(
  pathname: string | null | undefined,
  channels: readonly ChannelSummary[]
): ChannelSummary | null {
  const match = extractChannelRouteFromPathname(pathname);
  if (!match) return null;

  const targetUser = match.username.toLowerCase();
  const targetSlug = match.slug.toLowerCase();

  return (
    channels.find(
      (ch) =>
        (ch.isOwnChannel !== false || ch.canAddBlocks === true) &&
        ch.ownerUsername.toLowerCase() === targetUser &&
        ch.slug.toLowerCase() === targetSlug
    ) ?? null
  );
}

/**
 * Filters channels strictly to writable channels (owned or collaborator-writable)
 * and pins the currently viewed channel (if any) to the top of the picker list.
 */
export function orderOwnedChannelsForPicker(
  channels: readonly ChannelSummary[],
  currentChannelId: string | null
): ChannelSummary[] {
  const ownChannels = channels.filter(
    (ch) => ch.isOwnChannel !== false || ch.canAddBlocks === true
  );
  if (!currentChannelId) return ownChannels;

  const current = ownChannels.find((ch) => ch.id === currentChannelId);
  if (!current) return ownChannels;

  return [current, ...ownChannels.filter((ch) => ch.id !== currentChannelId)];
}

export const BLOCK_CREATED_EVENT = "loc-al:block-created";

export interface BlockCreatedEventDetail {
  block: BlockSummary;
  connection: ConnectionWithBlock | null;
  channelIds: string[];
}

export function dispatchBlockCreatedEvent(detail: BlockCreatedEventDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<BlockCreatedEventDetail>(BLOCK_CREATED_EVENT, { detail })
  );
}

export function subscribeBlockCreatedEvent(
  handler: (detail: BlockCreatedEventDetail) => void
): () => void {
  if (typeof window === "undefined") {
    return () => undefined;
  }
  const listener = (event: Event) => {
    const custom = event as CustomEvent<BlockCreatedEventDetail>;
    if (custom.detail?.block) {
      handler(custom.detail);
    }
  };
  window.addEventListener(BLOCK_CREATED_EVENT, listener);
  return () => window.removeEventListener(BLOCK_CREATED_EVENT, listener);
}
