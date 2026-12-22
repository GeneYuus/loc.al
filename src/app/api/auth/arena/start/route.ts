import { NextResponse, type NextRequest } from "next/server";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import {
  ARENA_OAUTH_NONCE_COOKIE,
  createArenaOAuthStart,
  getArenaOAuthRedirectUri,
  isArenaOAuthConfigured,
} from "@/lib/arena-oauth";
import { buildSessionCookieOptions, getOptionalSession } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    if (!isArenaOAuthConfigured()) {
      return NextResponse.json(
        {
          error:
            "Are.na OAuth is not configured on this server (missing ARENA_OAUTH_CLIENT_ID). Use a Personal Access Token (PAT) instead.",
        },
        { status: 400 }
      );
    }

    let userId: string | null = null;
    if (!isDemoModeEnabled()) {
      await ensureDbAndOwner();
      const session = await getOptionalSession(request);
      userId = session?.user.id ?? null;
    }

    const modeParam = request.nextUrl.searchParams.get("mode");
    const mode: "popup" | "redirect" =
      modeParam === "redirect" ? "redirect" : "popup";
    const redirectUri = getArenaOAuthRedirectUri(request.url);

    const { authorizeUrl, nonce } = createArenaOAuthStart({
      userId,
      mode,
      redirectUri,
    });

    const cookieOptions = buildSessionCookieOptions(request, 600);

    if (mode === "popup") {
      const response = NextResponse.json(
        { url: authorizeUrl },
        {
          headers: { "Cache-Control": "no-store" },
        }
      );
      response.cookies.set(ARENA_OAUTH_NONCE_COOKIE, nonce, cookieOptions);
      return response;
    }

    const response = NextResponse.redirect(authorizeUrl, 302);
    response.cookies.set(ARENA_OAUTH_NONCE_COOKIE, nonce, cookieOptions);
    return response;
  } catch (error) {
    return apiErrorResponse(error);
  }
}
