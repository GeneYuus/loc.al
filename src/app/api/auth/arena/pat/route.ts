import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { arenaCredentials } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { syncLocalUserWithArenaIdentity } from "@/lib/arena-identity";
import { verifyArenaTokenLive } from "@/lib/arena-oauth";
import { syncArenaSocialGraph } from "@/lib/arena-social-sync";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { encryptSecret } from "@/lib/crypto";
import { saveDemoArenaPat } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { syncDemoUserWithArenaIdentity } from "@/lib/demo-store";
import { upgradeOwnedPullMirrorChannelsToBidirectional } from "@/lib/sync-engine";
import type { ArenaConnectionSummary } from "@/lib/types";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin credential update blocked." },
        { status: 403 }
      );
    }

    const body = (await request.json().catch(() => null)) as {
      token?: unknown;
    } | null;
    const rawToken =
      typeof body?.token === "string" ? body.token.trim() : "";

    if (!rawToken || rawToken.length < 10) {
      return NextResponse.json(
        { error: "Paste a valid Are.na Personal Access Token." },
        { status: 400 }
      );
    }

    if (isDemoModeEnabled()) {
      try {
        const saved = await saveDemoArenaPat(rawToken);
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
        return NextResponse.json({
          arenaConnection: saved.arenaConnection,
          warning: saved.warning,
        });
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
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        {
          error: "Sign in to save an Are.na Personal Access Token.",
          requiresAuth: true,
        },
        { status: 401 }
      );
    }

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

    const accessTokenEnc = encryptSecret(rawToken);
    const now = new Date();

    const [saved] = await db
      .insert(arenaCredentials)
      .values({
        userId: session.user.id,
        authMethod: "pat",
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
          authMethod: "pat",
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

    await syncLocalUserWithArenaIdentity({
      userId: session.user.id,
      arenaUserId: verified.arenaUserId,
      arenaUsername: verified.arenaUsername,
      arenaFullName: verified.arenaFullName,
      arenaAvatarUrl: verified.arenaAvatarUrl,
      arenaBio: verified.arenaBio,
    });

    void createArenaV3ClientForUser(session.user.id, { mode: "interactive" })
      .then((client) =>
        client.isAuthenticated
          ? syncArenaSocialGraph({
              userId: session.user.id,
              client,
              targetRef: verified.arenaUsername,
              targetArenaUsername: verified.arenaUsername,
            })
          : undefined
      )
      .catch(() => {});

    if (verified.scope === "write") {
      await upgradeOwnedPullMirrorChannelsToBidirectional(session.user.id);
    }

    const arenaConnection: ArenaConnectionSummary = {
      connected: true,
      authMethod: saved.authMethod,
      scope: saved.scope,
      arenaUserId: saved.arenaUserId ?? null,
      arenaUsername: saved.arenaUsername ?? null,
      arenaTier: saved.arenaTier ?? null,
      connectedAt: saved.connectedAt.toISOString(),
      lastVerifiedAt: saved.lastVerifiedAt.toISOString(),
    };

    const warning =
      verified.scope === "read"
        ? "Connected with read-only scope. Pull mirror and private channel browsing work, but pushing blocks back to Are.na requires a write-scoped token."
        : null;

    return NextResponse.json({
      arenaConnection,
      warning,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
