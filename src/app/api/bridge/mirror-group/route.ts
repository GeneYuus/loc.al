import { randomUUID } from "node:crypto";
import type { Channel as ArenaChannel } from "@aredotna/sdk";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  arenaBridgeErrorResponse,
  ensureDbAndOwner,
  parseJsonBody,
} from "@/lib/api-helpers";
import { inspectArenaTarget } from "@/lib/arena-bridge";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { isAllowedCookieOrigin, requireWriteActor } from "@/lib/auth";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  upsertDemoArenaChannelAndBlocks,
  upsertDemoMirroredGroup,
} from "@/lib/demo-store";
import { enqueueSyncGroup, RedisUnavailableError } from "@/lib/queue";
import {
  mirrorRemoteGroup,
  normalizeArenaGroupInput,
} from "@/lib/sync-engine";
import { mirrorArenaAvatarToLocal } from "@/lib/arena-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const mirrorGroupSchema = z.object({
  groupInput: z
    .string()
    .trim()
    .min(1, "Provide an Are.na group URL, slug, or ID.")
    .max(512),
  syncMode: z.enum(["pull_mirror", "none"]).default("pull_mirror"),
});

function isArenaChannelItem(item: unknown): item is ArenaChannel {
  return Boolean(
    item &&
      typeof item === "object" &&
      (item as { type?: unknown }).type === "Channel"
  );
}

/**
 * POST /api/bridge/mirror-group
 * Mirrors an Are.na group (metadata, avatar, and all accessible channels)
 * into local storage. Defaults to `pull_mirror` so Autopilot keeps it updated.
 */
export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin cookie mutation blocked." },
        { status: 403 }
      );
    }

    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = mirrorGroupSchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid mirror-group payload.",
        },
        { status: 400 }
      );
    }

    const normalizedGroupInput = normalizeArenaGroupInput(
      parsed.data.groupInput
    );
    if (!normalizedGroupInput) {
      return NextResponse.json(
        { error: "Invalid Are.na group URL, slug, or ID." },
        { status: 400 }
      );
    }

    const syncMode = parsed.data.syncMode;

    if (isDemoModeEnabled()) {
      const client = await createArenaV3ClientForUser(null, {
        mode: "interactive",
      });

      const [remoteGroup, contentsRes] = await Promise.all([
        client.groups.get(normalizedGroupInput),
        client.groups.contents(normalizedGroupInput, {
          page: 1,
          per: 50,
          type: "Channel",
        }),
      ]);

      const remoteChannels = (contentsRes.data ?? []).filter(isArenaChannelItem);
      const demoConn = getDemoArenaConnectionSummary();
      const mirroredChannelIds: string[] = [];

      // Bound per-request demo channel mirroring to keep Preview fast & responsive
      const boundedChannels = remoteChannels.slice(0, 12);
      for (const remoteCh of boundedChannels) {
        try {
          const inspected = await inspectArenaTarget(
            remoteCh.slug || String(remoteCh.id),
            {
              page: 1,
              per: 18,
              refresh: true,
            }
          );
          if (inspected.channel) {
            const upserted = await upsertDemoArenaChannelAndBlocks({
              channel: inspected.channel,
              blocks: inspected.blocks,
              syncMode: "pull_mirror",
              myArenaUserId: demoConn?.arenaUserId ?? null,
              myArenaSlug: demoConn?.arenaUsername ?? null,
            });
            mirroredChannelIds.push(upserted.channel.id);
          }
        } catch {
          // Best-effort per-channel mirror in Demo Mode
        }
      }

      const rawAvatar =
        typeof remoteGroup.avatar === "string" && remoteGroup.avatar.trim()
          ? remoteGroup.avatar.trim()
          : null;
      const mirroredAvatar = rawAvatar
        ? await mirrorArenaAvatarToLocal(rawAvatar).catch(() => rawAvatar)
        : null;

      const rawGroupRecord = remoteGroup as unknown as {
        description?: { markdown?: string | null; plain?: string | null } | string | null;
        user?: { slug?: string | null; name?: string | null } | null;
        owner?: { slug?: string | null; name?: string | null } | null;
      };
      const descriptionMd =
        typeof rawGroupRecord.description === "string"
          ? rawGroupRecord.description
          : (rawGroupRecord.description?.markdown ??
              rawGroupRecord.description?.plain ??
              null);
      const groupOwner = rawGroupRecord.user ?? rawGroupRecord.owner ?? null;

      const group = await upsertDemoMirroredGroup({
        arenaGroupId: remoteGroup.id,
        slug: remoteGroup.slug,
        name: remoteGroup.name,
        descriptionMd,
        avatarPath: mirroredAvatar ?? rawAvatar,
        ownerSlug: groupOwner?.slug ?? null,
        ownerName: groupOwner?.name ?? null,
        memberCount: remoteGroup.counts?.users ?? 0,
        channelCount: Math.max(
          remoteGroup.counts?.channels ?? 0,
          remoteChannels.length
        ),
        bridgeSyncMode: syncMode,
        channelIds: mirroredChannelIds,
      });

      return NextResponse.json(
        {
          jobId: `demo-mirror-group-${randomUUID()}`,
          status: "completed",
          group,
        },
        { status: 200 }
      );
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    try {
      const job = await enqueueSyncGroup({
        userId: writeAuth.actor.id,
        groupSlugOrId: normalizedGroupInput,
        syncMode,
        bypassCache: true,
      });
      return NextResponse.json(
        {
          jobId: job.jobId,
          status: job.state,
          job,
          coalesced: Boolean(job.coalesced),
        },
        { status: 202 }
      );
    } catch (queueErr) {
      if (queueErr instanceof RedisUnavailableError) {
        const result = await mirrorRemoteGroup({
          userId: writeAuth.actor.id,
          groupSlugOrId: normalizedGroupInput,
          syncMode,
          bypassCache: true,
        });
        return NextResponse.json(
          {
            jobId: `inline-mirror-group-${randomUUID()}`,
            status: "completed",
            group: {
              id: result.groupId,
              arenaGroupId: result.arenaGroupId,
              slug: result.slug,
              name: result.name,
              descriptionMd: result.descriptionMd,
              avatarPath: result.avatarPath,
              ownerSlug: result.ownerSlug,
              ownerName: result.ownerName,
              memberCount: result.memberCount,
              channelCount: result.totalChannels,
              mirroredChannelCount: result.mirroredChannels,
              bridgeSyncMode: result.bridgeSyncMode,
              lastSyncedAt: result.syncedAt,
              createdAt: result.syncedAt,
              updatedAt: result.syncedAt,
            },
          },
          { status: 200 }
        );
      }
      throw queueErr;
    }
  } catch (error) {
    return arenaBridgeErrorResponse(error);
  }
}
