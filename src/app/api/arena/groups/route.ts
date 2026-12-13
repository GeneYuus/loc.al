import { NextRequest, NextResponse } from "next/server";
import { formatArenaBridgeError } from "@/lib/arena-bridge";
import { normalizeArenaGroup } from "@/lib/arena-mirror";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession } from "@/lib/auth";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import type { ArenaGroupsListResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
  const per = Math.min(
    Math.max(1, Number(searchParams.get("per") ?? 24) || 24),
    50
  );

  const demoMode = isDemoModeEnabled();

  try {
    let actorUserId: string | null = null;
    let arenaUserRef: string | number | null = null;
    let resolvedUsername: string | null = null;

    if (demoMode) {
      const demoCred = getDemoArenaConnectionSummary();
      arenaUserRef = demoCred?.arenaUsername ?? demoCred?.arenaUserId ?? null;
      resolvedUsername = demoCred?.arenaUsername ?? null;
    } else {
      const session = await getOptionalSession(request);
      if (!session) {
        const empty: ArenaGroupsListResponse = {
          connected: false,
          arenaUsername: null,
          groups: [],
          meta: { page, per, totalCount: 0, hasMorePages: false },
          notice: "Sign in and connect your Are.na account to view your Are.na groups.",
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

    const client = await createArenaV3ClientForUser(actorUserId);
    if (!client.isAuthenticated) {
      const empty: ArenaGroupsListResponse = {
        connected: false,
        arenaUsername: null,
        groups: [],
        meta: { page, per, totalCount: 0, hasMorePages: false },
        notice: "Connect your Are.na Personal Access Token to browse your groups.",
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
