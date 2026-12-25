import { promises as fs } from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { blocks, discoveryItems } from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isValidUuid,
} from "@/lib/api-helpers";
import { evaluateArenaPushEligibility } from "@/lib/arena-sync-policy";
import { getOptionalSession, visibleBlockSql } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { ensureDemoStoreLoaded, getDemoBlockDetail } from "@/lib/demo-store";
import {
  extractImageSpecsFromSharpMetadata,
  parseJxlHeaderSpecs,
  parseStructuredTextPreview,
  readZipCentralDirectory,
  type ArchiveInspectionResult,
  type ExtractedImageSpecs,
  type StructuredDataPreviewResult,
} from "@/lib/media-decoders";
import { healDiscoveryItemMedia, healVaultBlockMedia } from "@/lib/media-heal";
import { parseArenaBlockPermalinkId } from "@/lib/pagination";
import {
  parseSvgDimensions,
  resolveMediaPath,
  SHARP_MAX_INPUT_PIXELS,
} from "@/lib/storage";
import type { BlockType } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_TEXT_PREVIEW_BYTES = 512 * 1024; // 512 KB bounded slice for data/text viewers

const ZIP_INSPECTABLE_EXTS = new Set([
  ".zip",
  ".epub",
  ".cbz",
  ".docx",
  ".xlsx",
  ".pptx",
  ".sketch",
  ".fig",
]);

const TEXT_INSPECTABLE_EXTS = new Set([
  ".csv",
  ".tsv",
  ".json",
  ".geojson",
  ".yaml",
  ".yml",
  ".xml",
  ".rss",
  ".atom",
  ".md",
  ".markdown",
  ".txt",
  ".css",
  ".toml",
  ".srt",
  ".vtt",
  ".ics",
  ".bib",
  ".tex",
]);

const IMAGE_INSPECTABLE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".heic",
  ".heif",
  ".tiff",
  ".tif",
  ".bmp",
  ".psd",
  ".jxl",
  ".svg",
]);

export interface BlockMediaInspectionResponse {
  blockId: string;
  localOnlyReason: string | null;
  imageSpecs: ExtractedImageSpecs | null;
  archive: ArchiveInspectionResult | null;
  structuredData: StructuredDataPreviewResult | null;
}

async function readFileSlice(
  absolutePath: string,
  maxBytes: number
): Promise<{ slice: Buffer; totalSize: number }> {
  const handle = await fs.open(absolutePath, "r");
  try {
    const stat = await handle.stat();
    const readLen = Math.min(stat.size, maxBytes);
    const buf = Buffer.allocUnsafe(readLen);
    const { bytesRead } = await handle.read(buf, 0, readLen, 0);
    return {
      slice: buf.subarray(0, bytesRead),
      totalSize: stat.size,
    };
  } finally {
    await handle.close();
  }
}

async function inspectLocalFile(params: {
  blockId: string;
  blockType: BlockType;
  localFilePath: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  width: number | null;
  height: number | null;
  syncState?: string | null;
  snapshot?: Record<string, unknown> | null;
}): Promise<BlockMediaInspectionResponse> {
  const localMeta =
    params.snapshot?.localMediaMeta &&
    typeof params.snapshot.localMediaMeta === "object"
      ? (params.snapshot.localMediaMeta as Record<string, unknown>)
      : null;

  let localOnlyReason: string | null =
    typeof localMeta?.localOnlyReason === "string"
      ? localMeta.localOnlyReason
      : null;

  if (!localOnlyReason && params.localFilePath && params.syncState === "local_only") {
    const eligibility = evaluateArenaPushEligibility({
      blockType: params.blockType,
      fileSizeBytes: params.fileSizeBytes,
      mimeType: params.mimeType,
      localFilePath: params.localFilePath,
    });
    if (!eligibility.eligible) {
      localOnlyReason = eligibility.reason;
    }
  }

  let imageSpecs: ExtractedImageSpecs | null =
    localMeta?.imageSpecs && typeof localMeta.imageSpecs === "object"
      ? (localMeta.imageSpecs as ExtractedImageSpecs)
      : null;
  let archive: ArchiveInspectionResult | null = null;
  let structuredData: StructuredDataPreviewResult | null = null;

  if (
    !params.localFilePath ||
    /^https?:\/\//i.test(params.localFilePath)
  ) {
    if (!imageSpecs && params.width && params.height) {
      imageSpecs = {
        width: params.width,
        height: params.height,
        megapixels: Number(((params.width * params.height) / 1_000_000).toFixed(2)),
        format: params.mimeType?.split("/")[1]?.toUpperCase() ?? null,
        colorSpace: null,
        iccProfile: null,
        bitDepth: null,
        channels: null,
        hasAlpha: null,
        densityDpi: null,
        cameraMake: null,
        cameraModel: null,
        lensModel: null,
        exposureTime: null,
        aperture: null,
        iso: null,
        focalLength: null,
        capturedAt: null,
        software: null,
      };
    }
    return {
      blockId: params.blockId,
      localOnlyReason,
      imageSpecs,
      archive,
      structuredData,
    };
  }

  let absolutePath: string;
  try {
    absolutePath = resolveMediaPath(params.localFilePath);
    const stat = await fs.stat(absolutePath);
    if (!stat.isFile()) {
      return {
        blockId: params.blockId,
        localOnlyReason,
        imageSpecs,
        archive,
        structuredData,
      };
    }
  } catch {
    return {
      blockId: params.blockId,
      localOnlyReason,
      imageSpecs,
      archive,
      structuredData,
    };
  }

  const ext = path.extname(absolutePath).toLowerCase();
  const mime = (params.mimeType ?? "").split(";")[0].trim().toLowerCase();

  // 1. Image EXIF / ICC / Megapixels inspection
  if (!imageSpecs && (IMAGE_INSPECTABLE_EXTS.has(ext) || mime.startsWith("image/"))) {
    if (ext === ".psd" || mime === "image/vnd.adobe.photoshop") {
      try {
        const { slice } = await readFileSlice(absolutePath, 32);
        if (slice.length >= 26 && slice.toString("ascii", 0, 4) === "8BPS") {
          const channels = slice.readUInt16BE(12);
          const h = slice.readUInt32BE(14);
          const w = slice.readUInt32BE(18);
          const depth = slice.readUInt16BE(22);
          const modeNum = slice.readUInt16BE(24);
          const colorSpace =
            modeNum === 4
              ? "cmyk"
              : modeNum === 1
                ? "grayscale"
                : modeNum === 3
                  ? "srgb"
                  : `mode-${modeNum}`;
          imageSpecs = {
            width: w || params.width,
            height: h || params.height,
            megapixels: w && h ? Number(((w * h) / 1_000_000).toFixed(2)) : null,
            format: "PSD",
            colorSpace,
            iccProfile: null,
            bitDepth: depth || null,
            channels: channels || null,
            hasAlpha: channels > 3,
            densityDpi: null,
            cameraMake: null,
            cameraModel: null,
            lensModel: null,
            exposureTime: null,
            aperture: null,
            iso: null,
            focalLength: null,
            capturedAt: null,
            software: "Adobe Photoshop",
          };
        }
      } catch {
        // Fallback below
      }
    } else if (ext === ".svg" || mime === "image/svg+xml") {
      try {
        const { slice } = await readFileSlice(absolutePath, 8192);
        const parsedSvg = parseSvgDimensions(slice.toString("utf8"));
        const w = parsedSvg?.width ?? params.width;
        const h = parsedSvg?.height ?? params.height;
        if (w && h) {
          imageSpecs = {
            width: w,
            height: h,
            megapixels: Number(((w * h) / 1_000_000).toFixed(2)),
            format: "SVG",
            colorSpace: null,
            iccProfile: null,
            bitDepth: null,
            channels: null,
            hasAlpha: true,
            densityDpi: null,
            cameraMake: null,
            cameraModel: null,
            lensModel: null,
            exposureTime: null,
            aperture: null,
            iso: null,
            focalLength: null,
            capturedAt: null,
            software: null,
          };
        }
      } catch {
        // Fallback below
      }
    } else {
      try {
        const meta = await sharp(absolutePath, {
          animated: false,
          failOn: "none",
          limitInputPixels: SHARP_MAX_INPUT_PIXELS,
        }).metadata();
        imageSpecs = extractImageSpecsFromSharpMetadata(meta);
      } catch {
        if (ext === ".jxl" || mime === "image/jxl") {
          try {
            const { slice } = await readFileSlice(absolutePath, 64 * 1024);
            imageSpecs = parseJxlHeaderSpecs(slice);
          } catch {
            imageSpecs = null;
          }
        }
      }
    }

    if (!imageSpecs && params.width && params.height) {
      imageSpecs = {
        width: params.width,
        height: params.height,
        megapixels: Number(((params.width * params.height) / 1_000_000).toFixed(2)),
        format: ext.replace(/^\./, "").toUpperCase() || null,
        colorSpace: null,
        iccProfile: null,
        bitDepth: null,
        channels: null,
        hasAlpha: null,
        densityDpi: null,
        cameraMake: null,
        cameraModel: null,
        lensModel: null,
        exposureTime: null,
        aperture: null,
        iso: null,
        focalLength: null,
        capturedAt: null,
        software: null,
      };
    }
  }

  // 2. Zero-decompression ZIP / EPUB / CBZ / Office archive directory inspection
  if (
    ZIP_INSPECTABLE_EXTS.has(ext) ||
    mime === "application/zip" ||
    mime === "application/epub+zip"
  ) {
    try {
      archive = await readZipCentralDirectory(absolutePath, {
        maxEntries: 500,
        formatLabel: ext.replace(/^\./, "").toUpperCase() || "ZIP",
      });
    } catch {
      archive = null;
    }
  }

  // 3. Bounded structured text / CSV / JSON / YAML / Markdown preview
  if (
    TEXT_INSPECTABLE_EXTS.has(ext) ||
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml"
  ) {
    try {
      const { slice, totalSize } = await readFileSlice(
        absolutePath,
        MAX_TEXT_PREVIEW_BYTES
      );
      structuredData = parseStructuredTextPreview(slice, totalSize, ext, mime);
    } catch {
      structuredData = null;
    }
  }

  return {
    blockId: params.blockId,
    localOnlyReason,
    imageSpecs,
    archive,
    structuredData,
  };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;

    if (isDemoModeEnabled()) {
      await ensureDemoStoreLoaded();
      const detail = await getDemoBlockDetail(id);
      if (!detail) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      const inspection = await inspectLocalFile({
        blockId: detail.id,
        blockType: detail.type,
        localFilePath: detail.localFilePath,
        mimeType: detail.mimeType,
        fileSizeBytes: detail.fileSizeBytes,
        width: detail.width,
        height: detail.height,
        syncState: detail.syncState,
      });
      return NextResponse.json(inspection, {
        headers: { "Cache-Control": "private, max-age=60" },
      });
    }

    const arenaPermalinkId = parseArenaBlockPermalinkId(id);
    if (!isValidUuid(id) && arenaPermalinkId === null) {
      return NextResponse.json({ error: "Invalid block ID." }, { status: 400 });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;

    // Support inspecting ephemeral Explore / Are.na blocks (`arena-<id>`) by healing into discovery-cache/
    if (arenaPermalinkId !== null) {
      const [localMatch] = await db
        .select({ id: blocks.id })
        .from(blocks)
        .where(and(eq(blocks.arenaBlockId, arenaPermalinkId), visibleBlockSql(viewerId)))
        .limit(1);

      if (!localMatch) {
        const [discRow] = await db
          .select()
          .from(discoveryItems)
          .where(eq(discoveryItems.arenaBlockId, arenaPermalinkId))
          .limit(1);

        const healed = await healDiscoveryItemMedia({
          discoveryItemId: discRow?.id ?? null,
          arenaBlockId: arenaPermalinkId,
          viewerId,
          mode: "asset",
        });

        if (!healed || !healed.localFilePath) {
          return NextResponse.json({
            blockId: id,
            localOnlyReason: null,
            imageSpecs: null,
            archive: null,
            structuredData: null,
          });
        }

        const inspection = await inspectLocalFile({
          blockId: id,
          blockType: discRow?.type ?? "Attachment",
          localFilePath: healed.localFilePath,
          mimeType: healed.mimeType,
          fileSizeBytes: healed.fileSizeBytes,
          width: null,
          height: null,
        });

        return NextResponse.json(inspection, {
          headers: { "Cache-Control": "private, max-age=60" },
        });
      }
    }

    const targetLookup =
      arenaPermalinkId !== null
        ? and(eq(blocks.arenaBlockId, arenaPermalinkId), visibleBlockSql(viewerId))
        : and(eq(blocks.id, id), visibleBlockSql(viewerId));

    const [row] = await db
      .select({
        id: blocks.id,
        type: blocks.type,
        localFilePath: blocks.localFilePath,
        mimeType: blocks.mimeType,
        fileSizeBytes: blocks.fileSizeBytes,
        width: blocks.width,
        height: blocks.height,
        syncState: blocks.syncState,
        arenaBlockId: blocks.arenaBlockId,
        arenaSnapshotJson: blocks.arenaSnapshotJson,
      })
      .from(blocks)
      .where(targetLookup)
      .limit(1);

    if (!row) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    let effectiveLocalFilePath = row.localFilePath;
    let effectiveMimeType = row.mimeType;
    let effectiveFileSize = row.fileSizeBytes;

    // Auto-heal unmirrored or missing local Are.na attachments/images before inspecting
    if (
      row.arenaBlockId &&
      (!effectiveLocalFilePath || /^https?:\/\//i.test(effectiveLocalFilePath))
    ) {
      const healed = await healVaultBlockMedia({
        blockId: row.id,
        viewerId,
        mode: "asset",
      }).catch(() => null);
      if (healed?.localFilePath) {
        effectiveLocalFilePath = healed.localFilePath;
        effectiveMimeType = healed.mimeType ?? effectiveMimeType;
        effectiveFileSize = healed.fileSizeBytes ?? effectiveFileSize;
      }
    }

    const inspection = await inspectLocalFile({
      blockId: row.id,
      blockType: row.type,
      localFilePath: effectiveLocalFilePath,
      mimeType: effectiveMimeType,
      fileSizeBytes: effectiveFileSize,
      width: row.width,
      height: row.height,
      syncState: row.syncState,
      snapshot: row.arenaSnapshotJson,
    });

    return NextResponse.json(inspection, {
      headers: { "Cache-Control": "private, max-age=60" },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
