import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession } from "@/lib/auth";
import {
  computeNextScheduledRunAt,
  DEFAULT_PRUNE_INTERVAL_MINUTES,
} from "@/lib/autopilot";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { computeTargetPruneCount, getQuotaSummaryForUser } from "@/lib/quota-pruner";
import { ensureDemoStoreLoaded, getDemoSyncStatsAndChannels } from "@/lib/demo-store";
import type { QuotaSummaryResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const cred = getDemoArenaConnectionSummary();
      const [store, { stats }, client] = await Promise.all([
        ensureDemoStoreLoaded(),
        getDemoSyncStatsAndChannels(),
        createArenaV3ClientForUser(null),
      ]);
      const rateLimit = await client.getRateLimitTelemetry();
      const onlineBlockCap = store.preferences.onlineBlockCap ?? 200;
      const pruneHighWater = store.preferences.pruneHighWater ?? 185;
      const pruneLowWater = store.preferences.pruneLowWater ?? 160;
      const pruneIntervalMinutes =
        store.preferences.pruneIntervalMinutes ?? DEFAULT_PRUNE_INTERVAL_MINUTES;
      const activeOnlineLocalCount = stats.ownedSyncedBlocks;
      const { overHighWater, targetPruneCount } = computeTargetPruneCount({
        effectiveOnlineCount: activeOnlineLocalCount,
        pruneHighWater,
        pruneLowWater,
      });

      const connected = Boolean(cred?.connected);
      const writeEnabled = cred?.scope === "write";
      const autoPruneEnabled = Boolean(store.preferences.autoPruneEnabled);

      const demoQuota: QuotaSummaryResponse = {
        connected,
        writeEnabled,
        autoPruneEnabled,
        onlineBlockCap,
        pruneHighWater,
        pruneLowWater,
        activeOnlineLocalCount,
        externalSyncedBlockCount: stats.externalSyncedBlocks,
        remoteMeBlockCount: null,
        effectiveOnlineCount: activeOnlineLocalCount,
        overHighWater,
        targetPruneCount,
        skippedProtectedCount: 0,
        rateLimit,
        nextEligibleQueue: [],
        auditLog: [],
        pruneIntervalMinutes,
        lastAutoPruneAt: null,
        nextAutoPruneAt:
          connected && writeEnabled && autoPruneEnabled
            ? computeNextScheduledRunAt(pruneIntervalMinutes, null)
            : null,
      };
      return NextResponse.json(demoQuota);
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to view your online Are.na block-space quota." },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const skipRemoteProbe =
      searchParams.get("skipRemoteProbe") === "1" ||
      searchParams.get("skipRemoteProbe") === "true";

    const summary = await getQuotaSummaryForUser(session.user.id, {
      skipRemoteCountProbe: skipRemoteProbe,
    });
    return NextResponse.json(summary);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
