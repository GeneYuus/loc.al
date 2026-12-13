import { NextRequest, NextResponse } from "next/server";
import { formatArenaBridgeError } from "@/lib/arena-bridge";
import { normalizeArenaActivity } from "@/lib/arena-mirror";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { cacheDemoDiscoveryBlocks } from "@/lib/demo-store";
import { cacheViewedArenaBlocks } from "@/lib/discovery-arena";
import type { ArenaFeedResponse, BridgeRemoteBlockPreview } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const limit = Math.min(
    Math.max(1, Number(searchParams.get("limit") ?? 20) || 20),
    40
  );
  const next = searchParams.get("next")?.trim() || undefined;
  const prev = searchParams.get("prev")?.trim() || undefined;

  const demoMode = isDemoModeEnabled();

  try {
    let actorUserId: string | null = null;
    if (!demoMode) {
      const session = await getOptionalSession(request);
      if (!session) {
        const empty: ArenaFeedResponse = {
          connected: false,
          items: [],
          meta: {
            limit,
            nextCursor: null,
            prevCursor: null,
            hasMore: false,
          },
          notice: "Sign in and connect your Are.na account to stream your live Are.na feed.",
        };
        return NextResponse.json(empty);
      }
      actorUserId = session.user.id;
    }

    const client = await createArenaV3ClientForUser(actorUserId);
    if (!client.isAuthenticated) {
      const empty: ArenaFeedResponse = {
        connected: false,
        items: [],
        meta: {
          limit,
          nextCursor: null,
          prevCursor: null,
          hasMore: false,
        },
        notice: "Connect your Are.na Personal Access Token to stream your live Are.na feed.",
      };
      return NextResponse.json(empty);
    }

    const res = await client.me.feed({ limit, next, prev });
    const items = (res.data ?? []).map((activity) =>
      normalizeArenaActivity(activity)
    );

    // Organically cache viewed Are.na blocks into ephemeral discovery pool (user-driven only)
    const viewedBlocks: BridgeRemoteBlockPreview[] = items
      .map((item) => item.block)
      .filter((block): block is BridgeRemoteBlockPreview => block !== null);
    if (viewedBlocks.length > 0) {
      if (demoMode) {
        await cacheDemoDiscoveryBlocks(viewedBlocks.slice(0, 12)).catch(() => {});
      } else {
        await cacheViewedArenaBlocks(viewedBlocks, { maxItems: 12 }).catch(
          () => {}
        );
      }
    }

    const payload: ArenaFeedResponse = {
      connected: true,
      items,
      meta: {
        limit: res.meta?.limit ?? limit,
        nextCursor: res.meta?.next_cursor ?? null,
        prevCursor: res.meta?.prev_cursor ?? null,
        hasMore: Boolean(res.meta?.has_more),
      },
      notice: null,
    };

    return NextResponse.json(payload);
  } catch (error) {
    const formatted = formatArenaBridgeError(error);
    return NextResponse.json(
      {
        error: formatted.message,
        ...(formatted.retryAfterSeconds
          ? { retryAfterSeconds: formatted.retryAfterSeconds }
          : {}),
      },
      {
        status: formatted.status,
        ...(formatted.retryAfterSeconds
          ? { headers: { "Retry-After": String(formatted.retryAfterSeconds) } }
          : {}),
      }
    );
  }
}
