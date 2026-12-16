import { NextRequest, NextResponse } from "next/server";
import { arenaBridgeErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";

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
      return NextResponse.json(
        { error: "Marking Are.na notifications read is unavailable in preview mode." },
        { status: 403 }
      );
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to manage notifications." },
        { status: 401 }
      );
    }

    const client = await createArenaV3ClientForUser(session.user.id, {
      mode: "interactive",
    });
    if (!client.isAuthenticated) {
      return NextResponse.json(
        { error: "Connect your Are.na account first." },
        { status: 400 }
      );
    }

    if (!client.writeEnabled) {
      return NextResponse.json(
        {
          error:
            "Your connected Are.na token is read-only. Reconnect with Write scope to mark notifications read.",
        },
        { status: 403 }
      );
    }

    const result = await client.me.markAllNotificationsRead();
    return NextResponse.json({
      ok: true,
      unreadCount: result?.meta?.notifications ?? 0,
    });
  } catch (error) {
    return arenaBridgeErrorResponse(error);
  }
}
