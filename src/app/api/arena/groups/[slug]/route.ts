import { NextRequest, NextResponse } from "next/server";
import type { Block as ArenaBlock, Channel as ArenaChannel } from "@aredotna/sdk";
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
import { getOptionalSession } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { annotateRemoteLocalImports } from "@/lib/local-import-lookup";
import type {
  ArenaGroupDetailResponse,
  ArenaGroupInviteSummary,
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

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await context.params;
    const trimmedSlug = slug.trim();
    if (!SLUG_RE.test(trimmedSlug)) {
      return NextResponse.json(
        { error: "Invalid Are.na group slug." },
        { status: 400 }
      );
    }

    const { searchParams } = new URL(request.url);
    const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
    const per = Math.min(
      Math.max(1, Number(searchParams.get("per") ?? 24) || 24),
      50
    );
    const rawType = searchParams.get("type")?.trim();
    const contentType =
      rawType === "Channel" || rawType === "Block" ? rawType : undefined;

    const demoMode = isDemoModeEnabled();
    if (!demoMode) {
      await ensureDbAndOwner();
    }
    const session = demoMode ? null : await getOptionalSession(request);
    const client = await createArenaV3ClientForUser(session?.user.id ?? null, {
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
      viewerUserId: session?.user.id ?? null,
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
    };

    return NextResponse.json(payload);
  } catch (error) {
    return arenaBridgeErrorResponse(error);
  }
}
