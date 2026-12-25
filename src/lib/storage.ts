import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import sharp, { type Sharp } from "sharp";
import { isDemoModeEnabled, resolveEffectiveMediaRoot } from "@/lib/demo-mode";
import {
  decodeBmpToRgba,
  decodePsdCompositeToRgba,
  extractImageSpecsFromSharpMetadata,
  parseJxlHeaderSpecs,
  type ExtractedImageSpecs,
} from "@/lib/media-decoders";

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
  | "image/bmp"
  | "image/tiff"
  | "image/x-icon"
  | "image/jxl"
  | "image/vnd.adobe.photoshop"
  | "application/pdf"
  | "application/postscript"
  | "application/epub+zip"
  | "application/zip"
  | "application/gzip"
  | "application/x-7z-compressed"
  | "application/vnd.rar"
  | "application/rtf"
  | "application/json"
  | "application/xml"
  | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  | "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  | "application/octet-stream"
  | "video/mp4"
  | "video/webm"
  | "video/quicktime"
  | "video/x-matroska"
  | "video/x-msvideo"
  | "video/3gpp"
  | "video/ogg"
  | "audio/mpeg"
  | "audio/mp4"
  | "audio/wav"
  | "audio/ogg"
  | "audio/flac"
  | "audio/aiff"
  | "audio/aac"
  | "audio/midi"
  | "font/woff"
  | "font/woff2"
  | "font/otf"
  | "font/ttf"
  | "model/gltf-binary"
  | "model/gltf+json"
  | "text/plain"
  | "text/markdown"
  | "text/csv"
  | "text/tab-separated-values"
  | "text/css"
  | "text/vtt"
  | "text/calendar"
  | (string & {});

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
  /** Tiny inline 24px WebP data URL (`data:image/webp;base64,...`) for frame-0 frosted blur-up */
  blurDataUrl: string | null;
  mimeType: AllowedMimeType;
  extension: string;
  fileSizeBytes: number;
  width: number | null;
  height: number | null;
  deduplicated: boolean;
  imageSpecs?: ExtractedImageSpecs | null;
}

export class UploadTooLargeError extends Error {
  readonly code = "UPLOAD_TOO_LARGE";
  readonly maxBytes: number;
  constructor(maxBytes: number) {
    const maxMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    super(`File exceeds the ${maxMb} MB upload limit.`);
    this.name = "UploadTooLargeError";
    this.maxBytes = maxBytes;
  }
}

export const THUMB_MAX_EDGE_PX = 1200;
export const DEFAULT_MAX_UPLOAD_MB = 500;
export const SHARP_MAX_INPUT_PIXELS = 500_000_000; // 500 MP ceiling (blocks gigapixel bombs)
const MAX_JS_DECODE_FILE_BYTES = 150 * 1024 * 1024;
const STREAM_SNIFF_BYTES = 64 * 1024;

const BLOCKED_EXECUTABLE_EXTENSIONS = new Set([
  "exe",
  "dll",
  "bat",
  "cmd",
  "com",
  "msi",
  "scr",
  "pif",
  "cpl",
  "vbs",
  "vbe",
  "js",
  "mjs",
  "cjs",
  "jse",
  "wsf",
  "wsh",
  "ps1",
  "psm1",
  "psd1",
  "sh",
  "bash",
  "zsh",
  "csh",
  "ksh",
  "app",
  "dmg",
  "pkg",
  "deb",
  "rpm",
  "apk",
  "jar",
  "war",
  "ear",
  "html",
  "htm",
  "xhtml",
  "hta",
  "mht",
  "mhtml",
  "php",
  "phtml",
  "jsp",
  "asp",
  "aspx",
  "cgi",
  "pl",
  "py",
  "rb",
  "lnk",
  "reg",
  "inf",
  "sys",
  "drv",
]);

const SAFE_TEXT_EXTENSIONS: Record<string, { mimeType: AllowedMimeType; extension: string }> = {
  md: { mimeType: "text/markdown", extension: "md" },
  markdown: { mimeType: "text/markdown", extension: "md" },
  json: { mimeType: "application/json", extension: "json" },
  geojson: { mimeType: "application/json", extension: "geojson" },
  csv: { mimeType: "text/csv", extension: "csv" },
  tsv: { mimeType: "text/tab-separated-values", extension: "tsv" },
  xml: { mimeType: "application/xml", extension: "xml" },
  rss: { mimeType: "application/xml", extension: "rss" },
  atom: { mimeType: "application/xml", extension: "atom" },
  yaml: { mimeType: "text/plain", extension: "yaml" },
  yml: { mimeType: "text/plain", extension: "yml" },
  toml: { mimeType: "text/plain", extension: "toml" },
  css: { mimeType: "text/css", extension: "css" },
  srt: { mimeType: "text/plain", extension: "srt" },
  vtt: { mimeType: "text/vtt", extension: "vtt" },
  ics: { mimeType: "text/calendar", extension: "ics" },
  bib: { mimeType: "text/plain", extension: "bib" },
  tex: { mimeType: "text/plain", extension: "tex" },
  obj: { mimeType: "text/plain", extension: "obj" },
  stl: { mimeType: "text/plain", extension: "stl" },
  gltf: { mimeType: "model/gltf+json", extension: "gltf" },
  txt: { mimeType: "text/plain", extension: "txt" },
};

const ZIP_DERIVED_EXTENSIONS: Record<string, { mimeType: AllowedMimeType; extension: string }> = {
  epub: { mimeType: "application/epub+zip", extension: "epub" },
  docx: {
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    extension: "docx",
  },
  xlsx: {
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    extension: "xlsx",
  },
  pptx: {
    mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    extension: "pptx",
  },
  sketch: { mimeType: "application/zip", extension: "sketch" },
  fig: { mimeType: "application/zip", extension: "fig" },
  cbz: { mimeType: "application/zip", extension: "cbz" },
  usdz: { mimeType: "application/octet-stream", extension: "usdz" },
};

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

function extractNormalizedExtension(originalFilename?: string): string | null {
  if (!originalFilename) return null;
  const base = originalFilename.trim().split(/[\\/]/).pop() ?? "";
  const cleaned = base.split("?")[0]?.split("#")[0] ?? "";
  const dotIndex = cleaned.lastIndexOf(".");
  if (dotIndex <= 0 || dotIndex === cleaned.length - 1) return null;
  const rawExt = cleaned.slice(dotIndex + 1).toLowerCase();
  if (!/^[a-z0-9]{1,10}$/.test(rawExt)) return null;
  return rawExt;
}

function isBlockedExecutableBinary(buffer: Buffer): boolean {
  // Windows PE / DOS MZ executable ("MZ")
  if (startsWithBytes(buffer, [0x4d, 0x5a])) {
    return true;
  }
  // Unix / Linux ELF executable
  if (startsWithBytes(buffer, [0x7f, 0x45, 0x4c, 0x46])) {
    return true;
  }
  // macOS Mach-O / Universal binary headers
  if (
    startsWithBytes(buffer, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWithBytes(buffer, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWithBytes(buffer, [0xce, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(buffer, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(buffer, [0xca, 0xfe, 0xba, 0xbe]) ||
    startsWithBytes(buffer, [0xbe, 0xba, 0xfe, 0xca])
  ) {
    return true;
  }
  // WebAssembly binary executable module ("\0asm")
  if (startsWithBytes(buffer, [0x00, 0x61, 0x73, 0x6d])) {
    return true;
  }
  // Shebang script ("#!/" or "#! /")
  if (
    startsWithBytes(buffer, [0x23, 0x21]) &&
    buffer.length >= 3 &&
    (buffer[2] === 0x2f || buffer[2] === 0x20 || buffer[2] === 0x09)
  ) {
    return true;
  }
  return false;
}

export function isAnimatedWebpBuffer(buffer: Buffer): boolean {
  if (
    buffer.length < 21 ||
    !startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46], 0) ||
    !startsWithBytes(buffer, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return false;
  }
  // VP8X extended chunk header at offset 12..16; animation flag is bit 1 (0x02) of byte 20
  if (startsWithBytes(buffer, [0x56, 0x50, 0x38, 0x58], 12)) {
    return (buffer[20] & 0x02) !== 0;
  }
  return false;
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

function isLikelyAdtsAac(buffer: Buffer): boolean {
  if (buffer.length < 2) return false;
  const b0 = buffer[0];
  const b1 = buffer[1];
  return b0 === 0xff && (b1 === 0xf1 || b1 === 0xf9);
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

const MAX_SVG_HEADER_SCAN_CHARS = 16 * 1024;
export const MAX_SVG_SANITIZE_BYTES = 10 * 1024 * 1024; // 10 MB safety ceiling for SVG sanitization

/**
 * Linear-time SVG header check on a bounded 16 KB prefix (no nested-quantifier regexes).
 */
export function looksLikeSvg(text: string): boolean {
  let cursor = text.slice(0, MAX_SVG_HEADER_SCAN_CHARS);
  if (cursor.startsWith("\uFEFF")) {
    cursor = cursor.slice(1);
  }

  let idx = 0;
  const len = cursor.length;
  while (idx < len) {
    while (idx < len && cursor.charCodeAt(idx) <= 0x20) idx++;
    if (cursor.startsWith("<?", idx)) {
      const end = cursor.indexOf("?>", idx + 2);
      if (end === -1) return false;
      idx = end + 2;
      continue;
    }
    if (cursor.startsWith("<!--", idx)) {
      const end = cursor.indexOf("-->", idx + 4);
      if (end === -1) return false;
      idx = end + 3;
      continue;
    }
    if (/^<!DOCTYPE\s/i.test(cursor.slice(idx, idx + 12))) {
      const end = cursor.indexOf(">", idx + 9);
      if (end === -1) return false;
      idx = end + 1;
      continue;
    }
    break;
  }

  return /^<svg(?:\s|>|\/)/i.test(cursor.slice(idx, idx + 16));
}

export function looksLikeSvgBuffer(buffer: Buffer): boolean {
  if (!buffer || buffer.length === 0) return false;
  if (!isValidUtf8Text(buffer)) return false;
  return looksLikeSvg(buffer.subarray(0, MAX_SVG_HEADER_SCAN_CHARS).toString("utf8"));
}

function parseSvgNumericAttr(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("%")) return null;
  const match = /^([0-9]+(?:\.[0-9]+)?)(?:px)?$/i.exec(trimmed);
  if (!match) return null;
  const val = Math.round(Number.parseFloat(match[1]));
  if (!Number.isFinite(val) || val <= 0 || val > 32768) return null;
  return val;
}

/**
 * Extracts intrinsic SVG width/height from the opening `<svg>` tag (width/height or viewBox)
 * within the first 8 KB in O(1) time without ever invoking Sharp / librsvg.
 */
export function parseSvgDimensions(
  svgText: string
): { width: number; height: number } | null {
  const head = svgText.slice(0, 8192);
  const tagMatch = /<svg\b([^>]*)>/i.exec(head);
  if (!tagMatch) return null;
  const attrs = tagMatch[1] ?? "";

  const widthMatch = /\bwidth\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const heightMatch = /\bheight\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const explicitW = parseSvgNumericAttr(widthMatch?.[1] ?? widthMatch?.[2]);
  const explicitH = parseSvgNumericAttr(heightMatch?.[1] ?? heightMatch?.[2]);
  if (explicitW && explicitH) {
    return { width: explicitW, height: explicitH };
  }

  const viewBoxMatch = /\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const viewBoxRaw = (viewBoxMatch?.[1] ?? viewBoxMatch?.[2] ?? "").trim();
  if (viewBoxRaw) {
    const parts = viewBoxRaw.split(/[\s,]+/).map((p) => Number.parseFloat(p));
    if (
      parts.length === 4 &&
      Number.isFinite(parts[2]) &&
      Number.isFinite(parts[3]) &&
      parts[2] > 0 &&
      parts[3] > 0
    ) {
      const vbW = Math.min(32768, Math.max(1, Math.round(parts[2])));
      const vbH = Math.min(32768, Math.max(1, Math.round(parts[3])));
      return { width: vbW, height: vbH };
    }
  }

  return null;
}

/**
 * Linear-time O(n) removal of paired and self-closing forbidden SVG tags.
 * Immune to ReDoS on multi-megabyte SVGs or unclosed tags.
 */
function stripForbiddenSvgTag(input: string, tagName: string): string {
  const lower = input.toLowerCase();
  const openNeedle = `<${tagName.toLowerCase()}`;
  const closeNeedle = `</${tagName.toLowerCase()}`;
  if (!lower.includes(openNeedle)) return input;

  let out = "";
  let pos = 0;
  const len = input.length;

  while (pos < len) {
    const start = lower.indexOf(openNeedle, pos);
    if (start === -1) {
      out += input.slice(pos);
      break;
    }

    const nextChar = lower[start + openNeedle.length] ?? "";
    const isWordBoundary =
      nextChar === "" ||
      nextChar === ">" ||
      nextChar === "/" ||
      nextChar.charCodeAt(0) <= 0x20;

    if (!isWordBoundary) {
      out += input.slice(pos, start + openNeedle.length);
      pos = start + openNeedle.length;
      continue;
    }

    out += input.slice(pos, start);

    const openEnd = input.indexOf(">", start + openNeedle.length);
    if (openEnd === -1) {
      // Unterminated tag at EOF — drop remainder safely
      pos = len;
      break;
    }

    const isSelfClosing = input[openEnd - 1] === "/";
    if (isSelfClosing) {
      pos = openEnd + 1;
      continue;
    }

    const closeStart = lower.indexOf(closeNeedle, openEnd + 1);
    if (closeStart === -1) {
      // Unclosed paired tag (e.g. stray <meta> or <link>) — strip only the opening tag
      pos = openEnd + 1;
      continue;
    }

    const closeEnd = input.indexOf(">", closeStart + closeNeedle.length);
    pos = closeEnd === -1 ? len : closeEnd + 1;
  }

  return out;
}

function stripSvgDeclarations(input: string): string {
  const lower = input.toLowerCase();
  if (!lower.includes("<!doctype") && !lower.includes("<!entity")) {
    return input;
  }

  let out = "";
  let pos = 0;
  const len = input.length;

  while (pos < len) {
    const dtIdx = lower.indexOf("<!doctype", pos);
    const entIdx = lower.indexOf("<!entity", pos);
    let next = -1;
    if (dtIdx !== -1 && entIdx !== -1) next = Math.min(dtIdx, entIdx);
    else if (dtIdx !== -1) next = dtIdx;
    else if (entIdx !== -1) next = entIdx;

    if (next === -1) {
      out += input.slice(pos);
      break;
    }

    out += input.slice(pos, next);
    let i = next + 2;
    let bracketDepth = 0;
    while (i < len) {
      const ch = input[i];
      if (ch === "[") bracketDepth++;
      else if (ch === "]" && bracketDepth > 0) bracketDepth--;
      else if (ch === ">" && bracketDepth === 0) {
        i++;
        break;
      }
      i++;
    }
    pos = i;
  }

  return out;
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
  if (Buffer.byteLength(rawSvg, "utf8") > MAX_SVG_SANITIZE_BYTES) {
    throw new Error(
      "SVG exceeds the 10 MB safe sanitization limit and cannot be processed inline."
    );
  }

  let sanitized = rawSvg.replace(/^\uFEFF/, "");

  // Strip DOCTYPE and ENTITY declarations in O(n) (prevents XXE / billion laughs & ReDoS)
  sanitized = stripSvgDeclarations(sanitized);

  // Remove active or embedded elements completely in linear O(n) time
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
    sanitized = stripForbiddenSvgTag(sanitized, tag);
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
 * Inspects an ISO BMFF ("ftyp") header to classify AVIF, HEIC/HEIF, M4A, MOV, 3GP, or MP4.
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

  for (const brand of brands) {
    if (brand.startsWith("3gp") || brand.startsWith("3g2")) {
      return { mimeType: "video/3gpp", extension: "3gp", isThumbnailable: false };
    }
  }

  return { mimeType: "video/mp4", extension: "mp4", isThumbnailable: false };
}

/**
 * Validates and classifies a file before writing to disk.
 * Blocks native executables, shell/active scripts, and raw HTML documents;
 * accurately detects rich media/creative/archive formats; and preserves
 * original bytes for any other non-executable file.
 */
export function detectAllowedFileType(
  buffer: Buffer,
  originalFilename?: string
): DetectedFileType {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error("Cannot store an empty file.");
  }

  if (isBlockedExecutableBinary(buffer)) {
    throw new Error(
      "Unsupported file type: executable binaries and scripts are not permitted in the media store."
    );
  }

  const ext = extractNormalizedExtension(originalFilename);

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

  // TIFF: II*\0 (little-endian) or MM\0* (big-endian)
  if (
    startsWithBytes(buffer, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWithBytes(buffer, [0x4d, 0x4d, 0x00, 0x2a])
  ) {
    return { mimeType: "image/tiff", extension: "tiff", isThumbnailable: true };
  }

  // BMP: BM
  if (startsWithBytes(buffer, [0x42, 0x4d])) {
    return { mimeType: "image/bmp", extension: "bmp", isThumbnailable: true };
  }

  // ICO: 00 00 01 00
  if (startsWithBytes(buffer, [0x00, 0x00, 0x01, 0x00])) {
    return { mimeType: "image/x-icon", extension: "ico", isThumbnailable: false };
  }

  // JPEG XL (naked codestream or ISOBMFF container)
  if (
    startsWithBytes(buffer, [0xff, 0x0a]) ||
    startsWithBytes(buffer, [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a])
  ) {
    return { mimeType: "image/jxl", extension: "jxl", isThumbnailable: true };
  }

  // Adobe Photoshop PSD: 8BPS
  if (startsWithBytes(buffer, [0x38, 0x42, 0x50, 0x53])) {
    return {
      mimeType: "image/vnd.adobe.photoshop",
      extension: "psd",
      isThumbnailable: true,
    };
  }

  // PDF: %PDF-
  if (startsWithBytes(buffer, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return {
      mimeType: "application/pdf",
      extension: "pdf",
      isThumbnailable: false,
    };
  }

  // PostScript / EPS: %!PS-Adobe
  if (startsWithBytes(buffer, [0x25, 0x21, 0x50, 0x53, 0x2d])) {
    return {
      mimeType: "application/postscript",
      extension: ext === "ps" ? "ps" : "eps",
      isThumbnailable: false,
    };
  }

  // ISO BMFF ("ftyp" at offset 4): AVIF, HEIC/HEIF, M4A, MOV, 3GP, or MP4
  const isoBmff = detectIsoBmffType(buffer);
  if (isoBmff) {
    return isoBmff;
  }

  // EBML: WebM or Matroska (.mkv)
  if (startsWithBytes(buffer, [0x1a, 0x45, 0xdf, 0xa3])) {
    const headerAscii = buffer
      .subarray(0, Math.min(buffer.length, 64))
      .toString("latin1")
      .toLowerCase();
    if (ext === "mkv" || headerAscii.includes("matroska")) {
      return {
        mimeType: "video/x-matroska",
        extension: "mkv",
        isThumbnailable: false,
      };
    }
    return { mimeType: "video/webm", extension: "webm", isThumbnailable: false };
  }

  // AVI: RIFF....AVI 
  if (
    startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46], 0) &&
    startsWithBytes(buffer, [0x41, 0x56, 0x49, 0x20], 8)
  ) {
    return { mimeType: "video/x-msvideo", extension: "avi", isThumbnailable: false };
  }

  // WAV: RIFF....WAVE
  if (
    startsWithBytes(buffer, [0x52, 0x49, 0x46, 0x46], 0) &&
    startsWithBytes(buffer, [0x57, 0x41, 0x56, 0x45], 8)
  ) {
    return { mimeType: "audio/wav", extension: "wav", isThumbnailable: false };
  }

  // AIFF: FORM....AIFF or FORM....AIFC
  if (
    startsWithBytes(buffer, [0x46, 0x4f, 0x52, 0x4d], 0) &&
    (startsWithBytes(buffer, [0x41, 0x49, 0x46, 0x46], 8) ||
      startsWithBytes(buffer, [0x41, 0x49, 0x46, 0x43], 8))
  ) {
    return { mimeType: "audio/aiff", extension: "aiff", isThumbnailable: false };
  }

  // OGG: OggS
  if (startsWithBytes(buffer, [0x4f, 0x67, 0x67, 0x53])) {
    if (ext === "ogv") {
      return { mimeType: "video/ogg", extension: "ogv", isThumbnailable: false };
    }
    return { mimeType: "audio/ogg", extension: "ogg", isThumbnailable: false };
  }

  // FLAC: fLaC
  if (startsWithBytes(buffer, [0x66, 0x4c, 0x61, 0x43])) {
    return { mimeType: "audio/flac", extension: "flac", isThumbnailable: false };
  }

  // MIDI: MThd
  if (startsWithBytes(buffer, [0x4d, 0x54, 0x68, 0x64])) {
    return { mimeType: "audio/midi", extension: "mid", isThumbnailable: false };
  }

  // MP3: ID3 tag or MPEG Layer III frame sync
  if (isLikelyMp3(buffer)) {
    return { mimeType: "audio/mpeg", extension: "mp3", isThumbnailable: false };
  }

  // ADTS AAC
  if (isLikelyAdtsAac(buffer)) {
    return { mimeType: "audio/aac", extension: "aac", isThumbnailable: false };
  }

  // Enforce blocked executable/active-script extensions for container archives
  // (e.g. .jar/.apk/.war), text files, and unknown binaries. Verified safe raster/media/PDF
  // magic headers above are stored under their canonical safe extension instead.
  if (ext && BLOCKED_EXECUTABLE_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported file type: executable or active script files (.${ext}) are not permitted in the media store.`
    );
  }

  // ZIP-based containers (EPUB, DOCX, XLSX, PPTX, Sketch, Figma, CBZ, USDZ, ZIP)
  if (
    startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(buffer, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWithBytes(buffer, [0x50, 0x4b, 0x07, 0x08])
  ) {
    if (ext && ZIP_DERIVED_EXTENSIONS[ext]) {
      return { ...ZIP_DERIVED_EXTENSIONS[ext], isThumbnailable: false };
    }
    return { mimeType: "application/zip", extension: "zip", isThumbnailable: false };
  }

  // GZIP: 1F 8B
  if (startsWithBytes(buffer, [0x1f, 0x8b])) {
    return { mimeType: "application/gzip", extension: "gz", isThumbnailable: false };
  }

  // 7-Zip: 37 7A BC AF 27 1C
  if (startsWithBytes(buffer, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) {
    return {
      mimeType: "application/x-7z-compressed",
      extension: "7z",
      isThumbnailable: false,
    };
  }

  // RAR: Rar!\x1A\x07
  if (startsWithBytes(buffer, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) {
    return {
      mimeType: "application/vnd.rar",
      extension: "rar",
      isThumbnailable: false,
    };
  }

  // Fonts: WOFF, WOFF2, OTF, TTF
  if (startsWithBytes(buffer, [0x77, 0x4f, 0x46, 0x46])) {
    return { mimeType: "font/woff", extension: "woff", isThumbnailable: false };
  }
  if (startsWithBytes(buffer, [0x77, 0x4f, 0x46, 0x32])) {
    return { mimeType: "font/woff2", extension: "woff2", isThumbnailable: false };
  }
  if (startsWithBytes(buffer, [0x4f, 0x54, 0x54, 0x4f])) {
    return { mimeType: "font/otf", extension: "otf", isThumbnailable: false };
  }
  if (startsWithBytes(buffer, [0x00, 0x01, 0x00, 0x00]) && ext === "ttf") {
    return { mimeType: "font/ttf", extension: "ttf", isThumbnailable: false };
  }

  // 3D Binary glTF (GLB): glTF
  if (startsWithBytes(buffer, [0x67, 0x6c, 0x54, 0x46])) {
    return {
      mimeType: "model/gltf-binary",
      extension: "glb",
      isThumbnailable: false,
    };
  }

  // Rich Text Format: {\rtf
  if (startsWithBytes(buffer, [0x7b, 0x5c, 0x72, 0x74, 0x66])) {
    return { mimeType: "application/rtf", extension: "rtf", isThumbnailable: false };
  }

  // Text-based formats: SVG, Markdown, structured creative/data formats, or plain text
  if (isValidUtf8Text(buffer)) {
    const headText = buffer.subarray(0, MAX_SVG_HEADER_SCAN_CHARS).toString("utf8");

    if (looksLikeSvg(headText)) {
      return {
        mimeType: "image/svg+xml",
        extension: "svg",
        isThumbnailable: false,
      };
    }

    if (looksLikeUnsafeHtml(headText)) {
      throw new Error(
        "Unsupported file type: HTML documents are not permitted in the media store."
      );
    }

    if (ext && SAFE_TEXT_EXTENSIONS[ext]) {
      return { ...SAFE_TEXT_EXTENSIONS[ext], isThumbnailable: false };
    }

    if (ext && !BLOCKED_EXECUTABLE_EXTENSIONS.has(ext)) {
      return { mimeType: "text/plain", extension: ext, isThumbnailable: false };
    }

    return { mimeType: "text/plain", extension: "txt", isThumbnailable: false };
  }

  // Universal non-executable fallback: preserve original bytes verbatim with safe extension
  const fallbackExt =
    ext && !BLOCKED_EXECUTABLE_EXTENSIONS.has(ext) ? ext : "bin";
  return {
    mimeType: "application/octet-stream",
    extension: fallbackExt,
    isThumbnailable: false,
  };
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
 * Generates a tiny 24px inline WebP LQIP (`data:image/webp;base64,...`) by cloning
 * an already-decoded Sharp pipeline (zero extra disk reads). Returns `null` on error.
 */
export async function generateBlurDataUrl(
  pipeline: Sharp
): Promise<string | null> {
  try {
    const buf = await pipeline
      .clone()
      .rotate()
      .resize({
        width: 24,
        height: 24,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 20, effort: 2, smartSubsample: true })
      .toBuffer();
    if (!buf || buf.byteLength === 0) return null;
    return `data:image/webp;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

const LQIP_RASTER_EXT_RE = /\.(?:webp|jpe?g|jfif|pjpeg|png|apng|gif|avif|tiff?|heic|heif)$/i;

/**
 * Generates a tiny 24px inline WebP LQIP directly from an existing relative path
 * inside MEDIA_ROOT (zero external network fetches). Returns `null` for non-raster
 * assets, remote URLs, missing files, or paths escaping MEDIA_ROOT.
 */
export async function generateBlurDataUrlFromMediaPath(
  relativePath: string | null | undefined
): Promise<string | null> {
  if (!relativePath || typeof relativePath !== "string") return null;
  const trimmed = relativePath.trim();
  if (!trimmed || /^https?:\/\//i.test(trimmed)) return null;
  if (!LQIP_RASTER_EXT_RE.test(trimmed)) return null;

  let absolutePath: string;
  try {
    absolutePath = resolveMediaPath(trimmed);
  } catch {
    return null;
  }

  try {
    const stat = await fs.stat(absolutePath);
    if (!stat.isFile() || stat.size <= 0) return null;
    const pipeline = sharp(absolutePath, {
      animated: false,
      failOn: "none",
      limitInputPixels: SHARP_MAX_INPUT_PIXELS,
    });
    return await generateBlurDataUrl(pipeline);
  } catch {
    return null;
  }
}

async function generatePreviewAndSpecs(params: {
  absoluteOriginalPath: string;
  inMemoryBuffer?: Buffer;
  headBuffer: Buffer;
  detected: DetectedFileType;
  sha256: string;
  prefix: string;
  fileSizeBytes: number;
}): Promise<{
  width: number | null;
  height: number | null;
  thumbFilePath: string | null;
  blurDataUrl: string | null;
  imageSpecs: ExtractedImageSpecs | null;
}> {
  const {
    absoluteOriginalPath,
    inMemoryBuffer,
    headBuffer,
    detected,
    sha256,
    prefix,
    fileSizeBytes,
  } = params;

  let width: number | null = null;
  let height: number | null = null;
  let thumbFilePath: string | null = null;
  let blurDataUrl: string | null = null;
  let imageSpecs: ExtractedImageSpecs | null = null;

  const isAnimatedAsset =
    detected.mimeType === "image/gif" ||
    (detected.mimeType === "image/webp" && isAnimatedWebpBuffer(headBuffer));

  // Never rasterize SVGs through Sharp / librsvg — complex vector filters, large viewBoxes,
  // or deep <use> graphs can hang libvips or OOM the container, and browsers render SVGs natively.
  const shouldSkipRasterThumb =
    isAnimatedAsset || detected.mimeType === "image/svg+xml";

  const candidateThumbRelative = path.posix.join(
    "thumbs",
    prefix,
    `${sha256}.webp`
  );
  const absoluteThumbPath = resolveMediaPath(candidateThumbRelative);

  if (
    (detected.mimeType === "image/bmp" ||
      detected.mimeType === "image/vnd.adobe.photoshop") &&
    fileSizeBytes <= MAX_JS_DECODE_FILE_BYTES
  ) {
    try {
      const fullBuf = inMemoryBuffer ?? (await fs.readFile(absoluteOriginalPath));
      const decoded =
        detected.mimeType === "image/bmp"
          ? decodeBmpToRgba(fullBuf)
          : decodePsdCompositeToRgba(fullBuf);
      if (decoded) {
        width = decoded.width;
        height = decoded.height;
        imageSpecs = {
          width: decoded.width,
          height: decoded.height,
          megapixels: Number(((decoded.width * decoded.height) / 1_000_000).toFixed(2)),
          format: detected.mimeType === "image/bmp" ? "BMP" : "PSD",
          colorSpace: decoded.colorSpace ?? "srgb",
          iccProfile: null,
          bitDepth: decoded.bitDepth ?? 8,
          channels: 4,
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

        const rawImage = sharp(decoded.data, {
          raw: {
            width: decoded.width,
            height: decoded.height,
            channels: 4,
          },
          limitInputPixels: SHARP_MAX_INPUT_PIXELS,
        });

        const thumbExists = await fileExists(absoluteThumbPath);
        const [, lqip] = await Promise.all([
          thumbExists
            ? Promise.resolve()
            : rawImage
                .clone()
                .resize({
                  width: THUMB_MAX_EDGE_PX,
                  height: THUMB_MAX_EDGE_PX,
                  fit: "inside",
                  withoutEnlargement: true,
                })
                .webp({ quality: 84, effort: 3 })
                .toBuffer()
                .then((thumbBuffer) =>
                  writeFileAtomically(absoluteThumbPath, thumbBuffer)
                ),
          generateBlurDataUrl(rawImage),
        ]);

        blurDataUrl = lqip;
        thumbFilePath = candidateThumbRelative;
      }
    } catch {
      thumbFilePath = null;
    }
    return { width, height, thumbFilePath, blurDataUrl, imageSpecs };
  }

  if (detected.isThumbnailable && !shouldSkipRasterThumb) {
    try {
      const sharpInput = inMemoryBuffer ?? absoluteOriginalPath;
      const image = sharp(sharpInput, {
        animated: false,
        failOn: "none",
        limitInputPixels: SHARP_MAX_INPUT_PIXELS,
      });
      const metadata = await image.metadata();
      imageSpecs = extractImageSpecsFromSharpMetadata(metadata);
      width = imageSpecs.width;
      height = imageSpecs.height;

      const thumbExists = await fileExists(absoluteThumbPath);
      const [, lqip] = await Promise.all([
        thumbExists
          ? Promise.resolve()
          : image
              .clone()
              .rotate()
              .resize({
                width: THUMB_MAX_EDGE_PX,
                height: THUMB_MAX_EDGE_PX,
                fit: "inside",
                withoutEnlargement: true,
              })
              .webp({ quality: 84, effort: 3 })
              .toBuffer()
              .then((thumbBuffer) =>
                writeFileAtomically(absoluteThumbPath, thumbBuffer)
              ),
        generateBlurDataUrl(image),
      ]);

      blurDataUrl = lqip;
      thumbFilePath = candidateThumbRelative;
    } catch {
      // If sharp cannot rasterize an edge-case image/HEIC/TIFF/JXL/SVG, preserve the original safely.
      thumbFilePath = null;
      blurDataUrl = null;
      if (detected.mimeType === "image/jxl") {
        const jxlSpecs = parseJxlHeaderSpecs(headBuffer);
        if (jxlSpecs) {
          imageSpecs = jxlSpecs;
          width = jxlSpecs.width;
          height = jxlSpecs.height;
        }
      }
    }
  } else if (isAnimatedAsset) {
    // Extract dimensions, specs, and a frame-0 static blurDataUrl for animated GIF/WebP
    // while keeping thumbFilePath = null so grids and lightbox animate the original directly.
    try {
      const sharpInput = inMemoryBuffer ?? absoluteOriginalPath;
      const image = sharp(sharpInput, {
        animated: false,
        failOn: "none",
        limitInputPixels: SHARP_MAX_INPUT_PIXELS,
      });
      const [metadata, lqip] = await Promise.all([
        image.metadata(),
        generateBlurDataUrl(image),
      ]);
      imageSpecs = extractImageSpecsFromSharpMetadata(metadata);
      width = imageSpecs.width;
      height = imageSpecs.height;
      blurDataUrl = lqip;
    } catch {
      width = null;
      height = null;
      blurDataUrl = null;
    }
    thumbFilePath = null;
  } else if (detected.mimeType === "image/svg+xml") {
    const parsedSvg = parseSvgDimensions(
      (inMemoryBuffer ?? headBuffer).subarray(0, 8192).toString("utf8")
    );
    width = parsedSvg?.width ?? 800;
    height = parsedSvg?.height ?? 800;
    imageSpecs = {
      width,
      height,
      megapixels: Number(((width * height) / 1_000_000).toFixed(2)),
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

  return { width, height, thumbFilePath, blurDataUrl, imageSpecs };
}

/**
 * Stores a file buffer into the SHA-256 content-addressed media store:
 * - Blocks executable binaries & active web scripts (and sanitizes SVG payloads)
 * - Preserves original bytes verbatim for all non-executable formats
 * - Writes original to `<MEDIA_ROOT>/sha256/<2-char>/<sha256>.<ext>` (deduplicated)
 * - Generates high-DPI WebP preview (max 1200px longest edge) for static raster images,
 *   TIFF, HEIC, BMP, and flattened PSD composites, while leaving animated GIFs & animated
 *   WebPs un-frozen so grids animate directly.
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

  const { width, height, thumbFilePath, blurDataUrl, imageSpecs } =
    await generatePreviewAndSpecs({
      absoluteOriginalPath,
      inMemoryBuffer: finalBuffer,
      headBuffer: finalBuffer.subarray(0, STREAM_SNIFF_BYTES),
      detected,
      sha256,
      prefix,
      fileSizeBytes: finalBuffer.byteLength,
    });

  return {
    sha256,
    localFilePath,
    thumbFilePath,
    blurDataUrl,
    mimeType: detected.mimeType,
    extension: detected.extension,
    fileSizeBytes: finalBuffer.byteLength,
    width,
    height,
    deduplicated: alreadyExists,
    imageSpecs,
  };
}

/**
 * Constant-memory streaming ingestion for large local uploads (up to 500 MB by default).
 * Pipes Web `ReadableStream` chunks directly to disk while computing SHA-256 incrementally,
 * validating the initial header chunk against executable/HTML bans, and atomically committing
 * to the content-addressed store.
 */
export async function storeMediaStream(
  readable: ReadableStream<Uint8Array>,
  options?: { originalFilename?: string; maxBytes?: number }
): Promise<StoredMediaResult> {
  const maxBytes = options?.maxBytes ?? MAX_UPLOAD_BYTES;
  const tmpDir = resolveMediaPath(".tmp");
  await fs.mkdir(tmpDir, { recursive: true });
  const tempPath = path.join(
    tmpDir,
    `stream-${process.pid}-${randomBytes(8).toString("hex")}.part`
  );

  const hash = createHash("sha256");
  const headChunks: Buffer[] = [];
  let headBytes = 0;
  let totalBytes = 0;

  const writeStream = createWriteStream(tempPath, { flags: "wx" });
  const writeStreamDone = new Promise<void>((resolve, reject) => {
    writeStream.once("finish", resolve);
    writeStream.once("error", reject);
  });

  const reader = readable.getReader();
  let detected: DetectedFileType | null = null;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        throw new UploadTooLargeError(maxBytes);
      }

      const chunkBuf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);

      if (headBytes < STREAM_SNIFF_BYTES) {
        const remaining = STREAM_SNIFF_BYTES - headBytes;
        const slice =
          chunkBuf.byteLength > remaining
            ? chunkBuf.subarray(0, remaining)
            : chunkBuf;
        headChunks.push(Buffer.from(slice));
        headBytes += slice.byteLength;

        if (!detected && headBytes >= 512) {
          // Early executable / HTML rejection before streaming hundreds of MB to disk
          detectAllowedFileType(
            Buffer.concat(headChunks, headBytes),
            options?.originalFilename
          );
        }
      }

      hash.update(chunkBuf);
      if (!writeStream.write(chunkBuf)) {
        await new Promise<void>((resolve, reject) => {
          writeStream.once("drain", resolve);
          writeStream.once("error", reject);
        });
      }
    }

    writeStream.end();
    await writeStreamDone;

    if (totalBytes === 0) {
      throw new Error("Cannot store an empty file.");
    }

    const headBuffer = Buffer.concat(headChunks, headBytes);
    detected = detectAllowedFileType(headBuffer, options?.originalFilename);

    // SVG files are sanitized before final SHA-256 hashing
    if (detected.mimeType === "image/svg+xml") {
      const rawSvgBuf = await fs.readFile(tempPath);
      await fs.unlink(tempPath).catch(() => undefined);
      return storeMediaBuffer(rawSvgBuf, {
        originalFilename: options?.originalFilename,
      });
    }

    const sha256 = hash.digest("hex");
    const prefix = sha256.slice(0, 2);
    const localFilePath = path.posix.join(
      "sha256",
      prefix,
      `${sha256}.${detected.extension}`
    );
    const absoluteOriginalPath = resolveMediaPath(localFilePath);

    const alreadyExists = await fileExists(absoluteOriginalPath);
    if (alreadyExists) {
      await fs.unlink(tempPath).catch(() => undefined);
    } else {
      await fs.mkdir(path.dirname(absoluteOriginalPath), { recursive: true });
      await fs.rename(tempPath, absoluteOriginalPath);
    }

    const { width, height, thumbFilePath, blurDataUrl, imageSpecs } =
      await generatePreviewAndSpecs({
        absoluteOriginalPath,
        headBuffer,
        detected,
        sha256,
        prefix,
        fileSizeBytes: totalBytes,
      });

    return {
      sha256,
      localFilePath,
      thumbFilePath,
      blurDataUrl,
      mimeType: detected.mimeType,
      extension: detected.extension,
      fileSizeBytes: totalBytes,
      width,
      height,
      deduplicated: alreadyExists,
      imageSpecs,
    };
  } catch (err) {
    try {
      await reader.cancel();
    } catch {
      // ignore reader cancel error
    }
    writeStream.destroy();
    await fs.unlink(tempPath).catch(() => undefined);
    throw err;
  }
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
