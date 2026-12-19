import { createHash } from "node:crypto";

export interface MediaReferenceRecord {
  blockAuthorId: string;
  channelVisibility: "open" | "closed" | "private" | null;
  channelOwnerId: string | null;
}

export interface MediaAccessDecision {
  allowed: boolean;
  isPrivateOnly: boolean;
}

/**
 * Evaluates whether a media asset referenced by local blocks is exclusively
 * linked to `private` channels and whether the current viewer may read it.
 *
 * - If zero blocks reference the file, fail closed (`allowed: false`,
 *   `isPrivateOnly: true`) unless the file is explicitly matched to a user's
 *   `avatarPath` (`options.isUserAvatar === true`).
 * - If the file is linked to at least one `open` or `closed` channel (or has no
 *   private channel links), it remains publicly streamable (`isPrivateOnly: false`).
 * - If every linked channel is `private`, only a signed-in viewer who owns at
 *   least one of those private channels or authored a referencing block is allowed;
 *   all other callers are denied (and the route returns 404 to prevent existence leaks).
 */
export function evaluateMediaAccessPolicy(
  references: readonly MediaReferenceRecord[],
  viewerUserId: string | null,
  options?: { isUserAvatar?: boolean }
): MediaAccessDecision {
  if (references.length === 0) {
    if (options?.isUserAvatar) {
      return { allowed: true, isPrivateOnly: false };
    }
    return { allowed: false, isPrivateOnly: true };
  }

  let hasPrivateChannel = false;
  for (const ref of references) {
    if (ref.channelVisibility === "open" || ref.channelVisibility === "closed") {
      return { allowed: true, isPrivateOnly: false };
    }
    if (ref.channelVisibility === "private") {
      hasPrivateChannel = true;
    }
  }

  if (!hasPrivateChannel) {
    return { allowed: true, isPrivateOnly: false };
  }

  if (!viewerUserId) {
    return { allowed: false, isPrivateOnly: true };
  }

  const authorized = references.some(
    (ref) =>
      ref.blockAuthorId === viewerUserId ||
      (ref.channelVisibility === "private" && ref.channelOwnerId === viewerUserId)
  );

  return {
    allowed: authorized,
    isPrivateOnly: true,
  };
}

const INLINE_SAFE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".heic",
  ".bmp",
  ".ico",
  ".jxl",
  ".svg",
  ".pdf",
  ".mp4",
  ".webm",
  ".mov",
  ".mkv",
  ".3gp",
  ".ogv",
  ".mp3",
  ".m4a",
  ".wav",
  ".ogg",
  ".flac",
  ".aiff",
  ".aac",
  ".txt",
  ".md",
  ".json",
  ".csv",
  ".tsv",
  ".vtt",
  ".srt",
  ".html",
  ".htm",
]);

/**
 * Builds hardened response headers for streamed media assets, switching to
 * `Cache-Control: private` for private-only files, sandboxing SVG/HTML, and
 * serving obscure/archive binary files as sandboxed downloads.
 */
export function buildMediaResponseHeaders(params: {
  contentType: string;
  etag: string;
  ext: string;
  isPrivateOnly: boolean;
}): Record<string, string> {
  const normalizedExt = params.ext.toLowerCase();
  const isInlineSafe = INLINE_SAFE_EXTENSIONS.has(normalizedExt);
  const headers: Record<string, string> = {
    "Content-Type": params.contentType,
    "Content-Disposition": isInlineSafe ? "inline" : "attachment",
    ETag: params.etag,
    "Cache-Control": params.isPrivateOnly
      ? "private, max-age=31536000, immutable"
      : "public, max-age=31536000, immutable",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  };

  if (normalizedExt === ".svg") {
    headers["Content-Security-Policy"] =
      "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  } else if (normalizedExt === ".html" || normalizedExt === ".htm" || !isInlineSafe) {
    headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
  }

  return headers;
}

export interface MediaAuthCacheEntry {
  isPublic: boolean;
  ownerIds: string[];
  expiresAt: number;
}

export const MEDIA_AUTH_CACHE_TTL_MS = 60_000;
export const MEDIA_AUTH_CACHE_MAX_ENTRIES = 1000;

export const MEDIA_SESSION_CACHE_TTL_MS = 15_000;
export const MEDIA_SESSION_CACHE_MAX_ENTRIES = 512;

const mediaAuthCache = new Map<string, MediaAuthCacheEntry>();
const mediaSessionCache = new Map<
  string,
  { userId: string | null; expiresAt: number }
>();

function normalizeMediaCacheKey(key: string): string {
  return key.replace(/^\/+/, "");
}

export function hashMediaSessionToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

export function getCachedMediaSessionUserId(
  tokenHash: string,
  now = Date.now()
): { hit: true; userId: string | null } | { hit: false } {
  const entry = mediaSessionCache.get(tokenHash);
  if (!entry) return { hit: false };
  if (entry.expiresAt <= now) {
    mediaSessionCache.delete(tokenHash);
    return { hit: false };
  }
  mediaSessionCache.delete(tokenHash);
  mediaSessionCache.set(tokenHash, entry);
  return { hit: true, userId: entry.userId };
}

export function setCachedMediaSessionUserId(
  tokenHash: string,
  userId: string | null,
  now = Date.now()
): void {
  if (mediaSessionCache.has(tokenHash)) {
    mediaSessionCache.delete(tokenHash);
  }
  mediaSessionCache.set(tokenHash, {
    userId,
    expiresAt: now + MEDIA_SESSION_CACHE_TTL_MS,
  });
  while (mediaSessionCache.size > MEDIA_SESSION_CACHE_MAX_ENTRIES) {
    const oldestKey = mediaSessionCache.keys().next().value;
    if (oldestKey === undefined) break;
    mediaSessionCache.delete(oldestKey);
  }
}

export function invalidateMediaSessionCache(tokenHash?: string): void {
  if (typeof tokenHash === "string" && tokenHash.length > 0) {
    mediaSessionCache.delete(tokenHash);
    return;
  }
  mediaSessionCache.clear();
}

export function getCachedMediaAuth(
  key: string,
  now = Date.now()
): MediaAuthCacheEntry | null {
  const normalized = normalizeMediaCacheKey(key);
  const entry = mediaAuthCache.get(normalized);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    mediaAuthCache.delete(normalized);
    return null;
  }
  // Promote on LRU hit
  mediaAuthCache.delete(normalized);
  mediaAuthCache.set(normalized, entry);
  return entry;
}

export function setCachedMediaAuth(
  key: string,
  value: { isPublic: boolean; ownerIds: string[] },
  now = Date.now()
): MediaAuthCacheEntry {
  const normalized = normalizeMediaCacheKey(key);
  const entry: MediaAuthCacheEntry = {
    isPublic: value.isPublic,
    ownerIds: value.ownerIds,
    expiresAt: now + MEDIA_AUTH_CACHE_TTL_MS,
  };
  if (mediaAuthCache.has(normalized)) {
    mediaAuthCache.delete(normalized);
  }
  mediaAuthCache.set(normalized, entry);
  while (mediaAuthCache.size > MEDIA_AUTH_CACHE_MAX_ENTRIES) {
    const oldestKey = mediaAuthCache.keys().next().value;
    if (oldestKey === undefined) break;
    mediaAuthCache.delete(oldestKey);
  }
  return entry;
}

/**
 * Invalidates a specific media key or the entire in-memory public-media
 * authorization LRU cache (e.g., when channel visibility or connections change).
 */
export function invalidateMediaAuthCache(key?: string): void {
  if (typeof key === "string" && key.length > 0) {
    mediaAuthCache.delete(normalizeMediaCacheKey(key));
    return;
  }
  mediaAuthCache.clear();
  mediaSessionCache.clear();
}

