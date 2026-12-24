import { NextRequest, NextResponse } from "next/server";
import { eq, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { channels } from "@/db/schema";
import {
  arenaBridgeErrorResponse,
  ensureDbAndOwner,
  isValidUuid,
} from "@/lib/api-helpers";
import { syncArenaChannel } from "@/lib/arena-bridge";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import {
  canViewChannel,
  getOptionalSession,
  isAllowedCookieOrigin,
} from "@/lib/auth";
import {
  detectArenaRemoteCollaboratorCanAdd,
  getChannelCollaboratorAccess,
  upsertChannelCollaborator,
} from "@/lib/channel-collaborators";
import { refreshDemoArenaChannel } from "@/lib/demo-arena-sync";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { ensureDemoStoreLoaded } from "@/lib/demo-store";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import { enqueueSyncChannel } from "@/lib/queue";
import { GET as getChannelDetailRoute } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const refreshChannelSchema = z.object({
  sort: z
    .enum([
      "manual",
      "newest",
      "oldest",
      "title",
      "type",
      "origin",
      "connections",
    ])
    .optional()
    .default("manual"),
  dir: z.enum(["asc", "desc"]).optional(),
  per: z.number().int().min(1).max(200).optional().default(48),
  ownerHint: z.string().trim().max(120).optional().nullable(),
});

function buildChannelDetailRequest(
  sourceRequest: NextRequest,
  slug: string,
  opts: {
    sort: string;
    dir?: string;
    per: number;
    ownerHint?: string | null;
    refreshRemote?: boolean;
  }
): NextRequest {
  const url = new URL(sourceRequest.url);
  url.pathname = `/api/channels/${encodeURIComponent(slug)}`;
  url.search = "";
  url.searchParams.set("page", "1");
  url.searchParams.set("per", String(opts.per));
  url.searchParams.set("sort", opts.sort);
  if (opts.dir) {
    url.searchParams.set("dir", opts.dir);
  }
  if (opts.ownerHint) {
    url.searchParams.set("owner", opts.ownerHint);
  }
  if (opts.refreshRemote) {
    url.searchParams.set("refresh", "1");
  }

  const headers = new Headers();
  const cookie = sourceRequest.headers.get("cookie");
  if (cookie) {
    headers.set("cookie", cookie);
  }
  const authorization = sourceRequest.headers.get("authorization");
  if (authorization) {
    headers.set("authorization", authorization);
  }

  return new NextRequest(url.toString(), {
    method: "GET",
    headers,
  });
}

function formatRefreshMessage(params: {
  syncedBlocks: number;
  updatedPositions?: number;
  partialSync?: boolean;
}): string {
  const parts: string[] = [];
  if (params.syncedBlocks > 0) {
    parts.push(
      `Synced ${params.syncedBlocks} new or updated ${params.syncedBlocks === 1 ? "block" : "blocks"}`
    );
  }
  if (params.updatedPositions && params.updatedPositions > 0) {
    parts.push(
      `aligned ${params.updatedPositions} ${params.updatedPositions === 1 ? "position" : "positions"}`
    );
  }
  if (parts.length === 0) {
    return params.partialSync
      ? "Top of board up to date · syncing deeper pages in background."
      : "Board up to date with Are.na.";
  }
  const summary = parts.join(" · ");
  return params.partialSync
    ? `${summary} · deeper pages syncing in background.`
    : `${summary}.`;
}

/**
 * POST /api/channels/[slug]/refresh
 * Performs an immediate, cache-bypassing live pull from Are.na for a single
 * board and returns the refreshed ChannelDetail payload in one round trip.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin cookie mutation blocked." },
        { status: 403 }
      );
    }

    const { slug } = await context.params;
    let rawBody: unknown = {};
    try {
      rawBody = await request.json();
    } catch {
      rawBody = {};
    }

    const parsed = refreshChannelSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid refresh options." },
        { status: 400 }
      );
    }

    const { sort, dir, per, ownerHint } = parsed.data;

    if (isDemoModeEnabled()) {
      const store = await ensureDemoStoreLoaded();
      const localDemoChannel = store.channels.find(
        (c) => c.slug === slug || c.id === slug
      );

      if (!localDemoChannel) {
        // Live remote unmirrored Are.na board: fetch directly bypassing cache
        const detailReq = buildChannelDetailRequest(request, slug, {
          sort,
          dir,
          per,
          ownerHint,
          refreshRemote: true,
        });
        const detailRes = await getChannelDetailRoute(detailReq, {
          params: Promise.resolve({ slug }),
        });
        if (!detailRes.ok) {
          return detailRes;
        }
        const payload = (await detailRes.json()) as Record<string, unknown>;
        return NextResponse.json({
          ...payload,
          refreshSummary: {
            syncedBlocks: 0,
            updatedPositions: 0,
            partialSync: false,
            lastSyncedAt: new Date().toISOString(),
            message: "Refreshed live from Are.na.",
          },
        });
      }

      const arenaTarget =
        localDemoChannel.arenaSlug || localDemoChannel.arenaChannelId;
      if (!arenaTarget) {
        return NextResponse.json(
          {
            error:
              "This channel is local-only and not linked to an Are.na board.",
          },
          { status: 400 }
        );
      }

      const refreshed = await refreshDemoArenaChannel({
        channelIdentifier: arenaTarget,
        syncMode:
          localDemoChannel.bridgeSyncMode === "bidirectional"
            ? "bidirectional"
            : "pull_mirror",
        per: Math.min(50, Math.max(per, 48)),
      });

      const detailReq = buildChannelDetailRequest(
        request,
        refreshed.channelSlug,
        {
          sort,
          dir,
          per,
          ownerHint,
        }
      );
      const detailRes = await getChannelDetailRoute(detailReq, {
        params: Promise.resolve({ slug: refreshed.channelSlug }),
      });
      if (!detailRes.ok) {
        return detailRes;
      }
      const payload = (await detailRes.json()) as Record<string, unknown>;
      return NextResponse.json({
        ...payload,
        refreshSummary: {
          syncedBlocks: refreshed.newBlocksCount,
          updatedPositions: refreshed.updatedPositionsCount,
          partialSync: false,
          lastSyncedAt: refreshed.lastSyncedAt,
          message: formatRefreshMessage({
            syncedBlocks: refreshed.newBlocksCount,
            updatedPositions: refreshed.updatedPositionsCount,
            partialSync: false,
          }),
        },
      });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;

    const normalizedSlug = slug.trim().toLowerCase();
    const condition = isValidUuid(slug)
      ? eq(channels.id, slug)
      : or(
          eq(channels.slug, slug),
          sql`lower(${channels.arenaSlug}) = ${normalizedSlug}`
        );
    const [localChannel] = await db
      .select()
      .from(channels)
      .where(condition)
      .limit(1);

    if (!localChannel) {
      // Unmirrored remote Are.na board: bypass L1/L2/L3 cache live
      const detailReq = buildChannelDetailRequest(request, slug, {
        sort,
        dir,
        per,
        ownerHint,
        refreshRemote: true,
      });
      const detailRes = await getChannelDetailRoute(detailReq, {
        params: Promise.resolve({ slug }),
      });
      if (!detailRes.ok) {
        return detailRes;
      }
      const payload = (await detailRes.json()) as Record<string, unknown>;
      return NextResponse.json({
        ...payload,
        refreshSummary: {
          syncedBlocks: 0,
          updatedPositions: 0,
          partialSync: false,
          lastSyncedAt: new Date().toISOString(),
          message: "Refreshed live from Are.na.",
        },
      });
    }

    const isOwner = viewerId !== null && localChannel.ownerId === viewerId;
    let collabAccess =
      !isOwner && viewerId
        ? await getChannelCollaboratorAccess(localChannel.id, viewerId)
        : { isCollaborator: false, canAddBlocks: false };

    // On-demand live Are.na self-heal for already-mirrored private collaborator channels
    // on upgraded DBs where channel_collaborators started empty.
    if (
      !isOwner &&
      !collabAccess.isCollaborator &&
      viewerId &&
      localChannel.visibility === "private" &&
      typeof localChannel.arenaChannelId === "number"
    ) {
      try {
        const liveClient = await createArenaV3ClientForUser(viewerId, {
          mode: "interactive",
          maxRetries: 0,
          timeoutMs: 4_000,
        });
        if (liveClient) {
          const remoteCh = await liveClient.channels.get(
            localChannel.arenaChannelId
          );
          if (remoteCh && remoteCh.id === localChannel.arenaChannelId) {
            const canAdd = detectArenaRemoteCollaboratorCanAdd(
              remoteCh as unknown as Parameters<
                typeof detectArenaRemoteCollaboratorCanAdd
              >[0],
              { fromUserProfileContents: true }
            );
            await upsertChannelCollaborator({
              channelId: localChannel.id,
              userId: viewerId,
              canAddBlocks: canAdd,
              source: "arena_self_heal",
            });
            invalidateMediaAuthCache();
            collabAccess = { isCollaborator: true, canAddBlocks: canAdd };
          }
        }
      } catch {
        // Fail closed: keep channel hidden if Are.na rejects access or times out
      }
    }

    if (
      !canViewChannel(
        { ...localChannel, isCollaborator: collabAccess.isCollaborator },
        viewerId
      )
    ) {
      return NextResponse.json({ error: "Channel not found." }, { status: 404 });
    }

    if (!session) {
      return NextResponse.json(
        { error: "Sign in to refresh this board from Are.na." },
        { status: 401 }
      );
    }

    const arenaIdentifier =
      localChannel.arenaSlug ||
      (localChannel.arenaChannelId !== null
        ? String(localChannel.arenaChannelId)
        : null);
    if (!arenaIdentifier) {
      return NextResponse.json(
        {
          error:
            "This channel is local-only and not linked to an Are.na board.",
        },
        { status: 400 }
      );
    }

    const effectiveSyncMode: "pull_mirror" | "bidirectional" =
      localChannel.bridgeSyncMode === "bidirectional" &&
      localChannel.ownerId === session.user.id
        ? "bidirectional"
        : "pull_mirror";

    // Synchronous top-of-board live pull bypassing Are.na HTTP caches.
    // Pulls up to 3 pages (150 blocks) inline; larger boards opportunistically
    // queue a background full sweep for deeper pages without delaying the UI.
    const syncRes = await syncArenaChannel({
      channelInput: arenaIdentifier,
      targetLocalChannelId: localChannel.id,
      syncMode: effectiveSyncMode,
      actorUserId: session.user.id,
      forceChannelRefresh: true,
      bypassCache: true,
      mode: "interactive",
      maxPages: 3,
    });

    if (syncRes.partialSync) {
      void enqueueSyncChannel({
        channelInput: arenaIdentifier,
        targetLocalChannelId: localChannel.id,
        syncMode: effectiveSyncMode,
        actorUserId: session.user.id,
        bypassCache: true,
      }).catch(() => undefined);
    }

    const detailReq = buildChannelDetailRequest(
      request,
      syncRes.localChannelSlug,
      {
        sort,
        dir,
        per,
        ownerHint,
      }
    );
    const detailRes = await getChannelDetailRoute(detailReq, {
      params: Promise.resolve({ slug: syncRes.localChannelSlug }),
    });
    if (!detailRes.ok) {
      return detailRes;
    }
    const payload = (await detailRes.json()) as Record<string, unknown>;
    return NextResponse.json({
      ...payload,
      refreshSummary: {
        syncedBlocks: syncRes.syncedBlocks,
        updatedPositions: 0,
        partialSync: Boolean(syncRes.partialSync),
        lastSyncedAt: syncRes.lastSyncedAt,
        message: formatRefreshMessage({
          syncedBlocks: syncRes.syncedBlocks,
          partialSync: Boolean(syncRes.partialSync),
        }),
      },
    });
  } catch (error) {
    return arenaBridgeErrorResponse(error);
  }
}
