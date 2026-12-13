import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession } from "@/lib/auth";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { getDemoSyncStatsAndChannels } from "@/lib/demo-store";
import { getQuotaSummaryForUser } from "@/lib/quota-pruner";
import type { QuotaSummaryResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const cred = getDemoArenaConnectionSummary();
      const [{ stats }, client] = await Promise.all([
        getDemoSyncStatsAndChannels(),
        createArenaV3ClientForUser(null),
      ]);
      const rateLimit = await client.getRateLimitTelemetry();
      const demoQuota: QuotaSummaryResponse = {
        connected: Boolean(cred?.connected),
        writeEnabled: cred?.scope === "write",
        autoPruneEnabled: false,
        onlineBlockCap: 200,
        pruneHighWater: 185,
        pruneLowWater: 150,
        activeOnlineLocalCount: stats.syncedBlocks,
        remoteMeBlockCount: null,
        effectiveOnlineCount: stats.syncedBlocks,
        overHighWater: false,
        targetPruneCount: 0,
        skippedProtectedCount: 0,
        rateLimit,
        nextEligibleQueue: [],
        auditLog: [],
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

    const summary = await getQuotaSummaryForUser(session.user.id);
    return NextResponse.json(summary);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
