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
  // Channels returned in a user's own `/v3/users/:slug/contents?type=Channel`
  // owned by another user are collaborative channels where Are.na added this user.
  if (options?.fromUserProfileContents) {
    return true;
  }
  return false;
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
