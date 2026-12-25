import { NextRequest, NextResponse } from "next/server";
import { desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { mirroredGroupChannels, mirroredGroups } from "@/db/schema";
import { arenaBridgeErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { normalizeArenaGroup } from "@/lib/arena-mirror";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession } from "@/lib/auth";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { listDemoMirroredGroups } from "@/lib/demo-store";
import { annotateRemoteLocalImports } from "@/lib/local-import-lookup";
import type { ArenaGroupSummary, ArenaGroupsListResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveLocalAvatarUrl(avatarPath: string | null): string | null {
  if (!avatarPath) return null;
  if (avatarPath.startsWith("http://") || avatarPath.startsWith("https://")) {
    return avatarPath;
  }
  return `/api/media/${avatarPath.replace(/^\/+/, "")}`;
}

async function loadLocalMirroredArenaGroups(
  viewerUserId: string | null,
  demoMode: boolean
): Promise<ArenaGroupSummary[]> {
  if (demoMode) {
    const { arenaGroups } = await listDemoMirroredGroups();
    return arenaGroups;
  }
  if (!viewerUserId) return [];

  await ensureDbAndOwner();
  const rows = await db
    .select()
    .from(mirroredGroups)
    .where(eq(mirroredGroups.userId, viewerUserId))
    .orderBy(desc(mirroredGroups.updatedAt));

  if (rows.length === 0) return [];

  const groupIds = rows.map((r) => r.id);
  const countRows = await db
    .select({
      mirroredGroupId: mirroredGroupChannels.mirroredGroupId,
      count: sql<number>`count(*)::int`,
    })
    .from(mirroredGroupChannels)
    .where(inArray(mirroredGroupChannels.mirroredGroupId, groupIds))
    .groupBy(mirroredGroupChannels.mirroredGroupId);

  const countByGroupId = new Map<string, number>();
  for (const row of countRows) {
    countByGroupId.set(row.mirroredGroupId, Number(row.count ?? 0));
  }

  return rows.map((row) => {
    const mirroredChannelCount = countByGroupId.get(row.id) ?? 0;
    const totalChannelCount = Math.max(row.channelCount, mirroredChannelCount);
    return {
      id: row.arenaGroupId,
      name: row.name,
      slug: row.slug,
      descriptionMd: row.descriptionMd,
      avatarUrl: resolveLocalAvatarUrl(row.avatarPath),
      initials: row.name.slice(0, 2).toUpperCase(),
      ownerName: row.ownerName || row.ownerSlug || "are.na",
      ownerSlug: row.ownerSlug || "arena",
      channelCount: totalChannelCount,
      memberCount: row.memberCount,
      defaultRole: "member",
      canManage: false,
      canInvite: false,
      arenaUrl: `https://www.are.na/group/${encodeURIComponent(row.slug)}`,
      updatedAt: row.updatedAt.toISOString(),
      localImport: {
        imported: true,
        mirroredGroupId: row.id,
        bridgeSyncMode: row.bridgeSyncMode,
        mirroredChannelCount,
        totalChannelCount,
        lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
      },
    };
  });
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
  const per = Math.min(
    Math.max(1, Number(searchParams.get("per") ?? 24) || 24),
    50
  );
  const rawSource = searchParams.get("source")?.trim().toLowerCase();
  const forceLocal = rawSource === "local";

  const demoMode = isDemoModeEnabled();
  let actorUserId: string | null = null;
  let arenaUserRef: string | number | null = null;
  let resolvedUsername: string | null = null;

  try {
    if (demoMode) {
      const demoCred = getDemoArenaConnectionSummary();
      arenaUserRef = demoCred?.arenaUsername ?? demoCred?.arenaUserId ?? null;
      resolvedUsername = demoCred?.arenaUsername ?? null;
    } else {
      await ensureDbAndOwner();
      const session = await getOptionalSession(request);
      if (!session) {
        const empty: ArenaGroupsListResponse = {
          connected: false,
          arenaUsername: null,
          groups: [],
          meta: { page, per, totalCount: 0, hasMorePages: false },
          notice:
            "Sign in and connect your Are.na account to view your Are.na groups.",
          servedFromLocalCache: false,
        };
        return NextResponse.json(empty);
      }
      actorUserId = session.user.id;
      arenaUserRef =
        session.arenaConnection?.arenaUsername ??
        session.arenaConnection?.arenaUserId ??
        null;
      resolvedUsername = session.arenaConnection?.arenaUsername ?? null;
    }

    if (forceLocal) {
      const localGroups = await loadLocalMirroredArenaGroups(
        actorUserId,
        demoMode
      );
      const start = (page - 1) * per;
      const sliced = localGroups.slice(start, start + per);
      const payload: ArenaGroupsListResponse = {
        connected: Boolean(arenaUserRef),
        arenaUsername: resolvedUsername,
        groups: sliced,
        meta: {
          page,
          per,
          totalCount: localGroups.length,
          hasMorePages: start + per < localGroups.length,
        },
        notice:
          localGroups.length > 0
            ? "Showing locally mirrored groups."
            : "No locally mirrored groups yet.",
        servedFromLocalCache: true,
      };
      return NextResponse.json(payload);
    }

    const client = await createArenaV3ClientForUser(actorUserId, {
      mode: "interactive",
    });
    if (!client.isAuthenticated) {
      const localGroups = await loadLocalMirroredArenaGroups(
        actorUserId,
        demoMode
      ).catch(() => []);
      if (localGroups.length > 0) {
        const start = (page - 1) * per;
        const sliced = localGroups.slice(start, start + per);
        const payload: ArenaGroupsListResponse = {
          connected: false,
          arenaUsername: resolvedUsername,
          groups: sliced,
          meta: {
            page,
            per,
            totalCount: localGroups.length,
            hasMorePages: start + per < localGroups.length,
          },
          notice:
            "Are.na is disconnected — showing locally mirrored groups.",
          servedFromLocalCache: true,
        };
        return NextResponse.json(payload);
      }

      const empty: ArenaGroupsListResponse = {
        connected: false,
        arenaUsername: null,
        groups: [],
        meta: { page, per, totalCount: 0, hasMorePages: false },
        notice:
          "Connect your Are.na Personal Access Token to browse your groups.",
        servedFromLocalCache: false,
      };
      return NextResponse.json(empty);
    }

    if (!arenaUserRef) {
      const me = await client.me.get();
      arenaUserRef = me.slug || me.id;
      resolvedUsername = me.slug || null;
    }

    const res = await client.users.groups(arenaUserRef, { page, per });
    const groups = (res.data ?? []).map((group) => normalizeArenaGroup(group));

    await annotateRemoteLocalImports({
      viewerUserId: actorUserId,
      groups,
    }).catch(() => undefined);

    const payload: ArenaGroupsListResponse = {
      connected: true,
      arenaUsername: resolvedUsername,
      groups,
      meta: {
        page: res.meta?.current_page ?? page,
        per: res.meta?.per_page ?? per,
        totalCount: res.meta?.total_count ?? groups.length,
        hasMorePages: Boolean(res.meta?.has_more_pages),
      },
      notice: null,
      servedFromLocalCache: false,
    };

    return NextResponse.json(payload);
  } catch (error) {
    // Offline fallback: serve locally mirrored groups when Are.na is unreachable
    const localGroups = await loadLocalMirroredArenaGroups(
      actorUserId,
      demoMode
    ).catch(() => []);
    if (localGroups.length > 0) {
      const start = (page - 1) * per;
      const sliced = localGroups.slice(start, start + per);
      const fallbackPayload: ArenaGroupsListResponse = {
        connected: Boolean(arenaUserRef),
        arenaUsername: resolvedUsername,
        groups: sliced,
        meta: {
          page,
          per,
          totalCount: localGroups.length,
          hasMorePages: start + per < localGroups.length,
        },
        notice:
          "Are.na is unreachable — showing locally mirrored groups.",
        servedFromLocalCache: true,
      };
      return NextResponse.json(fallbackPayload);
    }

    return arenaBridgeErrorResponse(error);
  }
}

