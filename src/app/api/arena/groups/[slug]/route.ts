import { NextRequest, NextResponse } from "next/server";
import type { Block as ArenaBlock, Channel as ArenaChannel } from "@aredotna/sdk";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  channels as channelsTable,
  connections,
  mirroredGroupChannels,
  mirroredGroups,
  users,
} from "@/db/schema";
import { arenaBridgeErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import {
  normalizeRemoteBlock,
  normalizeRemoteChannel,
} from "@/lib/arena-bridge";
import {
  normalizeArenaGroup,
  normalizeArenaGroupInvite,
  normalizeArenaGroupMember,
} from "@/lib/arena-mirror";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession, visibleChannelSql } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { getDemoMirroredGroupBySlug } from "@/lib/demo-store";
import { annotateRemoteLocalImports } from "@/lib/local-import-lookup";
import type {
  ArenaGroupDetailResponse,
  ArenaGroupInviteSummary,
  ArenaGroupSummary,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SLUG_RE = /^[a-zA-Z0-9._-]{1,160}$/;

function isArenaChannelItem(item: unknown): item is ArenaChannel {
  return Boolean(
    item &&
      typeof item === "object" &&
      (item as { type?: unknown }).type === "Channel"
  );
}

function isArenaBlockItem(item: unknown): item is ArenaBlock {
  if (!item || typeof item !== "object") return false;
  const type = (item as { type?: unknown }).type;
  return (
    type === "Image" ||
    type === "Text" ||
    type === "Link" ||
    type === "Attachment" ||
    type === "Embed"
  );
}

function resolveLocalAvatarUrl(avatarPath: string | null): string | null {
  if (!avatarPath) return null;
  if (avatarPath.startsWith("http://") || avatarPath.startsWith("https://")) {
    return avatarPath;
  }
  return `/api/media/${avatarPath.replace(/^\/+/, "")}`;
}

async function loadLocalMirroredGroupDetail(params: {
  slugOrId: string;
  viewerUserId: string | null;
  demoMode: boolean;
  page: number;
  per: number;
  contentType?: "Channel" | "Block";
}): Promise<ArenaGroupDetailResponse | null> {
  if (params.demoMode) {
    const local = await getDemoMirroredGroupBySlug(params.slugOrId);
    if (!local) return null;
    const allChannels =
      params.contentType === "Block" ? [] : local.channels;
    const start = (params.page - 1) * params.per;
    const pagedChannels = allChannels.slice(start, start + params.per);
    return {
      connected: false,
      writeEnabled: false,
      group: local.group,
      channels: pagedChannels,
      blocks: [],
      members: [],
      invite: null,
      canManageInvite: false,
      meta: {
        page: params.page,
        per: params.per,
        totalCount: allChannels.length,
        hasMorePages: start + params.per < allChannels.length,
      },
      servedFromLocalCache: true,
      notice:
        "Are.na is unreachable — showing locally mirrored group and channels.",
    };
  }

  if (!params.viewerUserId) return null;

  await ensureDbAndOwner();
  const numericId = /^\d{1,12}$/.test(params.slugOrId)
    ? Number.parseInt(params.slugOrId, 10)
    : null;

  const lookupCond =
    numericId !== null
      ? or(
          eq(mirroredGroups.slug, params.slugOrId),
          eq(mirroredGroups.arenaGroupId, numericId)
        )
      : eq(mirroredGroups.slug, params.slugOrId);

  const [groupRow] = await db
    .select()
    .from(mirroredGroups)
    .where(and(eq(mirroredGroups.userId, params.viewerUserId), lookupCond))
    .limit(1);

  if (!groupRow) return null;

  const linkedRows = await db
    .select({
      id: channelsTable.id,
      slug: channelsTable.slug,
      title: channelsTable.title,
      descriptionMd: channelsTable.descriptionMd,
      visibility: channelsTable.visibility,
      arenaChannelId: channelsTable.arenaChannelId,
      arenaSlug: channelsTable.arenaSlug,
      bridgeSyncMode: channelsTable.bridgeSyncMode,
      lastSyncedAt: channelsTable.lastSyncedAt,
      createdAt: channelsTable.createdAt,
      updatedAt: channelsTable.updatedAt,
      ownerUsername: users.username,
      ownerFullName: users.fullName,
    })
    .from(mirroredGroupChannels)
    .innerJoin(
      channelsTable,
      eq(mirroredGroupChannels.channelId, channelsTable.id)
    )
    .innerJoin(users, eq(channelsTable.ownerId, users.id))
    .where(
      and(
        eq(mirroredGroupChannels.mirroredGroupId, groupRow.id),
        visibleChannelSql(params.viewerUserId)
      )
    )
    .orderBy(desc(channelsTable.updatedAt));

  const channelIds = linkedRows.map((r) => r.id);
  const blockCountByChannelId = new Map<string, number>();
  if (channelIds.length > 0) {
    const counts = await db
      .select({
        channelId: connections.channelId,
        count: sql<number>`count(*)::int`,
      })
      .from(connections)
      .where(inArray(connections.channelId, channelIds))
      .groupBy(connections.channelId);
    for (const row of counts) {
      blockCountByChannelId.set(row.channelId, Number(row.count ?? 0));
    }
  }

  const allChannels: BridgeRemoteChannelPreview[] =
    params.contentType === "Block"
      ? []
      : linkedRows.map((ch) => {
          const blockCount = blockCountByChannelId.get(ch.id) ?? 0;
          const remoteSlug = ch.arenaSlug || ch.slug;
          return {
            arenaChannelId: ch.arenaChannelId ?? 0,
            slug: remoteSlug,
            title: ch.title,
            descriptionMd: ch.descriptionMd,
            visibility: ch.visibility,
            ownerName: ch.ownerFullName || ch.ownerUsername,
            ownerSlug: ch.ownerUsername,
            blockCount,
            totalContents: blockCount,
            arenaUrl: `https://www.are.na/${encodeURIComponent(ch.ownerUsername)}/${encodeURIComponent(remoteSlug)}`,
            createdAt: ch.createdAt.toISOString(),
            updatedAt: ch.updatedAt.toISOString(),
            localImport: {
              imported: true,
              localChannelId: ch.id,
              localChannelSlug: ch.slug,
              localOwnerUsername: ch.ownerUsername,
              importedBlockCount: blockCount,
              lastSyncedAt: ch.lastSyncedAt
                ? ch.lastSyncedAt.toISOString()
                : ch.updatedAt.toISOString(),
              bridgeSyncMode: ch.bridgeSyncMode,
            },
          };
        });

  const mirroredChannelCount = linkedRows.length;
  const totalChannelCount = Math.max(groupRow.channelCount, mirroredChannelCount);
  const group: ArenaGroupSummary = {
    id: groupRow.arenaGroupId,
    name: groupRow.name,
    slug: groupRow.slug,
    descriptionMd: groupRow.descriptionMd,
    avatarUrl: resolveLocalAvatarUrl(groupRow.avatarPath),
    initials: groupRow.name.slice(0, 2).toUpperCase(),
    ownerName: groupRow.ownerName || groupRow.ownerSlug || "are.na",
    ownerSlug: groupRow.ownerSlug || "arena",
    channelCount: totalChannelCount,
    memberCount: groupRow.memberCount,
    defaultRole: "member",
    canManage: false,
    canInvite: false,
    arenaUrl: `https://www.are.na/group/${encodeURIComponent(groupRow.slug)}`,
    updatedAt: groupRow.updatedAt.toISOString(),
    localImport: {
      imported: true,
      mirroredGroupId: groupRow.id,
      bridgeSyncMode: groupRow.bridgeSyncMode,
      mirroredChannelCount,
      totalChannelCount,
      lastSyncedAt: groupRow.lastSyncedAt
        ? groupRow.lastSyncedAt.toISOString()
        : null,
    },
  };

  const start = (params.page - 1) * params.per;
  const pagedChannels = allChannels.slice(start, start + params.per);

  return {
    connected: false,
    writeEnabled: false,
    group,
    channels: pagedChannels,
    blocks: [],
    members: [],
    invite: null,
    canManageInvite: false,
    meta: {
      page: params.page,
      per: params.per,
      totalCount: allChannels.length,
      hasMorePages: start + params.per < allChannels.length,
    },
    servedFromLocalCache: true,
    notice:
      "Are.na is unreachable — showing locally mirrored group and channels.",
  };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  let trimmedSlug = "";
  let page = 1;
  let per = 24;
  let contentType: "Channel" | "Block" | undefined = undefined;
  const demoMode = isDemoModeEnabled();
  let viewerUserId: string | null = null;

  try {
    const { slug } = await context.params;
    trimmedSlug = slug.trim();
    if (!SLUG_RE.test(trimmedSlug)) {
      return NextResponse.json(
        { error: "Invalid Are.na group slug." },
        { status: 400 }
      );
    }

    const { searchParams } = new URL(request.url);
    page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
    per = Math.min(
      Math.max(1, Number(searchParams.get("per") ?? 24) || 24),
      50
    );
    const rawType = searchParams.get("type")?.trim();
    contentType =
      rawType === "Channel" || rawType === "Block" ? rawType : undefined;
    const rawSource = searchParams.get("source")?.trim().toLowerCase();
    const forceLocal = rawSource === "local";

    if (!demoMode) {
      await ensureDbAndOwner();
    }
    const session = demoMode ? null : await getOptionalSession(request);
    viewerUserId = session?.user.id ?? null;

    if (forceLocal) {
      const localDetail = await loadLocalMirroredGroupDetail({
        slugOrId: trimmedSlug,
        viewerUserId,
        demoMode,
        page,
        per,
        contentType,
      });
      if (localDetail) {
        return NextResponse.json({
          ...localDetail,
          notice: "Showing locally mirrored group and channels.",
        });
      }
      return NextResponse.json(
        { error: "Mirrored group not found locally." },
        { status: 404 }
      );
    }

    const client = await createArenaV3ClientForUser(viewerUserId, {
      mode: "interactive",
    });

    const [groupRaw, contentsRes, membersRes] = await Promise.all([
      client.groups.get(trimmedSlug),
      client.groups.contents(trimmedSlug, {
        page,
        per,
        ...(contentType ? { type: contentType } : {}),
      }),
      client.groups.members(trimmedSlug, { page: 1, per: 50 }).catch(() => null),
    ]);

    const group = normalizeArenaGroup(groupRaw);
    const channels: BridgeRemoteChannelPreview[] = [];
    const blocks: BridgeRemoteBlockPreview[] = [];

    for (const item of contentsRes.data ?? []) {
      if (isArenaChannelItem(item)) {
        channels.push(normalizeRemoteChannel(item));
      } else if (isArenaBlockItem(item)) {
        blocks.push(normalizeRemoteBlock(item));
      }
    }

    await annotateRemoteLocalImports({
      viewerUserId,
      group,
      channels,
      blocks,
    }).catch(() => undefined);

    const members = (membersRes?.data ?? []).map((member) =>
      normalizeArenaGroupMember(member)
    );

    let invite: ArenaGroupInviteSummary | null = null;
    let canManageInvite = Boolean(
      client.isAuthenticated && client.writeEnabled && group.canInvite
    );

    if (client.isAuthenticated) {
      try {
        const inviteRaw = await client.groups.getInvite(trimmedSlug);
        invite = normalizeArenaGroupInvite(inviteRaw);
        canManageInvite = Boolean(client.writeEnabled);
      } catch {
        // 403/404 for non-admins or groups without an active invite code is expected.
      }
    }

    const payload: ArenaGroupDetailResponse = {
      connected: client.isAuthenticated,
      writeEnabled: client.writeEnabled,
      group,
      channels,
      blocks,
      members,
      invite,
      canManageInvite,
      meta: {
        page: contentsRes.meta?.current_page ?? page,
        per: contentsRes.meta?.per_page ?? per,
        totalCount:
          contentsRes.meta?.total_count ?? channels.length + blocks.length,
        hasMorePages: Boolean(contentsRes.meta?.has_more_pages),
      },
      servedFromLocalCache: false,
      notice: null,
    };

    return NextResponse.json(payload);
  } catch (error) {
    if (trimmedSlug) {
      const localFallback = await loadLocalMirroredGroupDetail({
        slugOrId: trimmedSlug,
        viewerUserId,
        demoMode,
        page,
        per,
        contentType,
      }).catch(() => null);
      if (localFallback) {
        return NextResponse.json(localFallback);
      }
    }

    return arenaBridgeErrorResponse(error);
  }
}

