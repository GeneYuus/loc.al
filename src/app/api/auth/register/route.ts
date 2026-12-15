import { and, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import {
  blocks,
  channels,
  comments,
  connections,
  userPreferences,
  users,
  type User,
} from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { isArenaOAuthConfigured } from "@/lib/arena-oauth";
import {
  createSession,
  DEFAULT_USER_PREFERENCES,
  isAllowedCookieOrigin,
  isPublicRegistrationOpen,
  serializeUserSummary,
  setSessionCookie,
} from "@/lib/auth";
import {
  consumeRegisterRateLimit,
  extractClientIp,
} from "@/lib/auth-ratelimit";
import { hashPassword } from "@/lib/crypto";

export const runtime = "nodejs";

const USERNAME_REGEX = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const RESERVED_USERNAMES = new Set([
  "api",
  "setup",
  "login",
  "logout",
  "register",
  "search",
  "bridge",
  "block",
  "blocks",
  "channel",
  "channels",
  "media",
  "settings",
  "admin",
  "auth",
  "oauth",
]);

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin registration request blocked." },
        { status: 403 }
      );
    }

    const clientIp = extractClientIp(request);
    const rateLimit = await consumeRegisterRateLimit(clientIp);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          error:
            "Too many registration attempts from this network. Please try again later.",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(rateLimit.retryAfterSeconds),
          },
        }
      );
    }

    const body = (await request.json().catch(() => null)) as {
      username?: unknown;
      password?: unknown;
      fullName?: unknown;
    } | null;

    const rawUsername =
      typeof body?.username === "string"
        ? body.username.trim().toLowerCase()
        : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const rawFullName =
      typeof body?.fullName === "string" ? body.fullName.trim() : "";

    if (!USERNAME_REGEX.test(rawUsername) || RESERVED_USERNAMES.has(rawUsername)) {
      return NextResponse.json(
        {
          error:
            "Username must be 2–32 characters using lowercase letters, numbers, hyphens, or underscores, and cannot use a reserved route name.",
        },
        { status: 400 }
      );
    }

    if (password.length < 8 || password.length > 256) {
      return NextResponse.json(
        { error: "Password must be between 8 and 256 characters." },
        { status: 400 }
      );
    }

    const fullName = rawFullName ? rawFullName.slice(0, 80) : null;

    await ensureDbAndOwner();
    const passwordHash = await hashPassword(password);
    const now = new Date();

    const txResult = await db.transaction(async (tx) => {
      // Serialize account registration and first-admin bootstrap cleanly
      await tx.execute(sql`SELECT pg_advisory_xact_lock(7834921)`);

      const [registeredCountRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(isNotNull(users.passwordHash));

      const hasRegisteredUsers = (registeredCountRow?.count ?? 0) > 0;

      if (!isPublicRegistrationOpen(hasRegisteredUsers)) {
        return {
          ok: false as const,
          status: 403,
          error:
            "Public account registration is disabled on this loc.al instance.",
        };
      }

      const [existingByUsername] = await tx
        .select()
        .from(users)
        .where(eq(users.username, rawUsername))
        .limit(1);

      let createdUser: User;
      let claimedLegacyOwner = false;

      if (!hasRegisteredUsers) {
        // First registered user becomes admin and claims all legacy passwordless local content
        if (existingByUsername && !existingByUsername.passwordHash) {
          const [updated] = await tx
            .update(users)
            .set({
              passwordHash,
              fullName: fullName ?? existingByUsername.fullName,
              role: "admin",
              isLocalOwner: true,
              lastLoginAt: now,
            })
            .where(eq(users.id, existingByUsername.id))
            .returning();

          createdUser = updated;
          claimedLegacyOwner = true;
        } else if (existingByUsername) {
          return {
            ok: false as const,
            status: 409,
            error: "That username is already taken.",
          };
        } else {
          const [inserted] = await tx
            .insert(users)
            .values({
              username: rawUsername,
              fullName: fullName ?? rawUsername,
              passwordHash,
              role: "admin",
              isLocalOwner: true,
              lastLoginAt: now,
            })
            .returning();

          createdUser = inserted;

          // Adopt any channels, blocks, connections, and comments owned by the legacy passwordless local owner
          const legacyOwners = await tx
            .select()
            .from(users)
            .where(
              and(
                eq(users.isLocalOwner, true),
                isNull(users.passwordHash),
                ne(users.id, createdUser.id)
              )
            );

          for (const legacy of legacyOwners) {
            await tx
              .update(channels)
              .set({ ownerId: createdUser.id })
              .where(eq(channels.ownerId, legacy.id));
            await tx
              .update(blocks)
              .set({ authorId: createdUser.id })
              .where(eq(blocks.authorId, legacy.id));
            await tx
              .update(connections)
              .set({ connectedById: createdUser.id })
              .where(eq(connections.connectedById, legacy.id));
            await tx
              .update(comments)
              .set({ authorId: createdUser.id })
              .where(eq(comments.authorId, legacy.id));

            await tx.delete(users).where(eq(users.id, legacy.id));
            claimedLegacyOwner = true;
          }
        }
      } else {
        if (existingByUsername) {
          return {
            ok: false as const,
            status: 409,
            error: "That username is already taken.",
          };
        }

        const [inserted] = await tx
          .insert(users)
          .values({
            username: rawUsername,
            fullName: fullName ?? rawUsername,
            passwordHash,
            role: "member",
            isLocalOwner: false,
            lastLoginAt: now,
          })
          .returning();

        createdUser = inserted;
      }

      await tx
        .insert(userPreferences)
        .values({
          userId: createdUser.id,
          ...DEFAULT_USER_PREFERENCES,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: userPreferences.userId });

      return {
        ok: true as const,
        user: createdUser,
        claimedLegacyOwner,
      };
    });

    if (!txResult.ok) {
      return NextResponse.json(
        { error: txResult.error },
        { status: txResult.status }
      );
    }

    const { rawToken } = await createSession(txResult.user.id);

    const response = NextResponse.json(
      {
        authenticated: true,
        claimedLegacyOwner: txResult.claimedLegacyOwner,
        user: serializeUserSummary(txResult.user),
        preferences: { ...DEFAULT_USER_PREFERENCES },
        arenaConnection: null,
        capabilities: {
          registrationOpen: isPublicRegistrationOpen(true),
          hasRegisteredUsers: true,
          arenaOAuthConfigured: isArenaOAuthConfigured(),
          serverArenaTokenConfigured: Boolean(
            process.env.ARENA_ACCESS_TOKEN?.trim()
          ),
        },
      },
      { status: 201 }
    );

    return setSessionCookie(response, rawToken, request);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
