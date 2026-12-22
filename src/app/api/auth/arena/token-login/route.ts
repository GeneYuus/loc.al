import { NextResponse, type NextRequest } from "next/server";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { bootstrapOwnerFromArenaIdentity } from "@/lib/arena-auth-bootstrap";
import {
  getArenaOAuthRedirectUri,
  isArenaOAuthConfigured,
  verifyArenaTokenLive,
} from "@/lib/arena-oauth";
import { syncArenaSocialGraph } from "@/lib/arena-social-sync";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import {
  buildSessionCookieOptions,
  createSession,
  isAllowedCookieOrigin,
  isPublicRegistrationOpen,
  serializeUserSummary,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";
import {
  clearDemoArenaPat,
  saveDemoArenaPat,
} from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  getDemoAuthMe,
  syncDemoUserWithArenaIdentity,
} from "@/lib/demo-store";
import type { AuthMeResponse } from "@/lib/types";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin token sign-in blocked." },
        { status: 403 }
      );
    }

    const body = (await request.json().catch(() => null)) as {
      token?: unknown;
      allowReadOnly?: unknown;
    } | null;

    const rawToken =
      typeof body?.token === "string" ? body.token.trim() : "";
    const allowReadOnly = body?.allowReadOnly === true;

    if (!rawToken || rawToken.length < 10) {
      return NextResponse.json(
        { error: "Paste a valid Are.na Personal Access Token." },
        { status: 400 }
      );
    }

    const oauthRedirectUri = getArenaOAuthRedirectUri(request.url);

    // Demo Mode branch (.loc-al-demo/)
    if (isDemoModeEnabled()) {
      let saved;
      try {
        saved = await saveDemoArenaPat(rawToken);
      } catch (verifyErr) {
        return NextResponse.json(
          {
            error:
              verifyErr instanceof Error
                ? verifyErr.message
                : "Could not verify token with Are.na.",
          },
          { status: 400 }
        );
      }

      if (saved.arenaConnection.scope !== "write" && !allowReadOnly) {
        await clearDemoArenaPat();
        return NextResponse.json(
          {
            error:
              "This token is read-only. Create a Personal Access Token with Read & Write access on Are.na so loc.al can sync both ways.",
            code: "READ_ONLY_TOKEN",
          },
          { status: 400 }
        );
      }

      await syncDemoUserWithArenaIdentity({
        arenaUsername: saved.arenaConnection.arenaUsername,
        arenaFullName: saved.arenaFullName ?? null,
        arenaAvatarUrl: saved.arenaAvatarUrl ?? null,
        arenaBio: saved.arenaBio ?? null,
      });

      const demoTargetRef =
        saved.arenaConnection.arenaUsername ?? saved.arenaConnection.arenaUserId;
      if (demoTargetRef) {
        void createArenaV3ClientForUser(null, { mode: "interactive" })
          .then((client) =>
            client.isAuthenticated
              ? syncArenaSocialGraph({
                  userId: null,
                  client,
                  targetRef: demoTargetRef,
                  targetArenaUsername: saved.arenaConnection.arenaUsername,
                })
              : undefined
          )
          .catch(() => {});
      }

      const snapshot = await getDemoAuthMe();
      const responsePayload: AuthMeResponse & {
        initialSyncTriggered: boolean;
        warning: string | null;
      } = {
        ...snapshot,
        authenticated: true,
        capabilities: {
          ...snapshot.capabilities,
          arenaOAuthConfigured: isArenaOAuthConfigured(),
          oauthRedirectUri,
        },
        initialSyncTriggered: true,
        warning: saved.warning,
      };

      return NextResponse.json(responsePayload, {
        headers: { "Cache-Control": "no-store" },
      });
    }

    // PostgreSQL production branch
    await ensureDbAndOwner();

    let verified;
    try {
      verified = await verifyArenaTokenLive(rawToken);
    } catch (verifyErr) {
      return NextResponse.json(
        {
          error:
            verifyErr instanceof Error
              ? verifyErr.message
              : "Could not verify token with Are.na.",
        },
        { status: 400 }
      );
    }

    if (verified.scope !== "write" && !allowReadOnly) {
      return NextResponse.json(
        {
          error:
            "This token only has read access. Generate a Read & Write Personal Access Token on Are.na to sign in with full two-way sync.",
          code: "READ_ONLY_TOKEN",
        },
        { status: 400 }
      );
    }

    const { user, arenaConnection, preferences } =
      await bootstrapOwnerFromArenaIdentity({
        authMethod: "pat",
        accessToken: rawToken,
        verified,
      });

    const { rawToken: sessionToken } = await createSession(user.id);

    const payload: AuthMeResponse & {
      initialSyncTriggered: boolean;
      warning: string | null;
    } = {
      authenticated: true,
      user: serializeUserSummary(user),
      preferences,
      arenaConnection,
      capabilities: {
        registrationOpen: isPublicRegistrationOpen(true),
        hasRegisteredUsers: true,
        arenaOAuthConfigured: isArenaOAuthConfigured(),
        serverArenaTokenConfigured: Boolean(
          process.env.ARENA_ACCESS_TOKEN?.trim()
        ),
        oauthRedirectUri,
      },
      initialSyncTriggered: true,
      warning:
        verified.scope === "read"
          ? "Signed in with read-only access. Pull sync and browsing work, but pushing blocks back to Are.na requires a Read & Write token."
          : null,
    };

    const response = NextResponse.json(payload, {
      headers: { "Cache-Control": "no-store" },
    });
    response.cookies.set(
      SESSION_COOKIE_NAME,
      sessionToken,
      buildSessionCookieOptions(request)
    );

    return response;
  } catch (error) {
    return apiErrorResponse(error);
  }
}
