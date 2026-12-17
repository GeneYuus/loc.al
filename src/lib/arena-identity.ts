import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";

/**
 * Top-level App Router path segments that must never be claimed as a user handle.
 */
export const RESERVED_LOCAL_USERNAMES = new Set([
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
  "offline",
  "groups",
  "notifications",
  "tokens",
]);

/**
 * Validates and preserves an exact Are.na user slug verbatim (including
 * em-dashes, en-dashes, hyphens, dots, and Unicode characters) while blocking
 * path separators, whitespace, control characters, and reserved app routes.
 */
export function sanitizeExactArenaUsername(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^@+/, "");
  if (!cleaned || cleaned.length > 120) return null;
  if (/[\s/\\?#\u0000-\u001f\u007f]/.test(cleaned)) return null;
  if (RESERVED_LOCAL_USERNAMES.has(cleaned.toLowerCase())) return null;
  return cleaned;
}

export interface ArenaIdentityMirrorInput {
  userId: string;
  arenaUserId?: number | null;
  arenaUsername?: string | null;
  arenaFullName?: string | null;
}

export interface ArenaIdentityMirrorResult {
  username: string;
  fullName: string | null;
  arenaUserId: number | null;
  updated: boolean;
}

/**
 * Mirrors a connected Are.na account's exact username (slug) and display name
 * onto the local `users` row so every local route, channel URL, and profile
 * screen matches Are.na 1:1 without handle drift or URL correction.
 *
 * Framework-free & worker-safe (zero `next/*` or `server-only` imports).
 */
export async function syncLocalUserWithArenaIdentity(
  input: ArenaIdentityMirrorInput
): Promise<ArenaIdentityMirrorResult | null> {
  const [current] = await db
    .select({
      id: users.id,
      username: users.username,
      fullName: users.fullName,
      arenaUserId: users.arenaUserId,
    })
    .from(users)
    .where(eq(users.id, input.userId))
    .limit(1);

  if (!current) return null;

  const exactSlug = sanitizeExactArenaUsername(input.arenaUsername);
  const trimmedName =
    typeof input.arenaFullName === "string" && input.arenaFullName.trim()
      ? input.arenaFullName.trim().slice(0, 120)
      : null;

  const updates: {
    username?: string;
    fullName?: string;
    arenaUserId?: number;
  } = {};

  if (exactSlug && exactSlug !== current.username) {
    const [collision] = await db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          sql`lower(${users.username}) = ${exactSlug.toLowerCase()}`,
          ne(users.id, current.id)
        )
      )
      .limit(1);

    if (!collision) {
      updates.username = exactSlug;
    }
  }

  if (trimmedName && trimmedName !== current.fullName) {
    updates.fullName = trimmedName;
  }

  if (
    typeof input.arenaUserId === "number" &&
    Number.isFinite(input.arenaUserId) &&
    current.arenaUserId === null
  ) {
    const [arenaIdCollision] = await db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.arenaUserId, input.arenaUserId),
          ne(users.id, current.id)
        )
      )
      .limit(1);

    if (!arenaIdCollision) {
      updates.arenaUserId = input.arenaUserId;
    }
  }

  if (Object.keys(updates).length === 0) {
    return {
      username: current.username,
      fullName: current.fullName,
      arenaUserId: current.arenaUserId,
      updated: false,
    };
  }

  try {
    const [updatedRow] = await db
      .update(users)
      .set(updates)
      .where(eq(users.id, current.id))
      .returning({
        username: users.username,
        fullName: users.fullName,
        arenaUserId: users.arenaUserId,
      });

    if (updatedRow) {
      return {
        username: updatedRow.username,
        fullName: updatedRow.fullName,
        arenaUserId: updatedRow.arenaUserId,
        updated: true,
      };
    }
  } catch {
    // Retry without username/arenaUserId if a concurrent unique constraint raced
    if (updates.fullName && (updates.username || updates.arenaUserId)) {
      try {
        const [fallbackRow] = await db
          .update(users)
          .set({ fullName: updates.fullName })
          .where(eq(users.id, current.id))
          .returning({
            username: users.username,
            fullName: users.fullName,
            arenaUserId: users.arenaUserId,
          });
        if (fallbackRow) {
          return {
            username: fallbackRow.username,
            fullName: fallbackRow.fullName,
            arenaUserId: fallbackRow.arenaUserId,
            updated: true,
          };
        }
      } catch {
        // Keep existing row untouched if database rejects update
      }
    }
  }

  return {
    username: current.username,
    fullName: current.fullName,
    arenaUserId: current.arenaUserId,
    updated: false,
  };
}
