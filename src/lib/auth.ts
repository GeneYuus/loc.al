import { and, desc, eq, gt, ne, or, sql, type SQL } from "drizzle-orm";
import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import {
  arenaCredentials,
  blocks,
  channels,
  userPreferences,
  userSessions,
  users,
  type User,
} from "@/db/schema";
import { ensureDbAndOwner } from "@/lib/db-bootstrap";
import {
  resolveArenaTokenForUser,
  type ResolvedArenaToken,
} from "@/lib/arena-credentials";
import { syncLocalUserWithArenaIdentity } from "@/lib/arena-identity";
import { generateOpaqueToken, sha256Hex } from "@/lib/crypto";
import {
  applyCorsHeaders,
  buildLocalApiCorsHeaders,
  verifyLocalApiKey,
} from "@/lib/local-api-auth";
import {
  buildSessionCookieOptions,
  canConnectToChannel,
  canEditOwnedResource,
  canMutateOwnedResource,
  canViewChannel,
  computeBlockOwnershipAndCapabilities,
  DEFAULT_USER_PREFERENCES,
  isAllowedCookieOrigin,
  isHttpsRequest,
  isPublicRegistrationOpen,
  LEGACY_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  type SessionCookieOptions,
} from "./auth-policy";
import type {
  ArenaConnectionSummary,
  UserPreferencesSummary,
  UserSummary,
} from "@/lib/types";

export {
  buildSessionCookieOptions,
  canConnectToChannel,
  canEditOwnedResource,
  canMutateOwnedResource,
  canViewChannel,
  computeBlockOwnershipAndCapabilities,
  DEFAULT_USER_PREFERENCES,
  isAllowedCookieOrigin,
  isHttpsRequest,
  isPublicRegistrationOpen,
  LEGACY_SESSION_COOKIE_NAME,
  resolveArenaTokenForUser,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  type ResolvedArenaToken,
  type SessionCookieOptions,
};

export interface SessionContext {
  sessionId: string;
  user: User;
  preferences: UserPreferencesSummary;
  arenaConnection: ArenaConnectionSummary | null;
}

export type WriteActorResult =
  | {
      ok: true;
      actor: User;
      viaApiKey: boolean;
      corsHeaders: Record<string, string>;
    }
  | {
      ok: false;
      response: NextResponse;
    };

export function setSessionCookie(
  response: NextResponse,
  rawToken: string,
  request: { headers: Headers; url?: string }
): NextResponse {
  response.cookies.set(
    SESSION_COOKIE_NAME,
    rawToken,
    buildSessionCookieOptions(request, SESSION_TTL_SECONDS)
  );
  return response;
}

export function clearSessionCookie(
  response: NextResponse,
  request: { headers: Headers; url?: string }
): NextResponse {
  const clearOpts = buildSessionCookieOptions(request, 0);
  response.cookies.set(SESSION_COOKIE_NAME, "", clearOpts);
  response.cookies.set(LEGACY_SESSION_COOKIE_NAME, "", clearOpts);
  return response;
}

export function serializeUserSummary(user: User): UserSummary {
  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName ?? null,
    avatarPath: user.avatarPath ?? null,
    bio: user.bio ?? null,
    isLocalOwner: user.isLocalOwner,
    role: user.role,
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
  };
}

export async function createSession(userId: string): Promise<{
  rawToken: string;
  expiresAt: Date;
}> {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);

  await db.insert(userSessions).values({
    userId,
    tokenHash,
    expiresAt,
  });

  return { rawToken, expiresAt };
}

export async function deleteSessionByToken(
  rawToken: string | null | undefined
): Promise<void> {
  if (!rawToken) return;
  const tokenHash = sha256Hex(rawToken);
  await db.delete(userSessions).where(eq(userSessions.tokenHash, tokenHash));
}

async function readRawSessionCookie(
  request?: NextRequest
): Promise<string | null> {
  if (request) {
    return (
      request.cookies.get(SESSION_COOKIE_NAME)?.value ??
      request.cookies.get(LEGACY_SESSION_COOKIE_NAME)?.value ??
      null
    );
  }
  try {
    const store = await cookies();
    return (
      store.get(SESSION_COOKIE_NAME)?.value ??
      store.get(LEGACY_SESSION_COOKIE_NAME)?.value ??
      null
    );
  } catch {
    return null;
  }
}

/**
 * Loads the current authenticated user session if a valid, non-expired `loc_al_session`
 * (or legacy `localna_session`) cookie is present. Never throws or redirects for guests (returns `null`).
 * Strictly omits secret columns (`passwordHash`, `accessTokenEnc`) from client-bound fields.
 */
export async function getOptionalSession(
  request?: NextRequest
): Promise<SessionContext | null> {
  const rawToken = await readRawSessionCookie(request);
  if (!rawToken) {
    return null;
  }

  const tokenHash = sha256Hex(rawToken);
  const now = new Date();

  const [sessionRow] = await db
    .select({
      sessionId: userSessions.id,
      user: users,
    })
    .from(userSessions)
    .innerJoin(users, eq(userSessions.userId, users.id))
    .where(
      and(
        eq(userSessions.tokenHash, tokenHash),
        gt(userSessions.expiresAt, now)
      )
    )
    .limit(1);

  if (!sessionRow) {
    return null;
  }

  const [[prefRow], [credRow]] = await Promise.all([
    db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, sessionRow.user.id))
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
      .where(eq(arenaCredentials.userId, sessionRow.user.id))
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

  let resolvedUser = sessionRow.user;
  if (
    credRow?.arenaUsername &&
    credRow.arenaUsername.trim() &&
    credRow.arenaUsername.trim() !== resolvedUser.username
  ) {
    const mirrored = await syncLocalUserWithArenaIdentity({
      userId: resolvedUser.id,
      arenaUserId: credRow.arenaUserId ?? null,
      arenaUsername: credRow.arenaUsername,
    });
    if (mirrored && mirrored.updated) {
      resolvedUser = {
        ...resolvedUser,
        username: mirrored.username,
        fullName: mirrored.fullName,
        arenaUserId: mirrored.arenaUserId,
      };
    }
  }

  return {
    sessionId: sessionRow.sessionId,
    user: resolvedUser,
    preferences,
    arenaConnection,
  };
}

/**
 * Resolves the local admin/owner account for server-authorized `X-Local-Api-Key`
 * Web Clipper requests.
 */
export async function resolveApiKeyActor(): Promise<User> {
  const [adminUser] = await db
    .select()
    .from(users)
    .where(or(eq(users.role, "admin"), eq(users.isLocalOwner, true)))
    .orderBy(desc(users.isLocalOwner), users.createdAt)
    .limit(1);

  if (adminUser) {
    return adminUser;
  }

  return ensureDbAndOwner();
}

/**
 * Authorizes state-changing API routes.
 * Supports:
 * 1. Authenticated user session cookie (with Origin CSRF check), OR
 * 2. Valid `X-Local-Api-Key` matching `LOCAL_API_KEY` (with legacy `LOCAL_NA_API_KEY` fallback)
 *    for the Manifest V3 Web Clipper acting on behalf of the local admin/owner.
 *
 * Unauthenticated guests receive HTTP `401` with `{ error, requiresAuth: true }`.
 */
export async function requireWriteActor(
  request: NextRequest
): Promise<WriteActorResult> {
  const corsHeaders = buildLocalApiCorsHeaders(request.headers, request.url);
  const configuredKey =
    process.env.LOCAL_API_KEY?.trim() ||
    process.env.LOCAL_NA_API_KEY?.trim() ||
    "";
  const providedKey = request.headers.get("x-local-api-key");

  if (providedKey !== null) {
    if (configuredKey && verifyLocalApiKey(providedKey, configuredKey)) {
      const actor = await resolveApiKeyActor();
      return { ok: true, actor, viaApiKey: true, corsHeaders };
    }
    const res = NextResponse.json(
      { error: "Invalid X-Local-Api-Key header.", requiresAuth: true },
      { status: 401 }
    );
    return { ok: false, response: applyCorsHeaders(res, corsHeaders) };
  }

  const session = await getOptionalSession(request);
  if (!session) {
    const res = NextResponse.json(
      {
        error: "Sign in or create an account to make changes.",
        requiresAuth: true,
      },
      { status: 401 }
    );
    return { ok: false, response: applyCorsHeaders(res, corsHeaders) };
  }

  if (!isAllowedCookieOrigin(request)) {
    const res = NextResponse.json(
      { error: "Cross-origin cookie mutation blocked." },
      { status: 403 }
    );
    return { ok: false, response: applyCorsHeaders(res, corsHeaders) };
  }

  return { ok: true, actor: session.user, viaApiKey: false, corsHeaders };
}



/**
 * Drizzle SQL condition for filtering `channels` to those visible to `viewerId`.
 */
export function visibleChannelSql(viewerId: string | null): SQL {
  if (viewerId) {
    return sql`(
      ${channels.visibility} <> 'private'
      OR ${channels.ownerId} = ${viewerId}
      OR EXISTS (
        SELECT 1
        FROM channel_collaborators cc
        WHERE cc.channel_id = ${channels.id}
          AND cc.user_id = ${viewerId}
      )
    )`;
  }
  return ne(channels.visibility, "private");
}

/**
 * Drizzle SQL condition ensuring blocks exclusively attached to other users' `private`
 * channels are never leaked to guests or non-owners (while allowing verified collaborators).
 */
export function visibleBlockSql(viewerId: string | null): SQL {
  if (viewerId) {
    return sql`(
      ${blocks.authorId} = ${viewerId}
      OR EXISTS (
        SELECT 1
        FROM connections c
        INNER JOIN channels ch ON ch.id = c.channel_id
        WHERE c.block_id = ${blocks.id}
          AND (
            ch.visibility <> 'private'
            OR ch.owner_id = ${viewerId}
            OR EXISTS (
              SELECT 1
              FROM channel_collaborators cc
              WHERE cc.channel_id = ch.id
                AND cc.user_id = ${viewerId}
            )
          )
      )
      OR NOT EXISTS (
        SELECT 1 FROM connections c WHERE c.block_id = ${blocks.id}
      )
    )`;
  }

  return sql`(
    EXISTS (
      SELECT 1
      FROM connections c
      INNER JOIN channels ch ON ch.id = c.channel_id
      WHERE c.block_id = ${blocks.id}
        AND ch.visibility <> 'private'
    )
    OR NOT EXISTS (
      SELECT 1 FROM connections c WHERE c.block_id = ${blocks.id}
    )
  )`;
}
