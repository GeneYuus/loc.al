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
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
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

  // Fast path: if open/closed or unlinked, skip session DB lookup
  const guestDecision = evaluateMediaAccessPolicy(references, null);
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

  let isPrivateOnly = false;
  if (!demoMode) {
    try {
      const access = await resolveProductionMediaAccess(request, relativeKey);
      if (!access.allowed) {
        return NextResponse.json({ error: "Media not found." }, { status: 404 });
      }
      isPrivateOnly = access.isPrivateOnly;
    } catch {
      // Fail closed if DB visibility cannot be verified for a non-demo request
      return NextResponse.json({ error: "Media not found." }, { status: 404 });
    }
  }

  let stat;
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
  const etag = buildEtag(filename, stat.size, stat.mtimeMs);

  const baseHeaders = buildMediaResponseHeaders({
    contentType,
    etag,
    ext,
    isPrivateOnly,
  });

  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch.trim() === etag) {
    return new NextResponse(null, { status: 304, headers: baseHeaders });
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
