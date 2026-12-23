import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { arenaCredentials, syncRuns } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { invalidateArenaHttpCacheForScope } from "@/lib/arena-http-cache";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { runDemoArenaSync } from "@/lib/demo-arena-sync";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { enqueueUserSyncJob, RedisUnavailableError } from "@/lib/queue";
import {
  canRunPushSyncForScope,
  findActiveSyncRunForUser,
  READ_ONLY_PUSH_SKIP_NOTICE,
} from "@/lib/sync-engine";
import type { SyncRunSummary } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const triggerSyncSchema = z.object({
  direction: z.enum(["pull", "push", "bidirectional"]).default("bidirectional"),
  forceFull: z.boolean().optional().default(false),
  bypassCache: z.boolean().optional().default(true),
});

function serializeSyncRun(row: typeof syncRuns.$inferSelect): SyncRunSummary {
  return {
    id: row.id,
    userId: row.userId,
    direction: row.direction,
    status: row.status,
    channelsSynced: row.channelsSynced,
    blocksPulled: row.blocksPulled,
    blocksPushed: row.blocksPushed,
    mediaArchived: row.mediaArchived,
    errorSummary: row.errorSummary,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin cookie mutation blocked." },
        { status: 403 }
      );
    }

    let rawBody: unknown = {};
    try {
      rawBody = await request.json();
    } catch {
      rawBody = {};
    }

    const parsed = triggerSyncSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid sync request." },
        { status: 400 }
      );
    }

    if (isDemoModeEnabled()) {
      const demoCred = getDemoArenaConnectionSummary();
      if (!demoCred?.connected) {
        return NextResponse.json(
          {
            error:
              "Connect your Are.na Personal Access Token first to sync your channels and blocks.",
          },
          { status: 400 }
        );
      }

      const { direction, forceFull } = parsed.data;
      if (direction === "push" && demoCred.scope !== "write") {
        return NextResponse.json({
          skipped: true,
          coalesced: false,
          notice: READ_ONLY_PUSH_SKIP_NOTICE,
          run: null,
          job: null,
        });
      }

      try {
        const result = await runDemoArenaSync(direction, { forceFull });
        return NextResponse.json({
          skipped: false,
          coalesced: Boolean(result.coalesced),
          notice: result.notice,
          run: result.run,
          job: null,
        });
      } catch (syncErr) {
        return NextResponse.json(
          {
            error:
              syncErr instanceof Error
                ? syncErr.message
                : "Could not sync from Are.na.",
          },
          { status: 502 }
        );
      }
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to your loc.al account to trigger Are.na sync." },
        { status: 401 }
      );
    }

    const [cred] = await db
      .select({
        userId: arenaCredentials.userId,
        scope: arenaCredentials.scope,
        arenaUsername: arenaCredentials.arenaUsername,
      })
      .from(arenaCredentials)
      .where(eq(arenaCredentials.userId, session.user.id))
      .limit(1);

    if (!cred) {
      return NextResponse.json(
        {
          error:
            "No Are.na account is connected. Connect via OAuth or Personal Access Token in /setup first.",
        },
        { status: 400 }
      );
    }

    const { direction, forceFull, bypassCache } = parsed.data;
    const scopeCheck = canRunPushSyncForScope(cred.scope);

    if (direction === "push" && !scopeCheck.allowed) {
      return NextResponse.json({
        skipped: true,
        notice: scopeCheck.notice ?? READ_ONLY_PUSH_SKIP_NOTICE,
        run: null,
        job: null,
      });
    }

    const notice =
      direction === "bidirectional" && !scopeCheck.allowed
        ? (scopeCheck.notice ?? READ_ONLY_PUSH_SKIP_NOTICE)
        : null;

    if (bypassCache) {
      await invalidateArenaHttpCacheForScope(session.user.id, [
        "/v3/users/",
        "/v3/channels/",
      ]).catch(() => {});
    }

    // Single-flight guard: reuse any active/queued sync run instead of double syncing
    const activeRun = await findActiveSyncRunForUser(session.user.id);
    if (activeRun) {
      return NextResponse.json(
        {
          skipped: false,
          coalesced: true,
          notice: "Sync already in progress — reusing active run.",
          run: serializeSyncRun(activeRun),
          job: null,
        },
        { status: 200 }
      );
    }

    const [runRow] = await db
      .insert(syncRuns)
      .values({
        userId: session.user.id,
        direction,
        status: "queued",
      })
      .returning();

    try {
      const job = await enqueueUserSyncJob(direction, {
        userId: session.user.id,
        syncRunId: runRow.id,
        forceFull,
        bypassCache,
      });

      if (job.coalesced) {
        await db
          .update(syncRuns)
          .set({
            status: "completed",
            errorSummary: "Coalesced onto existing active sync job.",
            finishedAt: new Date(),
          })
          .where(eq(syncRuns.id, runRow.id));

        return NextResponse.json(
          {
            skipped: false,
            coalesced: true,
            notice: "Sync already in progress — reusing active run.",
            run: serializeSyncRun(runRow),
            job,
          },
          { status: 200 }
        );
      }

      return NextResponse.json(
        {
          skipped: false,
          coalesced: false,
          notice,
          run: serializeSyncRun(runRow),
          job,
        },
        { status: 202 }
      );
    } catch (err) {
      const failureMessage =
        err instanceof Error ? err.message : "Unable to enqueue sync job.";
      await db
        .update(syncRuns)
        .set({
          status: "failed",
          errorSummary: failureMessage,
          finishedAt: new Date(),
        })
        .where(eq(syncRuns.id, runRow.id));

      if (err instanceof RedisUnavailableError) {
        return NextResponse.json({ error: err.message }, { status: 503 });
      }
      throw err;
    }
  } catch (error) {
    return apiErrorResponse(error);
  }
}
