import { NextRequest, NextResponse } from "next/server";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isValidUuid,
} from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { restoreArchivedConnectionToArena } from "@/lib/quota-pruner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ connectionId: string }> }
) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin restore request blocked." },
        { status: 403 }
      );
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to restore archived blocks back to Are.na." },
        { status: 401 }
      );
    }

    const { connectionId } = await context.params;
    if (!isValidUuid(connectionId)) {
      return NextResponse.json(
        { error: "Invalid connection ID." },
        { status: 400 }
      );
    }

    try {
      const result = await restoreArchivedConnectionToArena({
        userId: session.user.id,
        connectionId,
      });
      return NextResponse.json(result);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Unable to restore archived block to Are.na.";
      const lower = message.toLowerCase();
      if (lower.includes("not found")) {
        return NextResponse.json({ error: message }, { status: 404 });
      }
      if (lower.includes("permission") || lower.includes("write-scoped")) {
        return NextResponse.json({ error: message }, { status: 403 });
      }
      return NextResponse.json({ error: message }, { status: 400 });
    }
  } catch (error) {
    return apiErrorResponse(error);
  }
}
