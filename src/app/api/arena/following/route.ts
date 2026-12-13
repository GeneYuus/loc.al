import { NextRequest, NextResponse } from "next/server";
import type {
  Channel as ArenaChannel,
  Group as ArenaGroup,
  User as ArenaUser,
} from "@aredotna/sdk";
import {
  formatArenaBridgeError,
  normalizeRemoteChannel,
} from "@/lib/arena-bridge";
import {
  normalizeArenaGroup,
  normalizeArenaUser,
} from "@/lib/arena-mirror";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession } from "@/lib/auth";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import type {
  ArenaFollowingResponse,
  ArenaGroupSummary,
  ArenaRemoteUserProfile,
  BridgeRemoteChannelPreview,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const USERNAME_RE = /^[a-zA-Z0-9._-]{1,120}$/;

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
  const rawType = searchParams.get("type")?.trim();
  const filterType =
    rawType === "User" || rawType === "Channel" || rawType === "Group"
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
    const client = await createArenaV3ClientForUser(session?.user.id ?? null);

    let targetRef: string | number | null = requestedUsername;
    let targetUsername = requestedUsername;

    if (!targetRef) {
      if (!client.isAuthenticated) {
        const empty: ArenaFollowingResponse = {
          connected: false,
          targetArenaUsername: null,
          users: [],
          channels: [],
          groups: [],
          meta: { page, per, totalCount: 0, hasMorePages: false },
          notice:
            "Connect your Are.na Personal Access Token (or specify an Are.na username) to browse followed users, channels, and groups.",
        };
        return NextResponse.json(empty);
      }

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
    }

    const res = await client.users.following(targetRef, {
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

    const payload: ArenaFollowingResponse = {
      connected: client.isAuthenticated,
      targetArenaUsername: targetUsername ?? String(targetRef),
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
    const formatted = formatArenaBridgeError(error);
    return NextResponse.json(
      { error: formatted.message },
      { status: formatted.status }
    );
  }
}
