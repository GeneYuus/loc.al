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
 * - If the file is linked to at least one `open` or `closed` channel (or has no
 *   private channel links), it remains publicly streamable (`isPrivateOnly: false`).
 * - If every linked channel is `private`, only a signed-in viewer who owns at
 *   least one of those private channels or authored a referencing block is allowed;
 *   all other callers are denied (and the route returns 404 to prevent existence leaks).
 */
export function evaluateMediaAccessPolicy(
  references: readonly MediaReferenceRecord[],
  viewerUserId: string | null
): MediaAccessDecision {
  if (references.length === 0) {
    return { allowed: true, isPrivateOnly: false };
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

/**
 * Builds hardened response headers for streamed media assets, switching to
 * `Cache-Control: private` for private-only files and sandboxing SVG/HTML files.
 */
export function buildMediaResponseHeaders(params: {
  contentType: string;
  etag: string;
  ext: string;
  isPrivateOnly: boolean;
}): Record<string, string> {
  const normalizedExt = params.ext.toLowerCase();
  const headers: Record<string, string> = {
    "Content-Type": params.contentType,
    "Content-Disposition": "inline",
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
  } else if (normalizedExt === ".html" || normalizedExt === ".htm") {
    headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
  }

  return headers;
}
