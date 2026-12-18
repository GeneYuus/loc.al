import type {
  Channel as ArenaChannel,
  Group as ArenaGroup,
  User as ArenaUser,
} from "@aredotna/sdk";
import { and, asc, count, eq, max } from "drizzle-orm";
import { db } from "@/db";
import {
  arenaSocialConnections,
  type NewArenaSocialConnectionRow,
} from "@/db/schema";
import { normalizeRemoteChannel } from "@/lib/arena-bridge-core";
import {
  normalizeArenaGroup,
  normalizeArenaUser,
} from "@/lib/arena-mirror";
import type { ArenaV3Client } from "@/lib/arena-v3-client";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  listDemoSocialConnections,
  replaceDemoSocialConnections,
  type DemoSocialConnectionRecord,
} from "@/lib/demo-store";
import type {
  ArenaGroupSummary,
  ArenaRemoteUserProfile,
  ArenaSocialRelation,
  BridgeRemoteChannelPreview,
} from "@/lib/types";

const MAX_SOCIAL_SYNC_PAGES = 8;
const SOCIAL_SYNC_PER_PAGE = 50;

function isArenaUserItem(item: unknown): item is ArenaUser {
  return Boolean(
    item &&
      typeof item === "object" &&
      (item as { type?: unknown }).type === "User"
  );
}

function isArenaChannelItem(item: unknown): item is ArenaChannel {
  return Boolean(
    item &&
      typeof item === "object" &&
      (item as { type?: unknown }).type === "Channel"
  );
}

function isArenaGroupItem(item: unknown): item is ArenaGroup {
  return Boolean(
    item &&
      typeof item === "object" &&
      (item as { type?: unknown }).type === "Group"
  );
}

function makeInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

function toNormalizedSocialRecord(
  relation: ArenaSocialRelation,
  item: unknown,
  syncedAtIso: string
): DemoSocialConnectionRecord | null {
  if (isArenaUserItem(item)) {
    const user = normalizeArenaUser(item);
    return {
      relation,
      targetType: "User",
      arenaEntityId: user.arenaUserId,
      slug: user.slug,
      name: user.name,
      avatarUrl: user.avatarUrl,
      bioPlain: user.bioPlain,
      channelCount: user.channelCount,
      followerCount: user.followerCount,
      followingCount: user.followingCount,
      blockCount: 0,
      memberCount: 0,
      visibility: null,
      ownerSlug: null,
      ownerName: null,
      arenaUrl: user.arenaUrl,
      syncedAt: syncedAtIso,
    };
  }

  if (isArenaChannelItem(item)) {
    const ch = normalizeRemoteChannel(item);
    return {
      relation,
      targetType: "Channel",
      arenaEntityId: ch.arenaChannelId,
      slug: ch.slug,
      name: ch.title,
      avatarUrl: null,
      bioPlain: ch.descriptionMd,
      channelCount: 0,
      followerCount: 0,
      followingCount: 0,
      blockCount: ch.blockCount,
      memberCount: 0,
      visibility: ch.visibility,
      ownerSlug: ch.ownerSlug,
      ownerName: ch.ownerName,
      arenaUrl: ch.arenaUrl,
      syncedAt: syncedAtIso,
    };
  }

  if (isArenaGroupItem(item)) {
    const grp = normalizeArenaGroup(item);
    return {
      relation,
      targetType: "Group",
      arenaEntityId: grp.id,
      slug: grp.slug,
      name: grp.name,
      avatarUrl: grp.avatarUrl,
      bioPlain: grp.descriptionMd,
      channelCount: grp.channelCount,
      followerCount: 0,
      followingCount: 0,
      blockCount: 0,
      memberCount: grp.memberCount,
      visibility: null,
      ownerSlug: grp.ownerSlug,
      ownerName: grp.ownerName,
      arenaUrl: grp.arenaUrl,
      syncedAt: syncedAtIso,
    };
  }

  return null;
}

async function fetchAllSocialPages(params: {
  client: ArenaV3Client;
  targetRef: string | number;
  relation: ArenaSocialRelation;
  syncedAtIso: string;
  maxPages: number;
}): Promise<DemoSocialConnectionRecord[]> {
  const deduped = new Map<string, DemoSocialConnectionRecord>();
  for (let page = 1; page <= params.maxPages; page++) {
    const res =
      params.relation === "following"
        ? await params.client.users.following(params.targetRef, {
            page,
            per: SOCIAL_SYNC_PER_PAGE,
          })
        : await params.client.users.followers(params.targetRef, {
            page,
            per: SOCIAL_SYNC_PER_PAGE,
          });

    const items = res.data ?? [];
    for (const rawItem of items) {
      const normalized = toNormalizedSocialRecord(
        params.relation,
        rawItem,
        params.syncedAtIso
      );
      if (!normalized) continue;
      const key = `${normalized.targetType}:${normalized.arenaEntityId}`;
      if (!deduped.has(key)) {
        deduped.set(key, normalized);
      }
    }

    if (!res.meta?.has_more_pages || items.length < SOCIAL_SYNC_PER_PAGE) {
      break;
    }
  }
  return Array.from(deduped.values());
}

export interface SyncArenaSocialGraphResult {
  targetArenaUsername: string;
  followingCount: number;
  followersCount: number;
  syncedAt: string;
}

/**
 * Syncs both `following` (people, channels, groups) and `followers` (people) from
 * Are.na into the local social graph index without mirroring remote channel contents.
 */
export async function syncArenaSocialGraph(options: {
  userId: string | null;
  client: ArenaV3Client;
  targetRef: string | number;
  targetArenaUsername?: string | null;
  maxPagesPerRelation?: number;
}): Promise<SyncArenaSocialGraphResult> {
  const syncedAtDate = new Date();
  const syncedAtIso = syncedAtDate.toISOString();
  const maxPages = Math.max(
    1,
    Math.min(options.maxPagesPerRelation ?? MAX_SOCIAL_SYNC_PAGES, 20)
  );

  const [followingItems, followersItems] = await Promise.all([
    fetchAllSocialPages({
      client: options.client,
      targetRef: options.targetRef,
      relation: "following",
      syncedAtIso,
      maxPages,
    }),
    fetchAllSocialPages({
      client: options.client,
      targetRef: options.targetRef,
      relation: "followers",
      syncedAtIso,
      maxPages,
    }),
  ]);

  if (isDemoModeEnabled()) {
    await replaceDemoSocialConnections("following", followingItems, syncedAtIso);
    await replaceDemoSocialConnections("followers", followersItems, syncedAtIso);
    return {
      targetArenaUsername:
        options.targetArenaUsername ?? String(options.targetRef),
      followingCount: followingItems.length,
      followersCount: followersItems.length,
      syncedAt: syncedAtIso,
    };
  }

  if (!options.userId) {
    throw new Error("An authenticated local user is required to persist social sync.");
  }

  const userId = options.userId;

  const replaceRelationInTx = async (
    relation: ArenaSocialRelation,
    records: DemoSocialConnectionRecord[]
  ) => {
    await db.transaction(async (tx) => {
      await tx
        .delete(arenaSocialConnections)
        .where(
          and(
            eq(arenaSocialConnections.userId, userId),
            eq(arenaSocialConnections.relation, relation)
          )
        );

      if (records.length === 0) return;

      const chunkSize = 100;
      for (let i = 0; i < records.length; i += chunkSize) {
        const chunk: NewArenaSocialConnectionRow[] = records
          .slice(i, i + chunkSize)
          .map((rec) => ({
            userId,
            relation,
            targetType: rec.targetType,
            arenaEntityId: rec.arenaEntityId,
            slug: rec.slug,
            name: rec.name,
            avatarUrl: rec.avatarUrl,
            bioPlain: rec.bioPlain,
            channelCount: rec.channelCount,
            followerCount: rec.followerCount,
            followingCount: rec.followingCount,
            blockCount: rec.blockCount,
            memberCount: rec.memberCount,
            visibility: rec.visibility,
            ownerSlug: rec.ownerSlug,
            ownerName: rec.ownerName,
            arenaUrl: rec.arenaUrl,
            syncedAt: syncedAtDate,
          }));
        await tx
          .insert(arenaSocialConnections)
          .values(chunk)
          .onConflictDoNothing();
      }
    });
  };

  await replaceRelationInTx("following", followingItems);
  await replaceRelationInTx("followers", followersItems);

  return {
    targetArenaUsername: options.targetArenaUsername ?? String(options.targetRef),
    followingCount: followingItems.length,
    followersCount: followersItems.length,
    syncedAt: syncedAtIso,
  };
}

export interface LocalSocialGraphPage {
  hasSnapshot: boolean;
  users: ArenaRemoteUserProfile[];
  channels: BridgeRemoteChannelPreview[];
  groups: ArenaGroupSummary[];
  totalCount: number;
  hasMorePages: boolean;
  syncedAt: string | null;
  counts: {
    following: number;
    followers: number;
  };
}

/**
 * Reads the locally synced Are.na social graph for `userId` (or demo store)
 * so Following and Followers load immediately with zero Are.na API overhead.
 */
export async function listLocalArenaSocialGraph(options: {
  userId: string | null;
  relation: ArenaSocialRelation;
  filterType?: "User" | "Channel" | "Group";
  page: number;
  per: number;
}): Promise<LocalSocialGraphPage> {
  if (isDemoModeEnabled()) {
    return listDemoSocialConnections({
      relation: options.relation,
      filterType: options.filterType,
      page: options.page,
      per: options.per,
    });
  }

  if (!options.userId) {
    return {
      hasSnapshot: false,
      users: [],
      channels: [],
      groups: [],
      totalCount: 0,
      hasMorePages: false,
      syncedAt: null,
      counts: { following: 0, followers: 0 },
    };
  }

  const userId = options.userId;

  const summaryRows = await db
    .select({
      relation: arenaSocialConnections.relation,
      cnt: count(),
      latestSyncedAt: max(arenaSocialConnections.syncedAt),
    })
    .from(arenaSocialConnections)
    .where(eq(arenaSocialConnections.userId, userId))
    .groupBy(arenaSocialConnections.relation);

  let followingCount = 0;
  let followersCount = 0;
  let latestSyncedAt: Date | null = null;

  for (const row of summaryRows) {
    if (row.relation === "following") followingCount = Number(row.cnt) || 0;
    if (row.relation === "followers") followersCount = Number(row.cnt) || 0;
    if (
      row.latestSyncedAt &&
      (!latestSyncedAt || row.latestSyncedAt > latestSyncedAt)
    ) {
      latestSyncedAt = row.latestSyncedAt;
    }
  }

  const hasSnapshot = followingCount > 0 || followersCount > 0;
  if (!hasSnapshot) {
    return {
      hasSnapshot: false,
      users: [],
      channels: [],
      groups: [],
      totalCount: 0,
      hasMorePages: false,
      syncedAt: null,
      counts: { following: 0, followers: 0 },
    };
  }

  const conditions = [
    eq(arenaSocialConnections.userId, userId),
    eq(arenaSocialConnections.relation, options.relation),
  ];
  if (options.filterType) {
    conditions.push(eq(arenaSocialConnections.targetType, options.filterType));
  }

  const [totalRow] = await db
    .select({ total: count() })
    .from(arenaSocialConnections)
    .where(and(...conditions));

  const totalCount = Number(totalRow?.total ?? 0);
  const offset = Math.max(0, (options.page - 1) * options.per);

  const rows = await db
    .select()
    .from(arenaSocialConnections)
    .where(and(...conditions))
    .orderBy(asc(arenaSocialConnections.targetType), asc(arenaSocialConnections.name))
    .limit(options.per)
    .offset(offset);

  const users: ArenaRemoteUserProfile[] = [];
  const channels: BridgeRemoteChannelPreview[] = [];
  const groups: ArenaGroupSummary[] = [];

  for (const row of rows) {
    const syncedIso = row.syncedAt.toISOString();
    if (row.targetType === "User") {
      users.push({
        arenaUserId: row.arenaEntityId,
        slug: row.slug,
        name: row.name,
        initials: makeInitials(row.name || row.slug),
        avatarUrl: row.avatarUrl,
        bioMd: row.bioPlain,
        bioPlain: row.bioPlain,
        badge: null,
        tier: null,
        channelCount: row.channelCount,
        followerCount: row.followerCount,
        followingCount: row.followingCount,
        arenaUrl: row.arenaUrl,
      });
    } else if (row.targetType === "Channel") {
      channels.push({
        arenaChannelId: row.arenaEntityId,
        slug: row.slug,
        title: row.name,
        descriptionMd: row.bioPlain,
        visibility: row.visibility ?? "open",
        ownerName: row.ownerName ?? row.ownerSlug ?? "Are.na",
        ownerSlug: row.ownerSlug ?? "arena",
        blockCount: row.blockCount,
        totalContents: row.blockCount,
        arenaUrl: row.arenaUrl,
        updatedAt: syncedIso,
      });
    } else {
      groups.push({
        id: row.arenaEntityId,
        name: row.name,
        slug: row.slug,
        descriptionMd: row.bioPlain,
        avatarUrl: row.avatarUrl,
        initials: makeInitials(row.name || row.slug),
        ownerName: row.ownerName ?? row.ownerSlug ?? "Are.na",
        ownerSlug: row.ownerSlug ?? "arena",
        channelCount: row.channelCount,
        memberCount: row.memberCount,
        defaultRole: "member",
        canManage: false,
        canInvite: false,
        arenaUrl: row.arenaUrl,
        updatedAt: syncedIso,
      });
    }
  }

  return {
    hasSnapshot: true,
    users,
    channels,
    groups,
    totalCount,
    hasMorePages: offset + rows.length < totalCount,
    syncedAt: latestSyncedAt ? latestSyncedAt.toISOString() : null,
    counts: {
      following: followingCount,
      followers: followersCount,
    },
  };
}
