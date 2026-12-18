import { createHash, randomBytes } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { isDemoModeEnabled, resolveEffectiveMediaRoot } from "@/lib/demo-mode";

// Cap libvips thread pool to prevent CPU oversubscription under concurrent uploads/worker jobs
sharp.concurrency(2);

export type AllowedMimeType =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/gif"
  | "image/avif"
  | "image/heic"
  | "image/svg+xml"
  | "application/pdf"
  | "video/mp4"
  | "video/webm"
  | "video/quicktime"
  | "audio/mpeg"
  | "audio/mp4"
  | "audio/wav"
  | "audio/ogg"
  | "audio/flac"
  | "text/plain"
  | "text/markdown";

export interface DetectedFileType {
  mimeType: AllowedMimeType;
  extension: string;
  isThumbnailable: boolean;
}

export interface StoredMediaResult {
  sha256: string;
  /** Relative path within MEDIA_ROOT, e.g. `sha256/ab/<sha256>.png` */
  localFilePath: string;
  /** Relative thumbnail path within MEDIA_ROOT, e.g. `thumbs/ab/<sha256>.webp`, or null */
  thumbFilePath: string | null;
  mimeType: AllowedMimeType;
  extension: string;
  fileSizeBytes: number;
  width: number | null;
  height: number | null;
  deduplicated: boolean;
}

const THUMB_MAX_EDGE_PX = 600;
const DEFAULT_MAX_UPLOAD_MB = 50;

export function resolveMaxUploadBytes(
  rawMb: string | undefined = process.env.MAX_UPLOAD_MB
): number {
  if (typeof rawMb === "string" && /^\d+$/.test(rawMb.trim())) {
    const parsed = Number.parseInt(rawMb.trim(), 10);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed * 1024 * 1024;
    }
  }
  return DEFAULT_MAX_UPLOAD_MB * 1024 * 1024;
}

export const MAX_UPLOAD_BYTES = resolveMaxUploadBytes();

export function getMediaRoot(): string {
  return resolveEffectiveMediaRoot();
}

/**
 * Resolves a relative media path strictly inside MEDIA_ROOT, preventing path traversal.
 */
export function resolveMediaPath(relativePath: string): string {
  const root = getMediaRoot();
  const normalizedRelative = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const resolved = path.resolve(root, normalizedRelative);

  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error("Resolved media path escapes configured MEDIA_ROOT.");
  }

  return resolved;
}

function startsWithBytes(buffer: Buffer, signature: readonly number[], offset = 0): boolean {
  if (buffer.length < offset + signature.length) {
    return false;
  }
  for (let i = 0; i < signature.length; i++) {
    if (buffer[offset + i] !== signature[i]) {
      return false;
    }
  }
  return true;
}

function isLikelyMp3(buffer: Buffer): boolean {
  // ID3v2 container tag ("ID3")
  if (startsWithBytes(buffer, [0x49, 0x44, 0x33])) {
    return true;
  }
  // Raw MPEG-1/2 Layer III frame sync header
  if (buffer.length >= 2) {
    const b0 = buffer[0];
    const b1 = buffer[1];
    const syncValid = b0 === 0xff && (b1 & 0xe0) === 0xe0;
    const mpegVersion = (b1 >> 3) & 0x03; // 0x01 is reserved
    const layer = (b1 >> 1) & 0x03; // 0x01 is Layer III (MP3)
    if (syncValid && mpegVersion !== 0x01 && layer === 0x01) {
      return true;
    }
  }
  return false;
}

function isValidUtf8Text(buffer: Buffer): boolean {
  if (buffer.length === 0) {
    return false;
  }

  // Cap inspection to the first 8 KB to avoid decoding huge binary buffers into strings
  let sampleEnd = Math.min(buffer.length, 8192);
  if (buffer.length > 8192) {
    while (sampleEnd > 0 && (buffer[sampleEnd - 1] & 0xc0) === 0x80) {
      sampleEnd -= 1;
    }
    if (sampleEnd > 0 && (buffer[sampleEnd - 1] & 0x80) !== 0) {
      sampleEnd -= 1;
    }
  }
  const sample = buffer.subarray(0, sampleEnd);
  if (sample.length === 0) {
    return false;
  }

  // Reject NUL bytes (binary content)
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0x00) {
      return false;
    }
  }

  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(sample);
  } catch {
    return false;
  }

  // Reject buffers dominated by non-whitespace control characters
  let suspiciousControls = 0;
  const sampleLength = Math.min(decoded.length, 4096);
  for (let i = 0; i < sampleLength; i++) {
    const code = decoded.charCodeAt(i);
    const isControl =
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f;
    if (isControl) {
      suspiciousControls++;
    }
  }

  return suspiciousControls === 0;
}

function looksLikeSvg(text: string): boolean {
  const cleaned = text
    .replace(/^\uFEFF/, "")
    .trimStart()
    .replace(/^<\?xml[\s\S]*?\?>\s*/i, "")
    .replace(/^(?:<!--[\s\S]*?-->\s*)+/g, "")
    .replace(/^<!DOCTYPE\s+svg[^>]*>\s*/i, "")
    .trimStart();

  return /^<svg(?:\s|>|\/)/i.test(cleaned);
}

function looksLikeUnsafeHtml(text: string): boolean {
  const head = text.replace(/^\uFEFF/, "").trimStart().slice(0, 512).toLowerCase();
  return (
    head.startsWith("<!doctype html") ||
    head.startsWith("<html") ||
    head.startsWith("<script")
  );
}

/**
 * Sanitizes an SVG document to strip active content, XXE declarations,
 * inline event handlers, and executable URI schemes before persistence.
 */
export function sanitizeSvg(rawSvg: string): string {
  let sanitized = rawSvg.replace(/^\uFEFF/, "");

  // Strip DOCTYPE and ENTITY declarations (prevents XXE / billion laughs)
  sanitized = sanitized.replace(/<!DOCTYPE[\s\S]*?(?:\[[\s\S]*?\]\s*)?>/gi, "");
  sanitized = sanitized.replace(/<!ENTITY[\s\S]*?>/gi, "");

  // Remove active or embedded elements completely
  const forbiddenElements = [
    "script",
    "foreignObject",
    "iframe",
    "object",
    "embed",
    "applet",
    "audio",
    "video",
    "link",
    "meta",
    "base",
  ];

  for (const tag of forbiddenElements) {
    const pairedRegex = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
    const selfClosingRegex = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    sanitized = sanitized.replace(pairedRegex, "").replace(selfClosingRegex, "");
  }

  // Strip inline event handlers (onload=, onclick=, etc.)
  sanitized = sanitized.replace(
    /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    ""
  );

  // Strip dangerous URI schemes in href / xlink:href / src / action / formaction
  sanitized = sanitized.replace(
    /\s+((?:xlink:)?href|src|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
    (fullMatch, attrName: string, doubleVal?: string, singleVal?: string) => {
      const value = (doubleVal ?? singleVal ?? "").trim();
      const normalized = value.replace(/[\u0000-\u0020]+/g, "").toLowerCase();

      if (
        normalized.startsWith("javascript:") ||
        normalized.startsWith("vbscript:") ||
        normalized.startsWith("file:") ||
        (normalized.startsWith("data:") &&
          !/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(normalized))
      ) {
        return "";
      }

      // Block external network fetches from SVG <use> / <image> references
      if (normalized.startsWith("http:") || normalized.startsWith("https:") || normalized.startsWith("//")) {
        return "";
      }

      return ` ${attrName}="${value.replace(/"/g, "&quot;")}"`;
    }
  );

  // Strip CSS expressions / javascript: / external url() inside style attributes or <style> blocks
  sanitized = sanitized.replace(/expression\s*\(/gi, "");
  sanitized = sanitized.replace(/javascript\s*:/gi, "");
  sanitized = sanitized.replace(/@import\b[^;]*;?/gi, "");

  sanitized = sanitized.trim();

  if (!looksLikeSvg(sanitized)) {
    throw new Error("Sanitized payload is no longer a valid SVG document.");
  }

  return sanitized;
}

/**
 * Inspects an ISO BMFF ("ftyp") header to classify AVIF, HEIC/HEIF, M4A, MOV, or MP4.
 * Reads the ftyp box size (uint32BE at offset 0, clamped to min(buffer.length, 64)),
 * major brand (offset 8..12), and 4-byte compatible brands starting at offset 16.
 */
export function detectIsoBmffType(buffer: Buffer): DetectedFileType | null {
  if (buffer.length < 12 || !startsWithBytes(buffer, [0x66, 0x74, 0x79, 0x70], 4)) {
    return null;
  }

  const rawBoxSize = buffer.readUInt32BE(0);
  const clampedSize =
    rawBoxSize >= 12
      ? Math.min(rawBoxSize, buffer.length, 64)
      : Math.min(buffer.length, 64);

  const brands = new Set<string>();
  brands.add(buffer.toString("ascii", 8, 12));

  for (let offset = 16; offset + 4 <= clampedSize; offset += 4) {
    brands.add(buffer.toString("ascii", offset, offset + 4));
  }

  if (brands.has("avif") || brands.has("avis")) {
    return { mimeType: "image/avif", extension: "avif", isThumbnailable: true };
  }

  if (
    brands.has("heic") ||
    brands.has("heix") ||
    brands.has("hevc") ||
    brands.has("hevx") ||
    brands.has("mif1") ||
    brands.has("msf1")
  ) {
    return { mimeType: "image/heic", extension: "heic", isThumbnailable: true };
  }

  if (brands.has("M4A ") || brands.has("M4B ")) {
    return { mimeType: "audio/mp4", extension: "m4a", isThumbnailable: false };
  }

  if (brands.has("qt  ")) {
    return {
      mimeType: "video/quicktime",
      extension: "mov",
      isThumbnailable: false,
    };
  }

  return { mimeType: "video/mp4", extension: "mp4", isThumbnailable: false };
}

/**
 * Validates file magic bytes before writing to disk.
 * Allowed: PNG, JPEG, WebP, GIF, AVIF, HEIC, SVG, PDF, MP4, WebM, MOV, MP3, M4A, WAV, OGG, FLAC, plain text / Markdown.
 */
export function detectAllowedFileType(
  buffer: Buffer,
  originalFilename?: string
): DetectedFileType {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error("Cannot store an empty file.");
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mimeType: "image/png", extension: "png", isThumbnailable: true };
  }

  // JPEG: FF D8 FF
  if (startsWithBytes(buffer, [0xff, 0xd8, 0xff])) {
    return { mimeType: "image/jpeg", extension: "jpg", isThumbnailable: true };
  }

  // WebP: RIFF....WEBP
  if (
    startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46], 0) &&
    startsWithBytes(buffer, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return { mimeType: "image/webp", extension: "webp", isThumbnailable: true };
  }

  // GIF87a / GIF89a
  if (
    startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    startsWithBytes(buffer, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return { mimeType: "image/gif", extension: "gif", isThumbnailable: true };
  }

  // PDF: %PDF-
  if (startsWithBytes(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return {
      mimeType: "application/pdf",
      extension: "pdf",
      isThumbnailable: false,
    };
  }

  // ISO BMFF ("ftyp" at offset 4): AVIF, HEIC/HEIF, M4A, MOV, or MP4
  const isoBmff = detectIsoBmffType(buffer);
  if (isoBmff) {
    return isoBmff;
  }

  // WebM / EBML: 1A 45 DF A3
  if (startsWithBytes(buffer, [0x1a, 0x45, 0xdf, 0xa3])) {
    return { mimeType: "video/webm", extension: "webm", isThumbnailable: false };
  }

  // WAV: RIFF....WAVE
  if (
    startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46], 0) &&
    startsWithBytes(buffer, [0x57, 0x41, 0x56, 0x45], 8)
  ) {
    return { mimeType: "audio/wav", extension: "wav", isThumbnailable: false };
  }

  // OGG: OggS
  if (startsWithBytes(buffer, [0x4f, 0x67, 0x67, 0x53])) {
    return { mimeType: "audio/ogg", extension: "ogg", isThumbnailable: false };
  }

  // FLAC: fLaC
  if (startsWithBytes(buffer, [0x66, 0x4c, 0x61, 0x43])) {
    return { mimeType: "audio/flac", extension: "flac", isThumbnailable: false };
  }

  // MP3: ID3 tag or MPEG Layer III frame sync
  if (isLikelyMp3(buffer)) {
    return { mimeType: "audio/mpeg", extension: "mp3", isThumbnailable: false };
  }

  // Text-based formats: SVG, Markdown, or plain text
  if (isValidUtf8Text(buffer)) {
    const text = buffer.toString("utf8");

    if (looksLikeSvg(text)) {
      return {
        mimeType: "image/svg+xml",
        extension: "svg",
        isThumbnailable: true,
      };
    }

    if (looksLikeUnsafeHtml(text)) {
      throw new Error(
        "Unsupported file type: HTML documents are not permitted in the media store."
      );
    }

    const lowerName = originalFilename?.toLowerCase() ?? "";
    if (lowerName.endsWith(".md") || lowerName.endsWith(".markdown")) {
      return {
        mimeType: "text/markdown",
        extension: "md",
        isThumbnailable: false,
      };
    }

    return { mimeType: "text/plain", extension: "txt", isThumbnailable: false };
  }

  throw new Error(
    "Unsupported file signature. Allowed formats: PNG, JPEG, WebP, GIF, AVIF, HEIC, SVG, PDF, MP4, WebM, MOV, MP3, M4A, WAV, OGG, FLAC, plain text, or Markdown."
  );
}

async function fileExists(absolutePath: string): Promise<boolean> {
  try {
    await fs.access(absolutePath);
    return true;
  } catch {
    return false;
  }
}

async function writeFileAtomically(
  absolutePath: string,
  data: Buffer
): Promise<void> {
  const dir = path.dirname(absolutePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${absolutePath}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  try {
    await fs.writeFile(tempPath, data);
    await fs.rename(tempPath, absolutePath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw err;
  }
}

/**
 * Stores a file buffer into the SHA-256 content-addressed media store:
 * - Validates magic bytes (and sanitizes SVG payloads before hashing/writing)
 * - Writes original to `<MEDIA_ROOT>/sha256/<2-char>/<sha256>.<ext>` (deduplicated)
 * - Generates WebP thumbnail (max 600px longest edge) via sharp into
 *   `<MEDIA_ROOT>/thumbs/<2-char>/<sha256>.webp` for supported image types.
 */
export async function storeMediaBuffer(
  inputBuffer: Buffer,
  options?: { originalFilename?: string }
): Promise<StoredMediaResult> {
  const detected = detectAllowedFileType(
    inputBuffer,
    options?.originalFilename
  );

  // Sanitize SVG before hashing so deduplication hashes the clean canonical asset
  const finalBuffer =
    detected.mimeType === "image/svg+xml"
      ? Buffer.from(sanitizeSvg(inputBuffer.toString("utf8")), "utf8")
      : inputBuffer;

  const sha256 = createHash("sha256").update(finalBuffer).digest("hex");
  const prefix = sha256.slice(0, 2);

  const localFilePath = path.posix.join(
    "sha256",
    prefix,
    `${sha256}.${detected.extension}`
  );
  const absoluteOriginalPath = resolveMediaPath(localFilePath);

  const alreadyExists = await fileExists(absoluteOriginalPath);
  if (!alreadyExists) {
    await writeFileAtomically(absoluteOriginalPath, finalBuffer);
  }

  let width: number | null = null;
  let height: number | null = null;
  let thumbFilePath: string | null = null;

  const shouldSkipRasterThumb =
    isDemoModeEnabled() && detected.mimeType === "image/svg+xml";

  if (detected.isThumbnailable && !shouldSkipRasterThumb) {
    try {
      const image = sharp(finalBuffer, {
        animated: false,
        failOn: "none",
      });
      const metadata = await image.metadata();
      const isQuarterTurn =
        metadata.orientation === 5 ||
        metadata.orientation === 6 ||
        metadata.orientation === 7 ||
        metadata.orientation === 8;
      width = (isQuarterTurn ? metadata.height : metadata.width) ?? null;
      height = (isQuarterTurn ? metadata.width : metadata.height) ?? null;

      const candidateThumbRelative = path.posix.join(
        "thumbs",
        prefix,
        `${sha256}.webp`
      );
      const absoluteThumbPath = resolveMediaPath(candidateThumbRelative);

      if (!(await fileExists(absoluteThumbPath))) {
        const thumbBuffer = await image
          .clone()
          .rotate()
          .resize({
            width: THUMB_MAX_EDGE_PX,
            height: THUMB_MAX_EDGE_PX,
            fit: "inside",
            withoutEnlargement: true,
          })
          .webp({ quality: 80, effort: 3 })
          .toBuffer();

        await writeFileAtomically(absoluteThumbPath, thumbBuffer);
      }

      thumbFilePath = candidateThumbRelative;
    } catch {
      // If sharp cannot rasterize an edge-case image/HEIC/SVG, preserve the original safely.
      thumbFilePath = null;
    }
  } else if (detected.mimeType === "image/svg+xml") {
    width = 800;
    height = 800;
  }

  return {
    sha256,
    localFilePath,
    thumbFilePath,
    mimeType: detected.mimeType,
    extension: detected.extension,
    fileSizeBytes: finalBuffer.byteLength,
    width,
    height,
    deduplicated: alreadyExists,
  };
}

/**
 * Reads a stored media file by relative path with strict MEDIA_ROOT confinement.
 */
export async function readMediaFile(relativePath: string): Promise<Buffer> {
  const absolutePath = resolveMediaPath(relativePath);
  return fs.readFile(absolutePath);
}

/**
 * Lightweight stat-only check verifying a stored media file exists inside
 * MEDIA_ROOT and is a non-empty regular file (avoids full disk reads on unchanged sync ticks).
 */
export async function mediaFileExistsAndNonEmpty(
  relativePath: string | null | undefined
): Promise<boolean> {
  if (!relativePath) return false;
  try {
    const absolutePath = resolveMediaPath(relativePath);
    const stat = await fs.stat(absolutePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/**
 * Verifies a stored file exists inside MEDIA_ROOT and computes its current SHA-256 hex digest
 * via constant-memory streaming (`createReadStream` -> `createHash("sha256")`).
 * Returns null if the file is missing, empty, or unreadable.
 */
export async function verifyMediaFileSha256(
  relativePath: string | null | undefined
): Promise<string | null> {
  if (!relativePath) return null;
  let absolutePath: string;
  try {
    absolutePath = resolveMediaPath(relativePath);
    const stat = await fs.stat(absolutePath);
    if (!stat.isFile() || stat.size === 0) return null;
  } catch {
    return null;
  }

  return new Promise<string | null>((resolve) => {
    const hash = createHash("sha256");
    const stream = createReadStream(absolutePath, { highWaterMark: 64 * 1024 });
    let bytesRead = 0;
    let settled = false;

    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    stream.on("data", (chunk: string | Buffer) => {
      bytesRead += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
      hash.update(chunk);
    });
    stream.on("error", () => {
      stream.destroy();
      finish(null);
    });
    stream.on("end", () => {
      if (bytesRead === 0) {
        finish(null);
      } else {
        finish(hash.digest("hex"));
      }
    });
  });
}

function isLocalRelativeMediaKey(
  candidate: string | null | undefined
): candidate is string {
  if (!candidate) return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("data:")) {
    return false;
  }
  return true;
}

/**
 * Safely unlinks local media/thumbnail files under `MEDIA_ROOT` that are no longer
 * referenced by any remaining block or user record. Ignores remote URLs, missing files,
 * and paths still present in `stillReferencedPaths`. Never touches Are.na.
 */
export const DEFAULT_MEDIA_RECLAIM_CONCURRENCY = 16;

export async function reclaimUnreferencedMediaFiles(params: {
  candidatePaths: Iterable<string | null | undefined>;
  stillReferencedPaths: ReadonlySet<string>;
  concurrency?: number;
}): Promise<{ removedFiles: number; freedBytes: number }> {
  const uniquePaths: string[] = [];
  const seen = new Set<string>();
  for (const raw of params.candidatePaths) {
    if (!isLocalRelativeMediaKey(raw)) continue;
    const normalized = raw.trim().replace(/\\/g, "/").replace(/^\/+/, "");
    if (!normalized || seen.has(normalized)) continue;
    if (
      params.stillReferencedPaths.has(normalized) ||
      params.stillReferencedPaths.has(raw.trim())
    ) {
      continue;
    }
    seen.add(normalized);
    uniquePaths.push(normalized);
  }

  if (uniquePaths.length === 0) {
    return { removedFiles: 0, freedBytes: 0 };
  }

  const workerCount = Math.max(
    1,
    Math.min(
      Math.floor(params.concurrency ?? DEFAULT_MEDIA_RECLAIM_CONCURRENCY),
      uniquePaths.length,
      64
    )
  );

  let nextIdx = 0;
  let removedFiles = 0;
  let freedBytes = 0;

  const runWorker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= uniquePaths.length) return;
      const relPath = uniquePaths[idx];
      try {
        const absolutePath = resolveMediaPath(relPath);
        const stat = await fs.stat(absolutePath);
        if (!stat.isFile()) continue;
        await fs.unlink(absolutePath);
        removedFiles += 1;
        freedBytes += stat.size;
      } catch {
        // File already removed, missing, or invalid path outside MEDIA_ROOT — skip safely
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return { removedFiles, freedBytes };
}
