import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { repairDemoSyncedOwnership } from "@/lib/demo-store";
import { repairSyncedOwnershipForUser } from "@/lib/ownership-repair";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin cookie mutation blocked." },
        { status: 403 }
      );
    }

    if (isDemoModeEnabled()) {
      const result = await repairDemoSyncedOwnership();
      return NextResponse.json({
        repaired: true,
        ...result,
      });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        {
          error: "Sign in to repair attribution on synced Are.na items.",
          requiresAuth: true,
        },
        { status: 401 }
      );
    }

    const result = await repairSyncedOwnershipForUser({
      userId: session.user.id,
      myArenaUserId: session.arenaConnection?.arenaUserId ?? null,
      myArenaUsername: session.arenaConnection?.arenaUsername ?? null,
    });

    return NextResponse.json({
      repaired: true,
      ...result,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
