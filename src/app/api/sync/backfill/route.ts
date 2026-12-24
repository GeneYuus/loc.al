import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { getBuildRevision } from "@/lib/build-revision";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { backfillDemoVaultMedia } from "@/lib/demo-store";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import { runVaultUpgradeBackfill } from "@/lib/vault-upgrade-backfill";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/sync/backfill
 * On-demand vault maintenance endpoint:
 *  - Purges stale Are.na HTTP caches (L1/L2 Redis + L3 PG)
 *  - Generates missing 24px WebP LQIP blur previews from existing local media on disk (zero network)
 *  - Runs paginated deterministic block classification/GIF-thumb repair
 */
export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin cookie mutation blocked." },
        { status: 403 }
      );
    }

    if (isDemoModeEnabled()) {
      const demoResult = await backfillDemoVaultMedia();
      return NextResponse.json({
        ok: true,
        buildRevision: getBuildRevision(),
        upgraded: false,
        previousRevision: null,
        httpCachePurged: true,
        redisKeysDeleted: 0,
        ...demoResult,
      });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        {
          error: "Sign in to backfill local media previews and clear stale caches.",
          requiresAuth: true,
        },
        { status: 401 }
      );
    }

    const result = await runVaultUpgradeBackfill({
      forceCachePurge: true,
    });
    invalidateMediaAuthCache();

    return NextResponse.json({
      ok: true,
      ...result,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
