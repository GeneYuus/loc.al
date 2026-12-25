import { NextRequest, NextResponse } from "next/server";
import type {
  Channel as ArenaChannel,
  Group as ArenaGroup,
  User as ArenaUser,
} from "@aredotna/sdk";
import { arenaBridgeErrorResponse } from "@/lib/api-helpers";
import { normalizeRemoteChannel } from "@/lib/arena-bridge";
import {
  normalizeArenaGroup,
  normalizeArenaUser,
} from "@/lib/arena-mirror";
import {
  listLocalArenaSocialGraph,
  syncArenaSocialGraph,
} from "@/lib/arena-social-sync";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession } from "@/lib/auth";
import { isAllowedCookieOrigin } from "@/lib/auth-policy";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { annotateRemoteLocalImports } from "@/lib/local-import-lookup";
import type {
  ArenaFollowingResponse,
  ArenaGroupSummary,
  ArenaRemoteUserProfile,
  ArenaSocialRelation,
  BridgeRemoteChannelPreview,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const USERNAME_RE = /^[a-zA-Z0-9._-]{1,120}$/;
const inflightSocialHydration = new Map<string, Promise<void>>();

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

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
  const per = Math.min(
    Math.max(1, Number(searchParams.get("per") ?? 24) || 24),
    50
  );
  const rawRelation = searchParams.get("relation")?.trim().toLowerCase();
  const relation: ArenaSocialRelation =
    rawRelation === "followers" ? "followers" : "following";
  const rawSource = searchParams.get("source")?.trim().toLowerCase();
  const forceLive = rawSource === "live";

  const rawType = searchParams.get("type")?.trim();
  const filterType =
    relation === "followers"
      ? "User"
      : rawType === "User" || rawType === "Channel" || rawType === "Group"
        ? rawType
        : undefined;
  const requestedUsername = searchParams.get("username")?.trim() || null;

  if (requestedUsername && !USERNAME_RE.test(requestedUsername)) {
    return NextResponse.json(
      { error: "Invalid Are.na username." },
      { status: 400 }
    );
  }

  const demoMode = isDemoModeEnabled();

  try {
    const session = demoMode ? null : await getOptionalSession(request);
    const viewerUserId = session?.user.id ?? null;
    const client = await createArenaV3ClientForUser(viewerUserId, {
      mode: "interactive",
    });

    let targetRef: string | number | null = requestedUsername;
    let targetUsername = requestedUsername;

    if (!targetRef) {
      if (demoMode) {
        const demoCred = getDemoArenaConnectionSummary();
        targetRef = demoCred?.arenaUsername ?? demoCred?.arenaUserId ?? null;
        targetUsername = demoCred?.arenaUsername ?? null;
      } else {
        targetRef =
          session?.arenaConnection?.arenaUsername ??
          session?.arenaConnection?.arenaUserId ??
          null;
        targetUsername = session?.arenaConnection?.arenaUsername ?? null;
      }

      // Local-first social graph when browsing own connected account
      if (!forceLive) {
        let localGraph = await listLocalArenaSocialGraph({
          userId: viewerUserId,
          relation,
          filterType: relation === "followers" ? "User" : filterType,
          page,
          per,
        });

        // Auto-hydrate empty snapshot once when connected to Are.na
        if (!localGraph.hasSnapshot && client.isAuthenticated) {
          let syncTargetRef = targetRef;
          let syncTargetUsername = targetUsername;
          if (!syncTargetRef) {
            try {
              const me = await client.me.get();
              syncTargetRef = me.slug || me.id;
              syncTargetUsername = me.slug || null;
              targetRef = syncTargetRef;
              targetUsername = syncTargetUsername;
            } catch {
              // Fall through cleanly
            }
          }

          if (syncTargetRef) {
            const lockKey = viewerUserId ?? "demo";
            let hydrationPromise = inflightSocialHydration.get(lockKey);
            if (!hydrationPromise) {
              hydrationPromise = syncArenaSocialGraph({
                userId: viewerUserId,
                client,
                targetRef: syncTargetRef,
                targetArenaUsername: syncTargetUsername,
              })
                .then(() => undefined)
                .catch(() => undefined)
                .finally(() => {
                  inflightSocialHydration.delete(lockKey);
                });
              inflightSocialHydration.set(lockKey, hydrationPromise);
            }
            await hydrationPromise;

            localGraph = await listLocalArenaSocialGraph({
              userId: viewerUserId,
              relation,
              filterType: relation === "followers" ? "User" : filterType,
              page,
              per,
            });
          }
        }

        if (localGraph.hasSnapshot) {
          await annotateRemoteLocalImports({
            viewerUserId,
            channels: localGraph.channels,
            groups: localGraph.groups,
          }).catch(() => undefined);

          const payload: ArenaFollowingResponse = {
            connected: client.isAuthenticated,
            targetArenaUsername:
              targetUsername ?? (targetRef ? String(targetRef) : null),
            relation,
            source: "local_cache",
            syncedAt: localGraph.syncedAt,
            counts: localGraph.counts,
            users: localGraph.users,
            channels: localGraph.channels,
            groups: localGraph.groups,
            meta: {
              page,
              per,
              totalCount: localGraph.totalCount,
              hasMorePages: localGraph.hasMorePages,
            },
            notice: null,
          };
          return NextResponse.json(payload);
        }
      }

      if (!client.isAuthenticated) {
        const empty: ArenaFollowingResponse = {
          connected: false,
          targetArenaUsername: null,
          relation,
          source: "arena_live",
          syncedAt: null,
          users: [],
          channels: [],
          groups: [],
          meta: { page, per, totalCount: 0, hasMorePages: false },
          notice:
            "Connect your Are.na Personal Access Token (or specify an Are.na username) to browse followed users, followers, channels, and groups.",
        };
        return NextResponse.json(empty);
      }

      if (!targetRef) {
        const me = await client.me.get();
        targetRef = me.slug || me.id;
        targetUsername = me.slug || null;
      }
    }

    const res =
      relation === "followers"
        ? await client.users.followers(targetRef, {
            page,
            per,
          })
        : await client.users.following(targetRef, {
            page,
            per,
            ...(filterType ? { type: filterType } : {}),
          });

    const users: ArenaRemoteUserProfile[] = [];
    const channels: BridgeRemoteChannelPreview[] = [];
    const groups: ArenaGroupSummary[] = [];

    for (const item of res.data ?? []) {
      if (isArenaUserItem(item)) {
        users.push(normalizeArenaUser(item));
      } else if (isArenaChannelItem(item)) {
        channels.push(normalizeRemoteChannel(item));
      } else if (isArenaGroupItem(item)) {
        groups.push(normalizeArenaGroup(item));
      }
    }

    await annotateRemoteLocalImports({
      viewerUserId,
      channels,
      groups,
    }).catch(() => undefined);

    const payload: ArenaFollowingResponse = {
      connected: client.isAuthenticated,
      targetArenaUsername: targetUsername ?? String(targetRef),
      relation,
      source: "arena_live",
      syncedAt: null,
      users,
      channels,
      groups,
      meta: {
        page: res.meta?.current_page ?? page,
        per: res.meta?.per_page ?? per,
        totalCount:
          res.meta?.total_count ??
          users.length + channels.length + groups.length,
        hasMorePages: Boolean(res.meta?.has_more_pages),
      },
      notice: null,
    };

    return NextResponse.json(payload);
  } catch (error) {
    return arenaBridgeErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  if (!isAllowedCookieOrigin(request)) {
    return NextResponse.json(
      { error: "Cross-origin requests are not permitted." },
      { status: 403 }
    );
  }

  const demoMode = isDemoModeEnabled();

  try {
    const session = demoMode ? null : await getOptionalSession(request);
    if (!demoMode && !session?.user) {
      return NextResponse.json(
        { error: "Sign in to sync your Are.na following and followers." },
        { status: 401 }
      );
    }

    const viewerUserId = session?.user.id ?? null;
    const client = await createArenaV3ClientForUser(viewerUserId, {
      mode: "interactive",
    });

    if (!client.isAuthenticated) {
      return NextResponse.json(
        {
          error:
            "Connect your Are.na Personal Access Token before syncing Following & Followers.",
        },
        { status: 400 }
      );
    }

    let targetRef: string | number | null = null;
    let targetUsername: string | null = null;

    if (demoMode) {
      const demoCred = getDemoArenaConnectionSummary();
      targetRef = demoCred?.arenaUsername ?? demoCred?.arenaUserId ?? null;
      targetUsername = demoCred?.arenaUsername ?? null;
    } else {
      targetRef =
        session?.arenaConnection?.arenaUsername ??
        session?.arenaConnection?.arenaUserId ??
        null;
      targetUsername = session?.arenaConnection?.arenaUsername ?? null;
    }

    if (!targetRef) {
      const me = await client.me.get();
      targetRef = me.slug || me.id;
      targetUsername = me.slug || null;
    }

    const result = await syncArenaSocialGraph({
      userId: viewerUserId,
      client,
      targetRef,
      targetArenaUsername: targetUsername,
    });

    return NextResponse.json({
      ok: true,
      ...result,
    });
  } catch (error) {
    return arenaBridgeErrorResponse(error);
  }
}
