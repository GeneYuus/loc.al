import { createHash } from "node:crypto";

export interface MediaReferenceRecord {
  blockAuthorId: string;
  channelVisibility: "open" | "closed" | "private" | null;
  channelOwnerId: string | null;
  collaboratorUserIds?: readonly string[];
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
 *   least one of those private channels, is a verified collaborator on one of
 *   those private channels, or authored a referencing block is allowed; all
 *   other callers are denied (and the route returns 404 to prevent existence leaks).
 */
export function evaluateMediaAccessPolicy(
  references: readonly MediaReferenceRecord[],
  viewerUserId: string | null,
  options?: { isUserAvatar?: boolean; isDiscoveryCache?: boolean }
): MediaAccessDecision {
  if (references.length === 0) {
    if (options?.isUserAvatar || options?.isDiscoveryCache) {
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
      (ref.channelVisibility === "private" &&
        (ref.channelOwnerId === viewerUserId ||
          Boolean(ref.collaboratorUserIds?.includes(viewerUserId))))
  );

  return {
    allowed: authorized,
    isPrivateOnly: true,
  };
}

const INLINE_SAFE_EXTENSIONS = new Set([
  ".png",
  ".apng",
  ".jpg",
  ".jpeg",
  ".jfif",
  ".pjpeg",
  ".webp",
  ".gif",
  ".avif",
  ".heic",
  ".heif",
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
 * Strictly non-scriptable binary MIME types safe to recover from magic bytes when
 * a stored file lacks a recognized filename extension (e.g. `.bin`).
 * Explicitly excludes HTML, SVG, XML, and executable formats.
 */
const INLINE_SAFE_SNIFFED_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "application/pdf",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "audio/flac",
  "audio/mp4",
]);

function startsWithMagic(buf: Buffer, sig: readonly number[], offset = 0): boolean {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

/**
 * Sniffs a safe raster image, PDF, audio, or video Content-Type from the first
 * <=64 bytes of a stored file whose extension is missing or generic (`.bin`).
 * Never returns active/scriptable types like HTML or SVG.
 */
export function sniffSafeInlineMimeFromHeader(header: Buffer): string | null {
  if (!Buffer.isBuffer(header) || header.length < 4) return null;
  if (startsWithMagic(header, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWithMagic(header, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  if (
    startsWithMagic(header, [0x52, 0x49, 0x46, 0x46], 0) &&
    startsWithMagic(header, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  if (
    startsWithMagic(header, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    startsWithMagic(header, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return "image/gif";
  }
  if (startsWithMagic(header, [0x42, 0x4d])) {
    return "image/bmp";
  }
  if (startsWithMagic(header, [0x00, 0x00, 0x01, 0x00])) {
    return "image/x-icon";
  }
  if (startsWithMagic(header, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return "application/pdf";
  }
  if (header.length >= 12 && startsWithMagic(header, [0x66, 0x74, 0x79, 0x70], 4)) {
    const brand = header.toString("ascii", 8, 12);
    const compat = header.toString("ascii", 16, Math.min(header.length, 48));
    if (brand === "avif" || brand === "avis" || compat.includes("avif")) {
      return "image/avif";
    }
    if (brand === "M4A " || brand === "M4B ") {
      return "audio/mp4";
    }
    if (brand === "qt  ") {
      return "video/quicktime";
    }
    if (
      brand !== "heic" &&
      brand !== "heix" &&
      brand !== "hevc" &&
      brand !== "mif1"
    ) {
      return "video/mp4";
    }
  }
  if (startsWithMagic(header, [0x1a, 0x45, 0xdf, 0xa3])) {
    return "video/webm";
  }
  if (
    startsWithMagic(header, [0x52, 0x49, 0x46, 0x46], 0) &&
    startsWithMagic(header, [0x57, 0x41, 0x56, 0x45], 8)
  ) {
    return "audio/wav";
  }
  if (startsWithMagic(header, [0x4f, 0x67, 0x67, 0x53])) {
    return "audio/ogg";
  }
  if (startsWithMagic(header, [0x66, 0x4c, 0x61, 0x43])) {
    return "audio/flac";
  }
  if (startsWithMagic(header, [0x49, 0x44, 0x33])) {
    return "audio/mpeg";
  }
  return null;
}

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
  const baseMime = params.contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const isInlineSafe =
    INLINE_SAFE_EXTENSIONS.has(normalizedExt) ||
    INLINE_SAFE_SNIFFED_MIMES.has(baseMime);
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

  if (normalizedExt === ".svg" || baseMime === "image/svg+xml") {
    headers["Content-Security-Policy"] =
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";
  } else if (normalizedExt === ".pdf" || baseMime === "application/pdf") {
    headers["Content-Security-Policy"] =
      "default-src 'none'; object-src 'self'; style-src 'unsafe-inline'";
  } else if (
    normalizedExt === ".html" ||
    normalizedExt === ".htm" ||
    baseMime === "text/html" ||
    !isInlineSafe
  ) {
    headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
  }

  return headers;
}

/**
 * Evaluates an HTTP `If-None-Match` header against a strong or weak ETag using
 * RFC 9110 weak comparison (supports `*`, comma-separated ETag lists, and `W/` weak tags).
 */
export function matchesIfNoneMatch(
  headerValue: string | null | undefined,
  etag: string
): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;

  const normalizedTarget = etag.trim().replace(/^W\//, "");
  if (!normalizedTarget) return false;

  for (const rawCandidate of trimmed.split(",")) {
    const candidate = rawCandidate.trim();
    if (!candidate) continue;
    if (candidate === "*") return true;
    if (candidate.replace(/^W\//, "") === normalizedTarget) {
      return true;
    }
  }
  return false;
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

