import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { arenaCredentials } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { clearDemoArenaPat } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";

export const runtime = "nodejs";

export async function DELETE(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin disconnect request blocked." },
        { status: 403 }
      );
    }

    if (isDemoModeEnabled()) {
      await clearDemoArenaPat();
      return NextResponse.json({ ok: true, arenaConnection: null });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        {
          error: "Sign in to disconnect an Are.na account.",
          requiresAuth: true,
        },
        { status: 401 }
      );
    }

    await db
      .delete(arenaCredentials)
      .where(eq(arenaCredentials.userId, session.user.id));

    return NextResponse.json({ ok: true, arenaConnection: null });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
