import { eq, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { arenaCredentials, userPreferences, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import {
  getArenaOAuthRedirectUri,
  isArenaOAuthConfigured,
} from "@/lib/arena-oauth";
import {
  createSession,
  DEFAULT_USER_PREFERENCES,
  isAllowedCookieOrigin,
  isPublicRegistrationOpen,
  serializeUserSummary,
  setSessionCookie,
} from "@/lib/auth";
import {
  checkLoginRateLimit,
  clearLoginRateLimit,
  extractClientIp,
  recordLoginFailure,
} from "@/lib/auth-ratelimit";
import { verifyPassword } from "@/lib/crypto";
import type { ArenaConnectionSummary, UserPreferencesSummary } from "@/lib/types";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin login request blocked." },
        { status: 403 }
      );
    }

    const body = (await request.json().catch(() => null)) as {
      username?: unknown;
      password?: unknown;
    } | null;

    const rawUsername =
      typeof body?.username === "string"
        ? body.username.trim().replace(/^@+/, "").toLowerCase()
        : "";
    const password = typeof body?.password === "string" ? body.password : "";

    if (!rawUsername || !password) {
      return NextResponse.json(
        { error: "Username and password are required." },
        { status: 400 }
      );
    }

    const clientIp = extractClientIp(request);
    const rateLimit = await checkLoginRateLimit(clientIp, rawUsername);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error:
            "Too many failed login attempts. Please wait before trying again.",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(rateLimit.retryAfterSeconds),
          },
        }
      );
    }

    await ensureDbAndOwner();

    let [foundUser] = await db
      .select()
      .from(users)
      .where(sql`lower(${users.username}) = ${rawUsername}`)
      .limit(1);

    if (!foundUser) {
      const [linked] = await db
        .select({ user: users })
        .from(arenaCredentials)
        .innerJoin(users, eq(arenaCredentials.userId, users.id))
        .where(sql`lower(${arenaCredentials.arenaUsername}) = ${rawUsername}`)
        .limit(1);
      foundUser = linked?.user;
    }

    if (!foundUser || !foundUser.passwordHash) {
      await recordLoginFailure(clientIp, rawUsername);
      return NextResponse.json(
        { error: "Invalid username or password." },
        { status: 401 }
      );
    }

    const valid = await verifyPassword(password, foundUser.passwordHash);
    if (!valid) {
      await recordLoginFailure(clientIp, rawUsername);
      return NextResponse.json(
        { error: "Invalid username or password." },
        { status: 401 }
      );
    }

    await clearLoginRateLimit(clientIp, rawUsername);

    const now = new Date();
    const [updatedUser] = await db
      .update(users)
      .set({ lastLoginAt: now })
      .where(eq(users.id, foundUser.id))
      .returning();

    const [{ rawToken }, [prefRow], [credRow]] = await Promise.all([
      createSession(foundUser.id),
      db
        .select()
        .from(userPreferences)
        .where(eq(userPreferences.userId, foundUser.id))
        .limit(1),
      db
        .select({
          authMethod: arenaCredentials.authMethod,
          scope: arenaCredentials.scope,
          arenaUserId: arenaCredentials.arenaUserId,
          arenaUsername: arenaCredentials.arenaUsername,
          arenaTier: arenaCredentials.arenaTier,
          connectedAt: arenaCredentials.connectedAt,
          lastVerifiedAt: arenaCredentials.lastVerifiedAt,
        })
        .from(arenaCredentials)
        .where(eq(arenaCredentials.userId, foundUser.id))
        .limit(1),
    ]);

    const preferences: UserPreferencesSummary = prefRow
      ? {
          theme: prefRow.theme,
          defaultChannelView: prefRow.defaultChannelView,
          gridDensity: prefRow.gridDensity,
          showLandingSplash: prefRow.showLandingSplash,
          autoPruneEnabled: prefRow.autoPruneEnabled,
          onlineBlockCap: prefRow.onlineBlockCap,
          pruneHighWater: prefRow.pruneHighWater,
          pruneLowWater: prefRow.pruneLowWater,
          syncIntervalMinutes: prefRow.syncIntervalMinutes,
          pruneIntervalMinutes: prefRow.pruneIntervalMinutes,
          autoSyncNewChannels: prefRow.autoSyncNewChannels,
          discoveryHalfLifeDays: prefRow.discoveryHalfLifeDays,
          discoveryCacheMaxGb: prefRow.discoveryCacheMaxGb,
          minifluxEnabled: prefRow.minifluxEnabled,
        }
      : { ...DEFAULT_USER_PREFERENCES };

    const arenaConnection: ArenaConnectionSummary | null = credRow
      ? {
          connected: true,
          authMethod: credRow.authMethod,
          scope: credRow.scope,
          arenaUserId: credRow.arenaUserId ?? null,
          arenaUsername: credRow.arenaUsername ?? null,
          arenaTier: credRow.arenaTier ?? null,
          connectedAt: credRow.connectedAt.toISOString(),
          lastVerifiedAt: credRow.lastVerifiedAt.toISOString(),
        }
      : null;

    const response = NextResponse.json({
      authenticated: true,
      user: serializeUserSummary(updatedUser ?? foundUser),
      preferences,
      arenaConnection,
      capabilities: {
        registrationOpen: isPublicRegistrationOpen(true),
        hasRegisteredUsers: true,
        arenaOAuthConfigured: isArenaOAuthConfigured(),
        serverArenaTokenConfigured: Boolean(
          process.env.ARENA_ACCESS_TOKEN?.trim()
        ),
        oauthRedirectUri: getArenaOAuthRedirectUri(request.url),
      },
    });

    return setSessionCookie(response, rawToken, request);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
