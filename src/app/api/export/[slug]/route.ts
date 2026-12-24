import { promises as fs } from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import yazl from "yazl";
import { db } from "@/db";
import { blocks, channels, comments, connections, users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import {
  canViewChannel,
  getOptionalSession,
  visibleChannelSql,
} from "@/lib/auth";
import { getChannelCollaboratorAccess } from "@/lib/channel-collaborators";
import {
  buildChannelExportHtml,
  buildChannelExportJson,
  sanitizeDownloadFilename,
  type ChannelExportPayload,
  type ExportConnectionItem,
} from "@/lib/channel-export";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { getDemoBlockDetail, getDemoChannelDetail } from "@/lib/demo-store";
import { BLOCK_SUMMARY_COLUMNS } from "@/lib/serializers";
import { resolveMediaPath } from "@/lib/storage";
import type {
  BlockSummary,
  ChannelSummary,
  CommentWithAuthor,
  LinkedChannelSummary,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ExportFormat = "json" | "html" | "zip";

function parseFormat(raw: string | null): ExportFormat | null {
  if (!raw || raw.trim() === "") return "json";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "json" || normalized === "html" || normalized === "zip") {
    return normalized;
  }
  return null;
}

function buildZipEntryName(relativeMediaPath: string): string {
  const normalized = relativeMediaPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\.\.+/g, "");
  return path.posix.join("media", normalized);
}

function nodeStreamToWebReadable(
  stream: NodeJS.ReadableStream
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      stream.on("data", (chunk: Buffer | string) => {
        const bytes =
          typeof chunk === "string"
            ? new TextEncoder().encode(chunk)
            : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        controller.enqueue(bytes);
      });
      stream.on("end", () => {
        controller.close();
      });
      stream.on("error", (err) => {
        controller.error(err);
      });
    },
    cancel() {
      const destroyable = stream as NodeJS.ReadableStream & {
        destroy?: () => void;
      };
      destroyable.destroy?.();
    },
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await context.params;
    const { searchParams } = new URL(request.url);
    const format = parseFormat(searchParams.get("format"));

    if (!format) {
      return NextResponse.json(
        { error: "Invalid export format. Expected json, html, or zip." },
        { status: 400 }
      );
    }

    if (isDemoModeEnabled()) {
      const detail = await getDemoChannelDetail(slug);
      if (!detail) {
        return NextResponse.json(
          { error: "Channel not found." },
          { status: 404 }
        );
      }

      const exportBlocks: ExportConnectionItem[] = [];
      for (const conn of detail.connections) {
        const blockDetail = await getDemoBlockDetail(conn.blockId);
        exportBlocks.push({
          connectionId: conn.connectionId,
          position: conn.position,
          isPinned: conn.isPinned,
          connectedAt: conn.connectedAt,
          block: conn.block,
          comments: blockDetail?.comments ?? [],
        });
      }

      const demoPayload: ChannelExportPayload = {
        schemaVersion: "loc.al/channel-export/v1",
        exportedAt: new Date().toISOString(),
        channel: detail,
        blocks: exportBlocks,
      };

      const fileStem = sanitizeDownloadFilename(detail.slug);

      if (format === "json") {
        return new NextResponse(buildChannelExportJson(demoPayload), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="${fileStem}.json"`,
            "Cache-Control": "no-store",
          },
        });
      }

      if (format === "html") {
        return new NextResponse(buildChannelExportHtml(demoPayload), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Disposition": `attachment; filename="${fileStem}.html"`,
            "Content-Security-Policy":
              "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self';",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          },
        });
      }

      const mediaPathMap = new Map<string, string>();
      const mediaDiskEntries: Array<{ absolutePath: string; zipPath: string }> =
        [];
      const seenRelative = new Set<string>();

      for (const entry of exportBlocks) {
        const candidatePaths = [
          entry.block.localFilePath,
          entry.block.thumbFilePath,
        ].filter((p): p is string => Boolean(p));

        for (const relPath of candidatePaths) {
          if (seenRelative.has(relPath)) continue;
          seenRelative.add(relPath);
          try {
            const absPath = resolveMediaPath(relPath);
            const stat = await fs.stat(absPath);
            if (!stat.isFile()) continue;
            const zipEntryPath = buildZipEntryName(relPath);
            mediaPathMap.set(relPath, zipEntryPath);
            mediaDiskEntries.push({
              absolutePath: absPath,
              zipPath: zipEntryPath,
            });
          } catch {
            // Skip missing files
          }
        }
      }

      const zipfile = new yazl.ZipFile();
      zipfile.addBuffer(
        Buffer.from(buildChannelExportJson(demoPayload, mediaPathMap), "utf8"),
        "index.json"
      );
      zipfile.addBuffer(
        Buffer.from(
          buildChannelExportHtml(demoPayload, { mediaPathMap }),
          "utf8"
        ),
        "index.html"
      );
      for (const fileEntry of mediaDiskEntries) {
        zipfile.addFile(fileEntry.absolutePath, fileEntry.zipPath);
      }
      zipfile.end();

      return new NextResponse(nodeStreamToWebReadable(zipfile.outputStream), {
        status: 200,
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${fileStem}.zip"`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;

    const [channelRow] = await db
      .select({
        channel: channels,
        ownerUsername: users.username,
        ownerFullName: users.fullName,
      })
      .from(channels)
      .innerJoin(users, eq(channels.ownerId, users.id))
      .where(eq(channels.slug, slug))
      .limit(1);

    const collabAccess =
      channelRow && viewerId && channelRow.channel.ownerId !== viewerId
        ? await getChannelCollaboratorAccess(channelRow.channel.id, viewerId)
        : { isCollaborator: false, canAddBlocks: false };
    if (
      !channelRow ||
      !canViewChannel(
        { ...channelRow.channel, isCollaborator: collabAccess.isCollaborator },
        viewerId
      )
    ) {
      return NextResponse.json({ error: "Channel not found." }, { status: 404 });
    }

    const connRows = await db
      .select({
        connection: connections,
        block: BLOCK_SUMMARY_COLUMNS,
        authorUsername: users.username,
        authorFullName: users.fullName,
      })
      .from(connections)
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .innerJoin(users, eq(blocks.authorId, users.id))
      .where(eq(connections.channelId, channelRow.channel.id))
      .orderBy(
        desc(connections.isPinned),
        asc(connections.position),
        desc(connections.connectedAt)
      );

    const blockIds = Array.from(new Set(connRows.map((row) => row.block.id)));
    const linkedIds = Array.from(
      new Set(
        connRows
          .map((r) => r.block.linkedChannelId)
          .filter((id): id is string => Boolean(id))
      )
    );

    const [
      connCountRows,
      linkedRows,
      linkedCountRows,
      commentRows,
    ] = await Promise.all([
      blockIds.length > 0
        ? db
            .select({
              blockId: connections.blockId,
              count: sql<number>`count(*)::int`,
            })
            .from(connections)
            .where(inArray(connections.blockId, blockIds))
            .groupBy(connections.blockId)
        : Promise.resolve([]),
      linkedIds.length > 0
        ? db
            .select({
              id: channels.id,
              slug: channels.slug,
              title: channels.title,
              visibility: channels.visibility,
              ownerUsername: users.username,
            })
            .from(channels)
            .innerJoin(users, eq(channels.ownerId, users.id))
            .where(
              and(inArray(channels.id, linkedIds), visibleChannelSql(viewerId))
            )
        : Promise.resolve([]),
      linkedIds.length > 0
        ? db
            .select({
              channelId: connections.channelId,
              count: sql<number>`count(*)::int`,
            })
            .from(connections)
            .where(inArray(connections.channelId, linkedIds))
            .groupBy(connections.channelId)
        : Promise.resolve([]),
      blockIds.length > 0
        ? db
            .select({
              id: comments.id,
              blockId: comments.blockId,
              authorId: comments.authorId,
              authorUsername: users.username,
              authorFullName: users.fullName,
              bodyMd: comments.bodyMd,
              createdAt: comments.createdAt,
            })
            .from(comments)
            .innerJoin(users, eq(comments.authorId, users.id))
            .where(inArray(comments.blockId, blockIds))
            .orderBy(asc(comments.createdAt))
        : Promise.resolve([]),
    ]);

    const connCountMap = new Map<string, number>();
    for (const r of connCountRows) {
      connCountMap.set(r.blockId, Number(r.count ?? 0));
    }
    const linkedCountMap = new Map<string, number>();
    for (const r of linkedCountRows) {
      linkedCountMap.set(r.channelId, Number(r.count ?? 0));
    }

    const linkedMap = new Map<string, LinkedChannelSummary>();
    for (const lr of linkedRows) {
      linkedMap.set(lr.id, {
        id: lr.id,
        slug: lr.slug,
        title: lr.title,
        visibility: lr.visibility,
        ownerUsername: lr.ownerUsername,
        blockCount: linkedCountMap.get(lr.id) ?? 0,
      });
    }

    const commentsByBlock = new Map<string, CommentWithAuthor[]>();
    for (const cm of commentRows) {
      const list = commentsByBlock.get(cm.blockId) ?? [];
      list.push({
        id: cm.id,
        blockId: cm.blockId,
        authorId: cm.authorId,
        authorUsername: cm.authorUsername,
        authorFullName: cm.authorFullName,
        bodyMd: cm.bodyMd,
        createdAt: cm.createdAt.toISOString(),
      });
      commentsByBlock.set(cm.blockId, list);
    }

    const channelSummary: ChannelSummary = {
      id: channelRow.channel.id,
      ownerId: channelRow.channel.ownerId,
      ownerUsername: channelRow.ownerUsername,
      ownerFullName: channelRow.ownerFullName,
      slug: channelRow.channel.slug,
      title: channelRow.channel.title,
      descriptionMd: channelRow.channel.descriptionMd,
      visibility: channelRow.channel.visibility,
      arenaChannelId: channelRow.channel.arenaChannelId,
      arenaSlug: channelRow.channel.arenaSlug,
      bridgeSyncMode: channelRow.channel.bridgeSyncMode,
      lastSyncedAt: channelRow.channel.lastSyncedAt
        ? channelRow.channel.lastSyncedAt.toISOString()
        : null,
      createdAt: channelRow.channel.createdAt.toISOString(),
      updatedAt: channelRow.channel.updatedAt.toISOString(),
      blockCount: connRows.length,
    };

    const exportBlocks: ExportConnectionItem[] = connRows.map((row) => {
      const blockComments = commentsByBlock.get(row.block.id) ?? [];
      const blockSummary: BlockSummary = {
        id: row.block.id,
        authorId: row.block.authorId,
        authorUsername: row.authorUsername,
        authorFullName: row.authorFullName,
        type: row.block.type,
        origin: row.block.origin,
        title: row.block.title,
        descriptionMd: row.block.descriptionMd,
        contentMd: row.block.contentMd,
        sourceUrl: row.block.sourceUrl,
        embedHtml: row.block.embedHtml,
        altText: row.block.altText,
        localFilePath: row.block.localFilePath,
        thumbFilePath: row.block.thumbFilePath,
        mimeType: row.block.mimeType,
        fileSizeBytes: row.block.fileSizeBytes,
        width: row.block.width,
        height: row.block.height,
        linkedChannelId: row.block.linkedChannelId,
        linkedChannel: row.block.linkedChannelId
          ? (linkedMap.get(row.block.linkedChannelId) ?? null)
          : null,
        arenaBlockId: row.block.arenaBlockId,
        arenaSourceUrl: row.block.arenaSourceUrl,
        createdAt: row.block.createdAt.toISOString(),
        updatedAt: row.block.updatedAt.toISOString(),
        connectionCount: connCountMap.get(row.block.id) ?? 0,
        commentCount: blockComments.length,
      };

      return {
        connectionId: row.connection.id,
        position: row.connection.position,
        isPinned: row.connection.isPinned,
        connectedAt: row.connection.connectedAt.toISOString(),
        block: blockSummary,
        comments: blockComments,
      };
    });

    const payload: ChannelExportPayload = {
      schemaVersion: "loc.al/channel-export/v1",
      exportedAt: new Date().toISOString(),
      channel: channelSummary,
      blocks: exportBlocks,
    };

    const fileStem = sanitizeDownloadFilename(channelSummary.slug);

    if (format === "json") {
      const jsonText = buildChannelExportJson(payload);
      return new NextResponse(jsonText, {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${fileStem}.json"`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (format === "html") {
      const htmlText = buildChannelExportHtml(payload);
      return new NextResponse(htmlText, {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Disposition": `attachment; filename="${fileStem}.html"`,
          "Content-Security-Policy":
            "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self';",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    }

    // format === "zip": Streaming ZIP bundling index.json, offline index.html, and /data/media files
    const mediaPathMap = new Map<string, string>();
    const mediaDiskEntries: Array<{ absolutePath: string; zipPath: string }> =
      [];
    const seenRelative = new Set<string>();

    for (const entry of exportBlocks) {
      const candidatePaths = [
        entry.block.localFilePath,
        entry.block.thumbFilePath,
      ].filter((p): p is string => Boolean(p));

      for (const relPath of candidatePaths) {
        if (seenRelative.has(relPath)) continue;
        seenRelative.add(relPath);

        try {
          const absPath = resolveMediaPath(relPath);
          const stat = await fs.stat(absPath);
          if (!stat.isFile()) continue;

          const zipEntryPath = buildZipEntryName(relPath);
          mediaPathMap.set(relPath, zipEntryPath);
          mediaDiskEntries.push({
            absolutePath: absPath,
            zipPath: zipEntryPath,
          });
        } catch {
          // Skip missing or out-of-root media files without breaking archive export
        }
      }
    }

    const indexJsonBuffer = Buffer.from(
      buildChannelExportJson(payload, mediaPathMap),
      "utf8"
    );
    const indexHtmlBuffer = Buffer.from(
      buildChannelExportHtml(payload, { mediaPathMap }),
      "utf8"
    );

    const zipfile = new yazl.ZipFile();
    zipfile.addBuffer(indexJsonBuffer, "index.json");
    zipfile.addBuffer(indexHtmlBuffer, "index.html");

    for (const fileEntry of mediaDiskEntries) {
      zipfile.addFile(fileEntry.absolutePath, fileEntry.zipPath);
    }

    zipfile.end();

    const webStream = nodeStreamToWebReadable(zipfile.outputStream);

    return new NextResponse(webStream, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${fileStem}.zip"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
