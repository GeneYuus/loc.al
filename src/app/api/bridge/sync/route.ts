import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { channels } from "@/db/schema";
import { ensureDbAndOwner } from "@/lib/api-helpers";
import {
  formatArenaBridgeError,
  inspectArenaTarget,
  isArenaWriteEnabled,
} from "@/lib/arena-bridge";
import {
  canEditOwnedResource,
  canViewChannel,
  getOptionalSession,
  isAllowedCookieOrigin,
  requireWriteActor,
  resolveArenaTokenForUser,
} from "@/lib/auth";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { upsertDemoArenaChannelAndBlocks } from "@/lib/demo-store";
import {
  enqueueSyncChannel,
  getBridgeJobStatus,
  listRecentBridgeJobs,
  RedisUnavailableError,
} from "@/lib/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const syncChannelSchema = z.object({
  channelInput: z
    .string()
    .trim()
    .min(1, "Provide an Are.na channel URL, slug, or ID.")
    .max(512),
  targetLocalChannelId: z.string().uuid().optional().nullable(),
  syncMode: z.enum(["pull_mirror", "bidirectional"]).default("pull_mirror"),
});

async function resolveViewerWriteEnabled(
  request: NextRequest
): Promise<boolean> {
  try {
    const session = await getOptionalSession(request);
    const resolved = await resolveArenaTokenForUser(session?.user.id ?? null);
    return Boolean(resolved.token && resolved.scope === "write");
  } catch {
    return isArenaWriteEnabled();
  }
}

export async function GET(request: NextRequest) {
  if (isDemoModeEnabled()) {
    return NextResponse.json({
      jobs: [],
      writeEnabled: false,
      demoMode: true,
    });
  }

  const writeEnabled = await resolveViewerWriteEnabled(request);
  try {
    const { searchParams } = new URL(request.url);
    const jobId = searchParams.get("jobId")?.trim();

    if (jobId) {
      const job = await getBridgeJobStatus(jobId);
      if (!job) {
        return NextResponse.json({ error: "Bridge job not found." }, { status: 404 });
      }
      return NextResponse.json({
        job,
        writeEnabled,
      });
    }

    const limit = Math.min(
      Math.max(1, Number(searchParams.get("limit") ?? 15) || 15),
      50
    );
    const jobs = await listRecentBridgeJobs(limit);
    return NextResponse.json({
      jobs,
      writeEnabled,
    });
  } catch (error) {
    if (error instanceof RedisUnavailableError) {
      return NextResponse.json(
        {
          error: error.message,
          redisUnavailable: true,
          writeEnabled,
          jobs: [],
        },
        { status: 503 }
      );
    }

    const formatted = formatArenaBridgeError(error);
    return NextResponse.json(
      { error: formatted.message },
      { status: formatted.status }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      if (!isAllowedCookieOrigin(request)) {
        return NextResponse.json(
          { error: "Cross-origin cookie mutation blocked." },
          { status: 403 }
        );
      }
      const body = await request.json();
      const parsed = syncChannelSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error:
              parsed.error.issues[0]?.message ?? "Invalid sync-channel payload.",
          },
          { status: 400 }
        );
      }

      const inspected = await inspectArenaTarget(parsed.data.channelInput, {
        page: 1,
        per: 24,
      });
      if (!inspected.channel) {
        return NextResponse.json(
          { error: "No Are.na channel found for that input." },
          { status: 404 }
        );
      }

      const demoConn = getDemoArenaConnectionSummary();
      const upserted = await upsertDemoArenaChannelAndBlocks({
        channel: inspected.channel,
        blocks: inspected.blocks,
        syncMode: parsed.data.syncMode,
        myArenaUserId: demoConn?.arenaUserId ?? null,
        myArenaSlug: demoConn?.arenaUsername ?? null,
      });

      const nowIso = new Date().toISOString();
      return NextResponse.json(
        {
          job: {
            jobId: `demo-mirror-${randomUUID()}`,
            type: "sync-channel",
            state: "completed",
            progress: {
              phase: "completed",
              processed: upserted.blocksUpserted,
              total: upserted.blocksUpserted,
              percent: 100,
              message: `Mirrored ${upserted.blocksUpserted} blocks from @${upserted.channel.ownerUsername}/${upserted.channel.slug} (${upserted.channel.isOwnChannel ? "owned" : "external read-only mirror · 0 quota impact"}).`,
            },
            result: {
              localChannelId: upserted.channel.id,
              localChannelSlug: upserted.channel.slug,
              ownerUsername: upserted.channel.ownerUsername,
              arenaChannelId: upserted.channel.arenaChannelId,
              arenaSlug: upserted.channel.arenaSlug,
              syncMode: upserted.channel.bridgeSyncMode,
              syncedBlocks: upserted.blocksUpserted,
              skippedItems: 0,
              lastSyncedAt: upserted.channel.lastSyncedAt ?? nowIso,
            },
            createdAt: nowIso,
            finishedAt: nowIso,
          },
        },
        { status: 202 }
      );
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const body = await request.json();
    const parsed = syncChannelSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid sync-channel payload.",
        },
        { status: 400 }
      );
    }

    if (parsed.data.targetLocalChannelId) {
      const [targetCh] = await db
        .select({
          id: channels.id,
          ownerId: channels.ownerId,
          visibility: channels.visibility,
        })
        .from(channels)
        .where(eq(channels.id, parsed.data.targetLocalChannelId))
        .limit(1);

      if (!targetCh || !canViewChannel(targetCh, writeAuth.actor.id)) {
        return NextResponse.json(
          { error: "Target local channel not found." },
          { status: 404 }
        );
      }

      if (!canEditOwnedResource(targetCh.ownerId, writeAuth.actor)) {
        return NextResponse.json(
          { error: "Only the channel owner can sync into this local channel." },
          { status: 403 }
        );
      }
    }

    if (parsed.data.syncMode === "bidirectional") {
      const resolved = await resolveArenaTokenForUser(writeAuth.actor.id);
      if (!resolved.token || resolved.scope !== "write") {
        return NextResponse.json(
          {
            error:
              resolved.token && resolved.scope === "read"
                ? "Your connected Are.na token is read-only. Reconnect with write scope in /setup for bidirectional sync."
                : "Bidirectional sync requires a connected Are.na write-scoped account in /setup or ARENA_ACCESS_TOKEN on the server.",
          },
          { status: 403 }
        );
      }
    }

    const job = await enqueueSyncChannel({
      channelInput: parsed.data.channelInput,
      targetLocalChannelId: parsed.data.targetLocalChannelId ?? null,
      syncMode: parsed.data.syncMode,
      actorUserId: writeAuth.actor.id,
    });

    return NextResponse.json({ job }, { status: 202 });
  } catch (error) {
    if (error instanceof RedisUnavailableError) {
      return NextResponse.json(
        {
          error: error.message,
          redisUnavailable: true,
        },
        { status: 503 }
      );
    }

    const formatted = formatArenaBridgeError(error);
    return NextResponse.json(
      { error: formatted.message },
      { status: formatted.status }
    );
  }
}
