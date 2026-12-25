import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { channelCollaborators } from "@/db/schema";

export interface ChannelCollaboratorAccess {
  isCollaborator: boolean;
  canAddBlocks: boolean;
}

/**
 * Determines whether the authenticated Are.na user can add/connect blocks to an
 * external Are.na channel based on v3 capability flags or profile-channel presence.
 *
 * Worker-safe: zero `next/*` or `server-only` imports.
 */
export function detectArenaRemoteCollaboratorCanAdd(
  remoteChannel: {
    visibility?: string | null;
    status?: string | null;
    can?: { add_to?: boolean | null } | null;
    abilities?: { add_to?: boolean | null } | null;
    open?: boolean | null;
  },
  options?: { fromUserProfileContents?: boolean }
): boolean {
  if (typeof remoteChannel.can?.add_to === "boolean") {
    return remoteChannel.can.add_to;
  }
  if (typeof remoteChannel.abilities?.add_to === "boolean") {
    return remoteChannel.abilities.add_to;
  }
  const vis = (remoteChannel.visibility ?? remoteChannel.status ?? "")
    .toString()
    .toLowerCase();
  if (vis === "public" || vis === "open" || remoteChannel.open === true) {
    return true;
  }
  // Channels returned in a user's own `/v3/users/:slug/contents?type=Channel`,
  // `/v3/search?scope=my`, or group contents owned by another user/group are
  // collaborative channels where Are.na granted this user access.
  if (options?.fromUserProfileContents) {
    return true;
  }
  return false;
}

/**
 * Determines whether a single-channel Are.na v3 response explicitly proves the
 * authenticated viewer is a collaborator on an external channel.
 *
 * - `private`: reaching `/v3/channels/:id` at all proves Are.na granted access.
 * - `closed`: Are.na only grants `can.add_to` / `abilities.add_to === true` to
 *   the owner and explicit collaborators.
 * - `open` / `public`: anyone can add blocks to an open channel, so explicit
 *   collaborator status is only granted when discovered via profile/group/search
 *   membership (`fromUserProfileContents: true`).
 *
 * Worker-safe: zero `next/*` or `server-only` imports.
 */
export function detectExplicitArenaCollaboratorFromRemoteChannel(
  remoteChannel: {
    visibility?: string | null;
    status?: string | null;
    can?: { add_to?: boolean | null } | null;
    abilities?: { add_to?: boolean | null } | null;
    open?: boolean | null;
  },
  options?: { fromUserProfileContents?: boolean }
): ChannelCollaboratorAccess {
  const vis = (remoteChannel.visibility ?? remoteChannel.status ?? "")
    .toString()
    .toLowerCase();

  if (options?.fromUserProfileContents) {
    return {
      isCollaborator: true,
      canAddBlocks: detectArenaRemoteCollaboratorCanAdd(remoteChannel, {
        fromUserProfileContents: true,
      }),
    };
  }

  if (vis === "private") {
    return {
      isCollaborator: true,
      canAddBlocks: detectArenaRemoteCollaboratorCanAdd(remoteChannel, {
        fromUserProfileContents: true,
      }),
    };
  }

  if (vis === "closed") {
    const explicitAdd =
      remoteChannel.can?.add_to === true ||
      remoteChannel.abilities?.add_to === true;
    if (explicitAdd) {
      return {
        isCollaborator: true,
        canAddBlocks: true,
      };
    }
  }

  return {
    isCollaborator: false,
    canAddBlocks: false,
  };
}

export interface RemoteChannelOwnerLike {
  id?: number | null;
  type?: string | null;
  slug?: string | null;
  username?: string | null;
  name?: string | null;
}

export interface RemoteChannelLike {
  id: number;
  type?: string | null;
  base_type?: string | null;
  slug: string;
  title: string;
  visibility?: string | null;
  status?: string | null;
  open?: boolean | null;
  updated_at?: string | null;
  created_at?: string | null;
  owner?: RemoteChannelOwnerLike | null;
  user?: RemoteChannelOwnerLike | null;
  can?: { add_to?: boolean | null } | null;
  abilities?: { add_to?: boolean | null } | null;
}

export function extractRemoteChannelOwner(
  channel: RemoteChannelLike
): RemoteChannelOwnerLike | null {
  return channel.owner ?? channel.user ?? null;
}

export function isRemoteChannelOwnedByUser(
  channel: RemoteChannelLike,
  identity: { arenaUserId?: number | null; arenaUsername?: string | null }
): boolean {
  const owner = extractRemoteChannelOwner(channel);
  if (!owner) return false;
  // Group-owned channels are never directly owned by a personal User ID
  if (typeof owner.type === "string" && owner.type.toLowerCase() === "group") {
    return false;
  }
  if (
    typeof identity.arenaUserId === "number" &&
    Number.isFinite(identity.arenaUserId) &&
    typeof owner.id === "number" &&
    Number.isFinite(owner.id) &&
    owner.id === identity.arenaUserId
  ) {
    return true;
  }
  const expectedHandle = identity.arenaUsername?.trim().toLowerCase() ?? "";
  const ownerHandle = (owner.slug || owner.username || "").trim().toLowerCase();
  if (expectedHandle && ownerHandle && ownerHandle === expectedHandle) {
    return true;
  }
  return false;
}

export interface ArenaCollaboratorDiscoveryClient {
  users: {
    contents(
      id: string | number,
      query?: {
        type?: "Channel";
        sort?: "updated_at_desc";
        page?: number;
        per?: number;
      }
    ): Promise<{
      data?: unknown[];
      meta?: { has_more_pages?: boolean; next_page?: number | null };
    }>;
    groups(
      id: string | number,
      query?: { page?: number; per?: number }
    ): Promise<{
      data?: Array<{ id?: number; slug?: string | null; name?: string | null }>;
      meta?: { has_more_pages?: boolean; next_page?: number | null };
    }>;
  };
  groups: {
    contents(
      id: string | number,
      query?: {
        type?: "Channel";
        sort?: "updated_at_desc";
        page?: number;
        per?: number;
      }
    ): Promise<{
      data?: unknown[];
      meta?: { has_more_pages?: boolean; next_page?: number | null };
    }>;
  };
  search: {
    query(query: {
      query?: string;
      type?: Array<"Channel">;
      scope?: "my";
      sort?: "updated_at_desc";
      page?: number;
      per?: number;
    }): Promise<{
      data?: unknown[];
      meta?: { has_more_pages?: boolean; next_page?: number | null };
    }>;
  };
}

function isChannelItem(item: unknown): item is RemoteChannelLike {
  if (!item || typeof item !== "object") return false;
  const rec = item as Record<string, unknown>;
  return (
    typeof rec.id === "number" &&
    Number.isFinite(rec.id) &&
    typeof rec.slug === "string" &&
    (rec.type === "Channel" || rec.base_type === "Channel")
  );
}

/**
 * Discovers all Are.na channels belonging to a user's profile across three
 * complementary v3 sources:
 * 1. `/v3/users/:slug/contents?type=Channel` (authored + direct profile channels)
 * 2. `/v3/search?query=*&type=Channel&scope=my` (all owned + collaborative channels;
 *    gracefully skipped on free-tier 403)
 * 3. `/v3/users/:slug/groups` -> `/v3/groups/:slug/contents?type=Channel`
 *    (group-owned & group-collaborative channels)
 *
 * Worker-safe: zero `next/*` or `server-only` imports.
 */
export async function discoverArenaUserProfileChannels<
  TChannel extends RemoteChannelLike = RemoteChannelLike,
>(
  client: ArenaCollaboratorDiscoveryClient,
  arenaUsername: string,
  options?: {
    per?: number;
    maxUserPages?: number;
    maxSearchPages?: number;
    maxGroups?: number;
    maxGroupPages?: number;
    pageDelayMs?: number;
  }
): Promise<{
  channels: TChannel[];
  profileChannelIds: Set<number>;
}> {
  const per = Math.max(1, Math.min(options?.per ?? 50, 100));
  const maxUserPages = Math.max(1, Math.min(options?.maxUserPages ?? 100, 100));
  const maxSearchPages = Math.max(1, Math.min(options?.maxSearchPages ?? 10, 50));
  const maxGroups = Math.max(0, Math.min(options?.maxGroups ?? 25, 50));
  const maxGroupPages = Math.max(1, Math.min(options?.maxGroupPages ?? 5, 25));
  const pageDelayMs = Math.max(0, options?.pageDelayMs ?? 0);

  const sleep = (ms: number) =>
    ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

  const discovered: TChannel[] = [];
  const profileChannelIds = new Set<number>();

  const collect = (items: unknown[] | undefined) => {
    for (const item of items ?? []) {
      if (isChannelItem(item) && !profileChannelIds.has(item.id)) {
        profileChannelIds.add(item.id);
        discovered.push(item as TChannel);
      }
    }
  };

  // Source 1: User profile channel contents
  let userPage = 1;
  let hasMoreUser = true;
  while (hasMoreUser && userPage <= maxUserPages) {
    const res = await client.users.contents(arenaUsername, {
      type: "Channel",
      sort: "updated_at_desc",
      page: userPage,
      per,
    });
    const items = res.data ?? [];
    collect(items);
    hasMoreUser = Boolean(res.meta?.has_more_pages && items.length > 0);
    userPage = res.meta?.next_page ?? userPage + 1;
    if (hasMoreUser && userPage <= maxUserPages) {
      await sleep(pageDelayMs);
    }
  }

  // Source 2: Authenticated "my" scope channel search (catches collaborative channels
  // owned by other users/groups that users.contents may omit; non-fatal on free-tier 403)
  try {
    let searchPage = 1;
    let hasMoreSearch = true;
    while (hasMoreSearch && searchPage <= maxSearchPages) {
      const searchRes = await client.search.query({
        query: "*",
        type: ["Channel"],
        scope: "my",
        sort: "updated_at_desc",
        page: searchPage,
        per,
      });
      const items = searchRes.data ?? [];
      collect(items);
      hasMoreSearch = Boolean(searchRes.meta?.has_more_pages && items.length > 0);
      searchPage = searchRes.meta?.next_page ?? searchPage + 1;
      if (hasMoreSearch && searchPage <= maxSearchPages) {
        await sleep(pageDelayMs);
      }
    }
  } catch {
    // Non-fatal: Are.na search requires Premium (403) or may be temporarily unavailable
  }

  // Source 3: Channels belonging to groups the user is an owner or member of
  if (maxGroups > 0) {
    try {
      const groupsRes = await client.users.groups(arenaUsername, {
        page: 1,
        per: Math.min(maxGroups, 50),
      });
      const groups = (groupsRes.data ?? []).slice(0, maxGroups);
      for (const group of groups) {
        const groupRef = group.slug?.trim() || (typeof group.id === "number" ? String(group.id) : "");
        if (!groupRef) continue;
        try {
          let groupPage = 1;
          let hasMoreGroup = true;
          while (hasMoreGroup && groupPage <= maxGroupPages) {
            const groupContents = await client.groups.contents(groupRef, {
              type: "Channel",
              sort: "updated_at_desc",
              page: groupPage,
              per,
            });
            const items = groupContents.data ?? [];
            collect(items);
            hasMoreGroup = Boolean(
              groupContents.meta?.has_more_pages && items.length > 0
            );
            groupPage = groupContents.meta?.next_page ?? groupPage + 1;
            if (hasMoreGroup && groupPage <= maxGroupPages) {
              await sleep(pageDelayMs);
            }
          }
        } catch {
          // Non-fatal: skip individual inaccessible groups
        }
      }
    } catch {
      // Non-fatal: group membership listing is opportunistic
    }
  }

  return { channels: discovered, profileChannelIds };
}

export async function upsertChannelCollaborator(input: {
  channelId: string;
  userId: string;
  canAddBlocks: boolean;
  source?: string;
}): Promise<void> {
  const now = new Date();
  await db
    .insert(channelCollaborators)
    .values({
      channelId: input.channelId,
      userId: input.userId,
      canAddBlocks: input.canAddBlocks,
      source: input.source ?? "arena_sync",
      syncedAt: now,
    })
    .onConflictDoUpdate({
      target: [channelCollaborators.channelId, channelCollaborators.userId],
      set: {
        canAddBlocks: input.canAddBlocks,
        source: input.source ?? "arena_sync",
        syncedAt: now,
      },
    });
}

export async function getChannelCollaboratorAccess(
  channelId: string,
  userId: string | null | undefined
): Promise<ChannelCollaboratorAccess> {
  if (!userId) {
    return { isCollaborator: false, canAddBlocks: false };
  }
  const [row] = await db
    .select({
      canAddBlocks: channelCollaborators.canAddBlocks,
    })
    .from(channelCollaborators)
    .where(
      and(
        eq(channelCollaborators.channelId, channelId),
        eq(channelCollaborators.userId, userId)
      )
    )
    .limit(1);

  if (!row) {
    return { isCollaborator: false, canAddBlocks: false };
  }
  return {
    isCollaborator: true,
    canAddBlocks: row.canAddBlocks,
  };
}

export async function getCollaboratorAccessMapForChannels(
  channelIds: readonly string[],
  userId: string | null | undefined
): Promise<Map<string, ChannelCollaboratorAccess>> {
  const map = new Map<string, ChannelCollaboratorAccess>();
  if (!userId || channelIds.length === 0) {
    return map;
  }
  const uniqueIds = Array.from(new Set(channelIds));
  const rows = await db
    .select({
      channelId: channelCollaborators.channelId,
      canAddBlocks: channelCollaborators.canAddBlocks,
    })
    .from(channelCollaborators)
    .where(
      and(
        eq(channelCollaborators.userId, userId),
        inArray(channelCollaborators.channelId, uniqueIds)
      )
    );

  for (const row of rows) {
    map.set(row.channelId, {
      isCollaborator: true,
      canAddBlocks: row.canAddBlocks,
    });
  }
  return map;
}
