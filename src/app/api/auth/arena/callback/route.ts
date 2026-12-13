import { and, eq, isNull } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { arenaCredentials, users } from "@/db/schema";
import { ensureDbAndOwner } from "@/lib/api-helpers";
import {
  ARENA_OAUTH_NONCE_COOKIE,
  consumeArenaOAuthState,
  exchangeArenaOAuthCode,
  getArenaOAuthRedirectUri,
  renderArenaOAuthCallbackHtml,
  verifyArenaTokenLive,
} from "@/lib/arena-oauth";
import { buildSessionCookieOptions } from "@/lib/auth";
import { encryptSecret } from "@/lib/crypto";
import type { ArenaConnectionSummary } from "@/lib/types";

export const runtime = "nodejs";

function htmlCallbackResponse(
  html: string,
  status: number,
  request: NextRequest
): NextResponse {
  const response = new NextResponse(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
  // Always clear single-use nonce cookie
  response.cookies.set(
    ARENA_OAUTH_NONCE_COOKIE,
    "",
    buildSessionCookieOptions(request, 0)
  );
  return response;
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const state = params.get("state");
  const code = params.get("code");
  const oauthError = params.get("error");
  const oauthErrorDescription = params.get("error_description");
  const nonceCookie = request.cookies.get(ARENA_OAUTH_NONCE_COOKIE)?.value;

  const pending = consumeArenaOAuthState(state, nonceCookie);
  const mode = pending?.mode ?? "popup";

  if (!pending) {
    return htmlCallbackResponse(
      renderArenaOAuthCallbackHtml({
        ok: false,
        error:
          "Authorization state expired or did not match this browser session. Please try connecting Are.na again.",
        mode,
      }),
      400,
      request
    );
  }

  if (oauthError) {
    const message =
      oauthErrorDescription?.trim() ||
      `Are.na authorization declined (${oauthError}).`;
    return htmlCallbackResponse(
      renderArenaOAuthCallbackHtml({
        ok: false,
        error: message,
        mode,
      }),
      400,
      request
    );
  }

  if (!code) {
    return htmlCallbackResponse(
      renderArenaOAuthCallbackHtml({
        ok: false,
        error: "Missing authorization code from Are.na.",
        mode,
      }),
      400,
      request
    );
  }

  try {
    await ensureDbAndOwner();
    const redirectUri = getArenaOAuthRedirectUri(request.url);

    const { accessToken, scope: grantedScope } = await exchangeArenaOAuthCode({
      code,
      codeVerifier: pending.codeVerifier,
      redirectUri,
    });

    const verified = await verifyArenaTokenLive(accessToken, grantedScope);
    const accessTokenEnc = encryptSecret(accessToken);
    const now = new Date();

    const [saved] = await db
      .insert(arenaCredentials)
      .values({
        userId: pending.userId,
        authMethod: "oauth2",
        accessTokenEnc,
        scope: verified.scope,
        arenaUserId: verified.arenaUserId,
        arenaUsername: verified.arenaUsername,
        arenaTier: verified.arenaTier,
        connectedAt: now,
        lastVerifiedAt: now,
      })
      .onConflictDoUpdate({
        target: arenaCredentials.userId,
        set: {
          authMethod: "oauth2",
          accessTokenEnc,
          scope: verified.scope,
          arenaUserId: verified.arenaUserId,
          arenaUsername: verified.arenaUsername,
          arenaTier: verified.arenaTier,
          connectedAt: now,
          lastVerifiedAt: now,
        },
      })
      .returning({
        authMethod: arenaCredentials.authMethod,
        scope: arenaCredentials.scope,
        arenaUserId: arenaCredentials.arenaUserId,
        arenaUsername: arenaCredentials.arenaUsername,
        arenaTier: arenaCredentials.arenaTier,
        connectedAt: arenaCredentials.connectedAt,
        lastVerifiedAt: arenaCredentials.lastVerifiedAt,
      });

    // Link users.arena_user_id if unset and not already claimed by another local user
    try {
      await db
        .update(users)
        .set({ arenaUserId: verified.arenaUserId })
        .where(
          and(eq(users.id, pending.userId), isNull(users.arenaUserId))
        );
    } catch {
      // Unique constraint if another user linked the same Are.na ID; credentials remain valid
    }

    const connection: ArenaConnectionSummary = {
      connected: true,
      authMethod: saved.authMethod,
      scope: saved.scope,
      arenaUserId: saved.arenaUserId ?? null,
      arenaUsername: saved.arenaUsername ?? null,
      arenaTier: saved.arenaTier ?? null,
      connectedAt: saved.connectedAt.toISOString(),
      lastVerifiedAt: saved.lastVerifiedAt.toISOString(),
    };

    return htmlCallbackResponse(
      renderArenaOAuthCallbackHtml({
        ok: true,
        connection,
        mode,
      }),
      200,
      request
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to complete Are.na OAuth connection.";
    return htmlCallbackResponse(
      renderArenaOAuthCallbackHtml({
        ok: false,
        error: message,
        mode,
      }),
      500,
      request
    );
  }
}
