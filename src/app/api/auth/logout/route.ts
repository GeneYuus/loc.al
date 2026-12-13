import { NextResponse, type NextRequest } from "next/server";
import { apiErrorResponse } from "@/lib/api-helpers";
import {
  clearSessionCookie,
  deleteSessionByToken,
  isAllowedCookieOrigin,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin logout request blocked." },
        { status: 403 }
      );
    }

    const rawToken = request.cookies.get(SESSION_COOKIE_NAME)?.value ?? null;
    if (rawToken) {
      await deleteSessionByToken(rawToken);
    }

    const response = NextResponse.json({ ok: true });
    return clearSessionCookie(response, request);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
