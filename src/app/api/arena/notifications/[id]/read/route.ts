import { NextRequest, NextResponse } from "next/server";
import { formatArenaBridgeError } from "@/lib/arena-bridge";
import { normalizeArenaNotification } from "@/lib/arena-mirror";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to manage notifications." },
        { status: 401 }
      );
    }

    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin cookie mutation blocked." },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return NextResponse.json(
        { error: "Invalid notification ID." },
        { status: 400 }
      );
    }

    const client = await createArenaV3ClientForUser(session.user.id);
    if (!client.isAuthenticated) {
      return NextResponse.json(
        { error: "Connect your Are.na account first." },
        { status: 400 }
      );
    }

    const result = await client.me.markNotificationRead(numericId);
    return NextResponse.json({
      ok: true,
      unreadCount: result?.meta?.notifications ?? 0,
      notification: result?.data
        ? normalizeArenaNotification(result.data)
        : null,
    });
  } catch (error) {
    const formatted = formatArenaBridgeError(error);
    return NextResponse.json(
      { error: formatted.message },
      { status: formatted.status }
    );
  }
}
