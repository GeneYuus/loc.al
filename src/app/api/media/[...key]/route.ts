import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { eq, inArray, or } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { blocks, channels, connections } from "@/db/schema";
import { getOptionalSession } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { ensureDemoStoreLoaded } from "@/lib/demo-store";
import {
  buildMediaResponseHeaders,
  evaluateMediaAccessPolicy,
  getCachedMediaAuth,
  setCachedMediaAuth,
  type MediaReferenceRecord,
} from "@/lib/media-access";
import { resolveMediaPath } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".heic": "image/heic",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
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
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;
    return {
      allowed: viewerId !== null && cached.ownerIds.includes(viewerId),
      isPrivateOnly: true,
    };
  }

  const keyCandidates = [normalizedKey, `/${normalizedKey}`];

  const rows = await db
    .select({
      blockAuthorId: blocks.authorId,
      channelVisibility: channels.visibility,
      channelOwnerId: channels.ownerId,
    })
    .from(blocks)
    .leftJoin(connections, eq(connections.blockId, blocks.id))
    .leftJoin(channels, eq(channels.id, connections.channelId))
    .where(
      or(
        inArray(blocks.localFilePath, keyCandidates),
        inArray(blocks.thumbFilePath, keyCandidates)
      )
    );

  const references: MediaReferenceRecord[] = rows.map((row) => ({
    blockAuthorId: row.blockAuthorId,
    channelVisibility: row.channelVisibility ?? null,
    channelOwnerId: row.channelOwnerId ?? null,
  }));

  const ownerIds = new Set<string>();
  for (const ref of references) {
    if (ref.blockAuthorId) ownerIds.add(ref.blockAuthorId);
    if (ref.channelVisibility === "private" && ref.channelOwnerId) {
      ownerIds.add(ref.channelOwnerId);
    }
  }

  // Fast path: if open/closed or unlinked, cache public authorization and skip session lookup
  const guestDecision = evaluateMediaAccessPolicy(references, null);
  setCachedMediaAuth(normalizedKey, {
    isPublic: guestDecision.allowed,
    ownerIds: Array.from(ownerIds),
  });

  if (guestDecision.allowed) {
    return guestDecision;
  }

  const session = await getOptionalSession(request);
  return evaluateMediaAccessPolicy(references, session?.user.id ?? null);
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ key: string[] }> }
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
    const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
    const filename = path.basename(absolutePath);
    etag = buildEtag(filename, stat.size, stat.mtimeMs);
    baseHeaders = buildMediaResponseHeaders({
      contentType,
      etag,
      ext,
      isPrivateOnly: false,
    });

    const ifNoneMatch = request.headers.get("if-none-match");
    if (ifNoneMatch && ifNoneMatch.trim() === etag) {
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
    const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
    const filename = path.basename(absolutePath);
    etag = buildEtag(filename, stat.size, stat.mtimeMs);

    baseHeaders = buildMediaResponseHeaders({
      contentType,
      etag,
      ext,
      isPrivateOnly,
    });

    const ifNoneMatch = request.headers.get("if-none-match");
    if (ifNoneMatch && ifNoneMatch.trim() === etag) {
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

  const nodeStream = createReadStream(absolutePath);
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;

  return new NextResponse(webStream, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(stat.size),
    },
  });
}
