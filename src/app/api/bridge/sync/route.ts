import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { channels } from "@/db/schema";
import { ensureDbAndOwner } from "@/lib/api-helpers";
import { formatArenaBridgeError, isArenaWriteEnabled } from "@/lib/arena-bridge";
import {
  canEditOwnedResource,
  canViewChannel,
  getOptionalSession,
  requireWriteActor,
  resolveArenaTokenForUser,
} from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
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
