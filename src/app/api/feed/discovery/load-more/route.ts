import { NextResponse, type NextRequest } from "next/server";
import type { Block as ArenaBlock } from "@aredotna/sdk";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { formatArenaBridgeError } from "@/lib/arena-bridge";
import { normalizeRemoteBlock } from "@/lib/arena-bridge-core";
import { normalizeArenaActivity } from "@/lib/arena-mirror";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { cacheDemoDiscoveryBlocks } from "@/lib/demo-store";
import { cacheViewedArenaBlocks } from "@/lib/discovery-arena";
import type {
  BridgeRemoteBlockPreview,
  DiscoveryLoadMoreResponse,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isArenaBlock(item: unknown): item is ArenaBlock {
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

/**
 * User-initiated on-demand Are.na pagination ("Paginate, Don't Enumerate").
 * Strictly triggered by explicit user click or scroll action; never run by cron.
 */
export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin request blocked." },
        { status: 403 }
      );
    }

    const demoMode = isDemoModeEnabled();
    let actorUserId: string | null = null;

    if (!demoMode) {
      await ensureDbAndOwner();
      const session = await getOptionalSession(request);
      if (!session) {
        return NextResponse.json(
          { error: "Sign in to load more items from Are.na.", requiresAuth: true },
          { status: 401 }
        );
      }
      actorUserId = session.user.id;
    }

    const body = (await request.json().catch(() => ({}))) as {
      nextCursor?: string | null;
      seed?: number;
      mode?: "feed" | "search_random";
    };

    const mode = body.mode === "search_random" ? "search_random" : "feed";
    const nextCursor =
      typeof body.nextCursor === "string" && body.nextCursor.trim().length > 0
        ? body.nextCursor.trim()
        : undefined;

    const client = await createArenaV3ClientForUser(actorUserId);
    if (!client.isAuthenticated) {
      const unconnectedResp: DiscoveryLoadMoreResponse = {
        fetchedCount: 0,
        cachedCount: 0,
        nextArenaCursor: null,
        hasMoreArena: false,
        notice:
          "Connect your Are.na Personal Access Token to load live Are.na items into Discovery.",
      };
      return NextResponse.json(unconnectedResp);
    }

    const cacheBlocks = async (blocks: BridgeRemoteBlockPreview[]) => {
      if (demoMode) {
        const cachedCount = await cacheDemoDiscoveryBlocks(blocks.slice(0, 16));
        return { cachedCount };
      }
      return cacheViewedArenaBlocks(blocks, { maxItems: 16 });
    };

    if (mode === "search_random") {
      const safeSeed =
        typeof body.seed === "number" && Number.isFinite(body.seed)
          ? Math.max(1, Math.trunc(body.seed))
          : Math.floor(Math.random() * 100_000) + 1;

      const searchRes = await client.search.querySafe({
        query: "*",
        type: ["Image", "Link", "Text", "Embed"],
        sort: "random",
        seed: safeSeed,
        per: 16,
      });

      if (searchRes.restricted) {
        const restrictedResp: DiscoveryLoadMoreResponse = {
          fetchedCount: 0,
          cachedCount: 0,
          nextArenaCursor: null,
          hasMoreArena: false,
          premiumRequired: true,
          notice:
            searchRes.notice ??
            "Random Are.na search sampling requires an Are.na Premium account.",
        };
        return NextResponse.json(restrictedResp);
      }

      const blocks = searchRes.data
        .filter(isArenaBlock)
        .map((b) => normalizeRemoteBlock(b));

      const { cachedCount } = await cacheBlocks(blocks);

      const response: DiscoveryLoadMoreResponse = {
        fetchedCount: blocks.length,
        cachedCount,
        nextArenaCursor: null,
        hasMoreArena: Boolean(searchRes.meta.has_more_pages),
        notice:
          cachedCount === 0
            ? "No new blocks returned for this random sample."
            : null,
      };
      return NextResponse.json(response);
    }

    // Default: paginate the signed-in user's live Are.na network feed (excluding own actions)
    let myArenaUserId: number | null = null;
    let myArenaSlug: string | null = null;
    try {
      const me = await client.me.get();
      myArenaUserId = me.id ?? null;
      myArenaSlug = me.slug ?? null;
    } catch {
      // Non-fatal fallback
    }

    const feedRes = await client.me.feed({
      limit: 30,
      ...(nextCursor ? { next: nextCursor } : {}),
    });

    const activities = (feedRes.data ?? []).map((activity) =>
      normalizeArenaActivity(activity)
    );
    const viewedBlocks: BridgeRemoteBlockPreview[] = activities
      .filter((a) => {
        if (!a.block) return false;
        if (
          myArenaUserId !== null &&
          a.actor.id !== null &&
          a.actor.id === myArenaUserId
        ) {
          return false;
        }
        if (
          myArenaSlug &&
          a.actor.slug &&
          a.actor.slug.toLowerCase() === myArenaSlug.toLowerCase()
        ) {
          return false;
        }
        return true;
      })
      .map((a) => a.block!);

    const { cachedCount } = await cacheBlocks(viewedBlocks);

    const response: DiscoveryLoadMoreResponse = {
      fetchedCount: viewedBlocks.length,
      cachedCount,
      nextArenaCursor: feedRes.meta?.next_cursor ?? null,
      hasMoreArena: Boolean(feedRes.meta?.has_more),
      notice:
        cachedCount === 0
          ? "No additional network block items were present on this Are.na feed page."
          : null,
    };
    return NextResponse.json(response);
  } catch (error) {
    const formatted = formatArenaBridgeError(error);
    if (formatted.status !== 500) {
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
    return apiErrorResponse(error);
  }
}
