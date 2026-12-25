import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { eq, inArray, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import {
  blocks,
  channelCollaborators,
  channels,
  connections,
  discoveryItems,
  mirroredGroups,
  users,
} from "@/db/schema";
import {
  getOptionalSession,
  LEGACY_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { ensureDemoStoreLoaded } from "@/lib/demo-store";
import {
  buildMediaResponseHeaders,
  evaluateMediaAccessPolicy,
  getCachedMediaAuth,
  getCachedMediaSessionUserId,
  hashMediaSessionToken,
  matchesIfNoneMatch,
  setCachedMediaAuth,
  setCachedMediaSessionUserId,
  sniffSafeInlineMimeFromHeader,
  type MediaReferenceRecord,
} from "@/lib/media-access";
import { resolveMediaPath } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".apng": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".jfif": "image/jpeg",
  ".pjpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".bmp": "image/bmp",
  ".tiff": "image/tiff",
  ".tif": "image/tiff",
  ".ico": "image/x-icon",
  ".jxl": "image/jxl",
  ".psd": "image/vnd.adobe.photoshop",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".eps": "application/postscript",
  ".ps": "application/postscript",
  ".epub": "application/epub+zip",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".7z": "application/x-7z-compressed",
  ".rar": "application/vnd.rar",
  ".rtf": "application/rtf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".3gp": "video/3gpp",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".aiff": "audio/aiff",
  ".aac": "audio/aac",
  ".mid": "audio/midi",
  ".midi": "audio/midi",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".otf": "font/otf",
  ".ttf": "font/ttf",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".vtt": "text/vtt; charset=utf-8",
  ".srt": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
};

function validateSegments(segments: string[]): string | null {
  if (!segments || segments.length === 0) return null;
  for (const seg of segments) {
    if (
      !seg ||
      seg === "." ||
      seg === ".." ||
      seg.includes("/") ||
      seg.includes("\\") ||
      seg.includes("\0")
    ) {
      return null;
    }
  }
  return segments.join("/");
}

function buildEtag(filename: string, size: number, mtimeMs: number): string {
  const hashMatch = filename.match(/^([a-f0-9]{64})\.[a-z0-9]+$/i);
  if (hashMatch) {
    return `"sha256-${hashMatch[1]}-${size}"`;
  }
  return `"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;
}

async function resolveContentTypeForFile(
  absolutePath: string,
  ext: string
): Promise<string> {
  const fromExt = MIME_BY_EXT[ext];
  if (fromExt) return fromExt;

  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(absolutePath, "r");
    const buf = Buffer.alloc(64);
    const { bytesRead } = await handle.read(buf, 0, 64, 0);
    if (bytesRead > 0) {
      const sniffed = sniffSafeInlineMimeFromHeader(buf.subarray(0, bytesRead));
      if (sniffed) return sniffed;
    }
  } catch {
    // Fall back safely to octet-stream
  } finally {
    await handle?.close().catch(() => {});
  }
  return "application/octet-stream";
}

async function resolveMediaViewerId(
  request: NextRequest
): Promise<string | null> {
  const rawToken =
    request.cookies.get(SESSION_COOKIE_NAME)?.value ??
    request.cookies.get(LEGACY_SESSION_COOKIE_NAME)?.value ??
    "";
  if (!rawToken) {
    return null;
  }

  const tokenHash = hashMediaSessionToken(rawToken);
  const cached = getCachedMediaSessionUserId(tokenHash);
  if (cached.hit) {
    return cached.userId;
  }

  const session = await getOptionalSession(request);
  const userId = session?.user.id ?? null;
  setCachedMediaSessionUserId(tokenHash, userId);
  return userId;
}

function attachAbortDestroy(
  request: NextRequest,
  nodeStream: ReturnType<typeof createReadStream>
): void {
  const signal = request.signal;
  if (!signal) return;
  if (signal.aborted) {
    if (!nodeStream.destroyed) {
      nodeStream.destroy();
    }
    return;
  }

  const onAbort = () => {
    if (!nodeStream.destroyed) {
      nodeStream.destroy();
    }
  };
  const cleanup = () => {
    signal.removeEventListener("abort", onAbort);
  };

  signal.addEventListener("abort", onAbort, { once: true });
  nodeStream.once("close", cleanup);
  nodeStream.once("end", cleanup);
  nodeStream.once("error", cleanup);
}

async function resolveProductionMediaAccess(
  request: NextRequest,
  relativeKey: string
): Promise<{ allowed: boolean; isPrivateOnly: boolean }> {
  const normalizedKey = relativeKey.replace(/^\/+/, "");
  const cached = getCachedMediaAuth(normalizedKey);
  if (cached) {
    if (cached.isPublic) {
      return { allowed: true, isPrivateOnly: false };
    }
    const viewerId = await resolveMediaViewerId(request);
    return {
      allowed: viewerId !== null && cached.ownerIds.includes(viewerId),
      isPrivateOnly: true,
    };
  }

  const keyCandidates = [normalizedKey, `/${normalizedKey}`];

  // Split local_file_path and thumb_file_path into two parallel indexed lookups
  // instead of a multi-column OR scan so PostgreSQL hits both btree indexes directly.
  const [localRows, thumbRows] = await Promise.all([
    db
      .select({
        blockAuthorId: blocks.authorId,
        channelId: channels.id,
        channelVisibility: channels.visibility,
        channelOwnerId: channels.ownerId,
      })
      .from(blocks)
      .leftJoin(connections, eq(connections.blockId, blocks.id))
      .leftJoin(channels, eq(channels.id, connections.channelId))
      .where(inArray(blocks.localFilePath, keyCandidates)),
    db
      .select({
        blockAuthorId: blocks.authorId,
        channelId: channels.id,
        channelVisibility: channels.visibility,
        channelOwnerId: channels.ownerId,
      })
      .from(blocks)
      .leftJoin(connections, eq(connections.blockId, blocks.id))
      .leftJoin(channels, eq(channels.id, connections.channelId))
      .where(inArray(blocks.thumbFilePath, keyCandidates)),
  ]);

  const rawRows = [...localRows, ...thumbRows];
  const privateChannelIds = Array.from(
    new Set(
      rawRows
        .filter((r) => r.channelVisibility === "private" && r.channelId)
        .map((r) => r.channelId!)
    )
  );
  const collaboratorsByChannel = new Map<string, string[]>();
  if (privateChannelIds.length > 0) {
    const collabRows = await db
      .select({
        channelId: channelCollaborators.channelId,
        userId: channelCollaborators.userId,
      })
      .from(channelCollaborators)
      .where(inArray(channelCollaborators.channelId, privateChannelIds));
    for (const cr of collabRows) {
      const list = collaboratorsByChannel.get(cr.channelId) ?? [];
      list.push(cr.userId);
      collaboratorsByChannel.set(cr.channelId, list);
    }
  }

  const seenRefs = new Set<string>();
  const references: MediaReferenceRecord[] = [];
  for (const row of rawRows) {
    const dedupeKey = `${row.blockAuthorId}:${row.channelId ?? "none"}:${row.channelVisibility ?? "none"}:${row.channelOwnerId ?? "none"}`;
    if (seenRefs.has(dedupeKey)) continue;
    seenRefs.add(dedupeKey);
    references.push({
      blockAuthorId: row.blockAuthorId,
      channelVisibility: row.channelVisibility ?? null,
      channelOwnerId: row.channelOwnerId ?? null,
      collaboratorUserIds: row.channelId
        ? collaboratorsByChannel.get(row.channelId)
        : undefined,
    });
  }

  if (references.length === 0) {
    const isDiscoveryPath = normalizedKey.startsWith("discovery-cache/");
    const [avatarMatch, groupAvatarMatch, discoveryThumbMatch, discoveryAssetMatch] =
      await Promise.all([
        db
          .select({ id: users.id })
          .from(users)
          .where(inArray(users.avatarPath, keyCandidates))
          .limit(1),
        db
          .select({ id: mirroredGroups.id })
          .from(mirroredGroups)
          .where(inArray(mirroredGroups.avatarPath, keyCandidates))
          .limit(1),
        isDiscoveryPath
          ? db
              .select({ id: discoveryItems.id })
              .from(discoveryItems)
              .where(inArray(discoveryItems.thumbPath, keyCandidates))
              .limit(1)
          : Promise.resolve([]),
        isDiscoveryPath
          ? db
              .select({ id: discoveryItems.id })
              .from(discoveryItems)
              .where(
                sql`(${discoveryItems.metadataJson}->>'cachedAssetPath') IN (${normalizedKey}, ${`/${normalizedKey}`})`
              )
              .limit(1)
          : Promise.resolve([]),
      ]);

    const isUserAvatar = Boolean(avatarMatch[0] || groupAvatarMatch[0]);
    const isDiscoveryCache = Boolean(
      discoveryThumbMatch[0] || discoveryAssetMatch[0]
    );
    const decision = evaluateMediaAccessPolicy(references, null, {
      isUserAvatar,
      isDiscoveryCache,
    });
    if ((isUserAvatar || isDiscoveryCache) && decision.allowed) {
      setCachedMediaAuth(normalizedKey, {
        isPublic: true,
        ownerIds: [],
      });
    }
    return decision;
  }

  const ownerIds = new Set<string>();
  for (const ref of references) {
    if (ref.blockAuthorId) ownerIds.add(ref.blockAuthorId);
    if (ref.channelVisibility === "private") {
      if (ref.channelOwnerId) ownerIds.add(ref.channelOwnerId);
      if (ref.collaboratorUserIds) {
        for (const uid of ref.collaboratorUserIds) ownerIds.add(uid);
      }
    }
  }

  // Fast path: if open/closed or unlinked block, cache public authorization and skip session lookup
  const guestDecision = evaluateMediaAccessPolicy(references, null);
  setCachedMediaAuth(normalizedKey, {
    isPublic: guestDecision.allowed,
    ownerIds: Array.from(ownerIds),
  });

  if (guestDecision.allowed) {
    return guestDecision;
  }

  const viewerId = await resolveMediaViewerId(request);
  return evaluateMediaAccessPolicy(references, viewerId);
}

async function handleMediaRequest(
  request: NextRequest,
  context: { params: Promise<{ key: string[] }> },
  headOnly: boolean
) {
  const demoMode = isDemoModeEnabled();
  if (demoMode) {
    await ensureDemoStoreLoaded();
  }

  const { key } = await context.params;
  const relativeKey = validateSegments(key);

  if (!relativeKey) {
    return NextResponse.json({ error: "Invalid media key." }, { status: 400 });
  }

  let absolutePath: string;
  try {
    absolutePath = resolveMediaPath(relativeKey);
  } catch {
    return NextResponse.json({ error: "Invalid media path." }, { status: 400 });
  }

  const normalizedKey = relativeKey.replace(/^\/+/, "");
  const cachedPublic = !demoMode
    ? getCachedMediaAuth(normalizedKey)?.isPublic === true
    : false;

  let stat: Awaited<ReturnType<typeof fs.stat>> | null = null;
  let etag = "";
  let baseHeaders: Record<string, string> | null = null;

  // Fast path: for cached-public keys, check file ETag / If-None-Match before touching Postgres
  if (cachedPublic) {
    try {
      stat = await fs.stat(absolutePath);
      if (!stat.isFile()) {
        return NextResponse.json({ error: "Media not found." }, { status: 404 });
      }
    } catch {
      return NextResponse.json({ error: "Media not found." }, { status: 404 });
    }

    const ext = path.extname(absolutePath).toLowerCase();
    const contentType = await resolveContentTypeForFile(absolutePath, ext);
    const filename = path.basename(absolutePath);
    etag = buildEtag(filename, stat.size, stat.mtimeMs);
    baseHeaders = buildMediaResponseHeaders({
      contentType,
      etag,
      ext,
      isPrivateOnly: false,
    });

    const ifNoneMatch = request.headers.get("if-none-match");
    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      return new NextResponse(null, { status: 304, headers: baseHeaders });
    }
  }

  let isPrivateOnly = false;
  if (!demoMode && !cachedPublic) {
    try {
      const access = await resolveProductionMediaAccess(request, relativeKey);
      if (!access.allowed) {
        return NextResponse.json({ error: "Media not found." }, { status: 404 });
      }
      isPrivateOnly = access.isPrivateOnly;
    } catch {
      // Fail closed on DB timeout/outage with 503 + Retry-After instead of 404
      return NextResponse.json(
        { error: "Media authorization temporarily unavailable." },
        { status: 503, headers: { "Retry-After": "2" } }
      );
    }
  }

  if (!stat) {
    try {
      stat = await fs.stat(absolutePath);
      if (!stat.isFile()) {
        return NextResponse.json({ error: "Media not found." }, { status: 404 });
      }
    } catch {
      return NextResponse.json({ error: "Media not found." }, { status: 404 });
    }
  }

  if (!baseHeaders) {
    const ext = path.extname(absolutePath).toLowerCase();
    const contentType = await resolveContentTypeForFile(absolutePath, ext);
    const filename = path.basename(absolutePath);
    etag = buildEtag(filename, stat.size, stat.mtimeMs);

    baseHeaders = buildMediaResponseHeaders({
      contentType,
      etag,
      ext,
      isPrivateOnly,
    });

    const ifNoneMatch = request.headers.get("if-none-match");
    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
      return new NextResponse(null, { status: 304, headers: baseHeaders });
    }
  }

  const rangeHeader = request.headers.get("range");
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) {
      return new NextResponse(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes */${stat.size}`,
        },
      });
    }

    const startStr = match[1];
    const endStr = match[2];

    let start: number;
    let end: number;

    if (startStr === "" && endStr !== "") {
      const suffixLength = Number(endStr);
      if (!Number.isInteger(suffixLength) || suffixLength <= 0) {
        return new NextResponse(null, {
          status: 416,
          headers: { ...baseHeaders, "Content-Range": `bytes */${stat.size}` },
        });
      }
      start = Math.max(stat.size - suffixLength, 0);
      end = stat.size - 1;
    } else {
      start = Number(startStr);
      end = endStr ? Number(endStr) : stat.size - 1;
    }

    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      start >= stat.size
    ) {
      return new NextResponse(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes */${stat.size}`,
        },
      });
    }

    end = Math.min(end, stat.size - 1);
    const chunkSize = end - start + 1;
    const nodeStream = createReadStream(absolutePath, { start, end });
    attachAbortDestroy(request, nodeStream);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

    return new NextResponse(webStream, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": String(chunkSize),
      },
    });
  }

  if (headOnly) {
    return new NextResponse(null, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Length": String(stat.size),
      },
    });
  }

  const nodeStream = createReadStream(absolutePath);
  attachAbortDestroy(request, nodeStream);
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

  return new NextResponse(webStream, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(stat.size),
    },
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ key: string[] }> }
) {
  return handleMediaRequest(request, context, false);
}

export async function HEAD(
  request: NextRequest,
  context: { params: Promise<{ key: string[] }> }
) {
  return handleMediaRequest(request, context, true);
}
