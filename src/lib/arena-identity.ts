import net from "node:net";
import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { invalidateMediaAuthCache } from "@/lib/media-access";
import { ssrfSafeFetch } from "@/lib/scraper";
import { detectAllowedFileType, storeMediaBuffer } from "@/lib/storage";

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

const AVATAR_FETCH_TIMEOUT_MS = 8_000;
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const ALLOWED_AVATAR_MIMES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
};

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

function isBlockedPrivateLiteral(host: string): boolean {
  const bare = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !bare ||
    bare === "localhost" ||
    bare.endsWith(".localhost") ||
    bare.endsWith(".local") ||
    bare.endsWith(".internal") ||
    bare.endsWith(".home.arpa")
  ) {
    return true;
  }

  const ipVersion = net.isIP(bare);
  if (ipVersion === 4) {
    const parts = bare.split(".").map(Number);
    const [a, b] = parts;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    ) {
      return true;
    }
  } else if (ipVersion === 6) {
    const lower = bare.toLowerCase();
    if (
      lower === "::" ||
      lower === "::1" ||
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      lower.startsWith("fe8") ||
      lower.startsWith("fe9") ||
      lower.startsWith("fea") ||
      lower.startsWith("feb") ||
      lower.startsWith("::ffff:127.") ||
      lower.startsWith("::ffff:10.") ||
      lower.startsWith("::ffff:192.168.") ||
      lower.startsWith("::ffff:169.254.")
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Validates that a remote Are.na avatar URL uses `https:` and does not point at
 * loopback, link-local, or private network hosts.
 */
export function validateHttpsAvatarUrl(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (isBlockedPrivateLiteral(parsed.hostname)) return null;
  return parsed.toString();
}

/**
 * Downloads a remote HTTPS Are.na avatar image (8s timeout, 2 MB cap, SSRF-checked,
 * raster image MIME verified) and stores it in local content-addressed media storage
 * so `/api/media/[...key]` serves it reliably offline and in Docker.
 */
export async function mirrorArenaAvatarToLocal(
  arenaAvatarUrl: string | null | undefined,
  options?: {
    fetchImpl?: typeof fetch;
    lookupFn?: Parameters<typeof ssrfSafeFetch>[1] extends infer O
      ? O extends { lookupFn?: infer L }
        ? L
        : never
      : never;
  }
): Promise<string | null> {
  const validUrl = validateHttpsAvatarUrl(arenaAvatarUrl);
  if (!validUrl) return null;

  try {
    const fetched = await ssrfSafeFetch(validUrl, {
      accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8",
      timeoutMs: AVATAR_FETCH_TIMEOUT_MS,
      maxBytes: AVATAR_MAX_BYTES,
      maxRedirects: 4,
      fetchImpl: options?.fetchImpl,
      lookupFn: options?.lookupFn,
    });

    if (fetched.status < 200 || fetched.status >= 300 || fetched.body.byteLength === 0) {
      return null;
    }

    if (!validateHttpsAvatarUrl(fetched.finalUrl)) {
      return null;
    }

    const headerMime = fetched.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
    let ext: string | undefined;
    try {
      const detected = detectAllowedFileType(
        fetched.body,
        ALLOWED_AVATAR_MIMES[headerMime]
          ? `avatar.${ALLOWED_AVATAR_MIMES[headerMime]}`
          : undefined
      );
      ext = ALLOWED_AVATAR_MIMES[detected.mimeType];
    } catch {
      return null;
    }

    if (!ext) {
      return null;
    }

    const stored = await storeMediaBuffer(fetched.body, {
      originalFilename: `avatar.${ext}`,
    });

    invalidateMediaAuthCache(stored.localFilePath);
    if (stored.thumbFilePath) {
      invalidateMediaAuthCache(stored.thumbFilePath);
    }

    return stored.localFilePath;
  } catch {
    return null;
  }
}

export interface ArenaIdentityMirrorInput {
  userId: string;
  arenaUserId?: number | null;
  arenaUsername?: string | null;
  arenaFullName?: string | null;
  arenaAvatarUrl?: string | null;
  arenaBio?: string | null;
}

export interface ArenaIdentityMirrorResult {
  username: string;
  fullName: string | null;
  avatarPath: string | null;
  bio: string | null;
  arenaUserId: number | null;
  updated: boolean;
}

/**
 * Mirrors a connected Are.na account's exact username (slug), display name,
 * profile photo (mirrored to local media storage with HTTPS fallback), and bio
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
      avatarPath: users.avatarPath,
      bio: users.bio,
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
  const trimmedBio =
    typeof input.arenaBio === "string" && input.arenaBio.trim()
      ? input.arenaBio.trim().slice(0, 2000)
      : null;

  const updates: {
    username?: string;
    fullName?: string;
    avatarPath?: string;
    bio?: string;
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

  if (trimmedBio && trimmedBio !== current.bio) {
    updates.bio = trimmedBio;
  }

  const validRemoteAvatarUrl = validateHttpsAvatarUrl(input.arenaAvatarUrl);
  if (validRemoteAvatarUrl) {
    const mirroredKey = await mirrorArenaAvatarToLocal(validRemoteAvatarUrl);
    if (mirroredKey && mirroredKey !== current.avatarPath) {
      updates.avatarPath = mirroredKey;
    } else if (!mirroredKey && !current.avatarPath) {
      // Offline/fetch-failure fallback: store validated HTTPS URL only if no local avatar exists
      updates.avatarPath = validRemoteAvatarUrl;
    }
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
      avatarPath: current.avatarPath,
      bio: current.bio,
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
        avatarPath: users.avatarPath,
        bio: users.bio,
        arenaUserId: users.arenaUserId,
      });

    if (updatedRow) {
      if (updates.avatarPath) {
        invalidateMediaAuthCache(updates.avatarPath);
        if (current.avatarPath && current.avatarPath !== updates.avatarPath) {
          invalidateMediaAuthCache(current.avatarPath);
        }
      }
      return {
        username: updatedRow.username,
        fullName: updatedRow.fullName,
        avatarPath: updatedRow.avatarPath,
        bio: updatedRow.bio,
        arenaUserId: updatedRow.arenaUserId,
        updated: true,
      };
    }
  } catch {
    // Retry without username/arenaUserId if a concurrent unique constraint raced
    const safeUpdates: {
      fullName?: string;
      avatarPath?: string;
      bio?: string;
    } = {};
    if (updates.fullName) safeUpdates.fullName = updates.fullName;
    if (updates.avatarPath) safeUpdates.avatarPath = updates.avatarPath;
    if (updates.bio) safeUpdates.bio = updates.bio;

    if (
      Object.keys(safeUpdates).length > 0 &&
      (updates.username || updates.arenaUserId)
    ) {
      try {
        const [fallbackRow] = await db
          .update(users)
          .set(safeUpdates)
          .where(eq(users.id, current.id))
          .returning({
            username: users.username,
            fullName: users.fullName,
            avatarPath: users.avatarPath,
            bio: users.bio,
            arenaUserId: users.arenaUserId,
          });
        if (fallbackRow) {
          if (safeUpdates.avatarPath) {
            invalidateMediaAuthCache(safeUpdates.avatarPath);
          }
          return {
            username: fallbackRow.username,
            fullName: fallbackRow.fullName,
            avatarPath: fallbackRow.avatarPath,
            bio: fallbackRow.bio,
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
    avatarPath: current.avatarPath,
    bio: current.bio,
    arenaUserId: current.arenaUserId,
    updated: false,
  };
}
