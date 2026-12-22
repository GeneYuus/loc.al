import { isNotNull, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { ensureDbAndOwner, sanitizeServerError } from "@/lib/api-helpers";
import {
  getArenaOAuthRedirectUri,
  isArenaOAuthConfigured,
} from "@/lib/arena-oauth";
import {
  DEFAULT_USER_PREFERENCES,
  getOptionalSession,
  isPublicRegistrationOpen,
  serializeUserSummary,
} from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { getDemoAuthMe } from "@/lib/demo-store";
import type { AuthMeResponse } from "@/lib/types";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const arenaOAuthConfigured = isArenaOAuthConfigured();
  const serverArenaTokenConfigured = Boolean(
    process.env.ARENA_ACCESS_TOKEN?.trim()
  );
  const oauthRedirectUri = getArenaOAuthRedirectUri(request.url);

  if (isDemoModeEnabled()) {
    const payload = await getDemoAuthMe();
    return NextResponse.json(
      {
        ...payload,
        capabilities: {
          ...payload.capabilities,
          arenaOAuthConfigured,
          oauthRedirectUri,
        },
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }

  try {
    await ensureDbAndOwner();

    const [session, [registeredCountRow]] = await Promise.all([
      getOptionalSession(request),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(isNotNull(users.passwordHash)),
    ]);

    const hasRegisteredUsers = (registeredCountRow?.count ?? 0) > 0;
    const registrationOpen = isPublicRegistrationOpen(hasRegisteredUsers);

    const payload: AuthMeResponse = {
      authenticated: Boolean(session),
      user: session ? serializeUserSummary(session.user) : null,
      preferences: session
        ? session.preferences
        : { ...DEFAULT_USER_PREFERENCES },
      arenaConnection: session ? session.arenaConnection : null,
      capabilities: {
        registrationOpen,
        hasRegisteredUsers,
        arenaOAuthConfigured,
        serverArenaTokenConfigured,
        oauthRedirectUri,
      },
    };

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const sanitized = sanitizeServerError(error);
    return NextResponse.json(
      {
        authenticated: false,
        user: null,
        preferences: { ...DEFAULT_USER_PREFERENCES },
        arenaConnection: null,
        capabilities: {
          registrationOpen: isPublicRegistrationOpen(false),
          hasRegisteredUsers: false,
          arenaOAuthConfigured,
          serverArenaTokenConfigured,
          oauthRedirectUri,
        },
        dbUnavailable: sanitized.isDbUnavailable,
        error: sanitized.message,
      },
      { status: sanitized.isDbUnavailable ? 503 : sanitized.status }
    );
  }
}
