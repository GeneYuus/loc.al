import { promises as fs } from "node:fs";
import zlib from "node:zlib";

/**
 * Pure Node/TypeScript zero-dependency decoders & inspectors for high-resolution
 * local media beyond Are.na limits:
 * - BMP & PSD (8BPS flattened composite) raster decoders for server WebP previews
 * - EXIF IFD & ICC color profile parser for archival camera/color/megapixel specs
 * - Zero-decompression ZIP / EPUB central-directory reader (zip-bomb safe)
 * - Bounded CSV / TSV / JSON / structured text parser for Lightbox viewers
 */

export interface DecodedRgbaImage {
  width: number;
  height: number;
  channels: 4;
  data: Buffer;
  bitDepth?: number;
  colorSpace?: string;
}

export interface ExtractedImageSpecs {
  width: number | null;
  height: number | null;
  megapixels: number | null;
  format: string | null;
  colorSpace: string | null;
  iccProfile: string | null;
  bitDepth: number | null;
  channels: number | null;
  hasAlpha: boolean | null;
  densityDpi: number | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lensModel: string | null;
  exposureTime: string | null;
  aperture: string | null;
  iso: number | null;
  focalLength: string | null;
  capturedAt: string | null;
  software: string | null;
}

export interface ArchiveEntrySummary {
  path: string;
  isDirectory: boolean;
  compressedSize: number;
  uncompressedSize: number;
  compressionMethod: string;
  modifiedAt: string | null;
}

export interface ArchiveInspectionResult {
  format: string;
  totalEntries: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  truncated: boolean;
  entries: ArchiveEntrySummary[];
  epub?: {
    title: string | null;
    author: string | null;
    language: string | null;
    chapterCount: number;
  } | null;
}

export interface StructuredDataPreviewResult {
  kind: "csv" | "tsv" | "json" | "markdown" | "code" | "text";
  language: string;
  truncated: boolean;
  byteLength: number;
  previewText: string;
  table?: {
    headers: string[];
    rows: string[][];
    totalRows: number;
    truncatedRows: boolean;
  };
  jsonFormatted?: string;
  jsonValid?: boolean;
}

const MAX_DECODE_PIXELS = 80_000_000; // 80 MP cap for pure-JS PSD/BMP decode (320 MB RGBA max)
const MAX_DECODE_EDGE = 24_000;

/**
 * Decodes uncompressed Windows BMP (24-bit, 32-bit, or 8-bit paletted) into packed RGBA.
 */
export function decodeBmpToRgba(buffer: Buffer): DecodedRgbaImage | null {
  if (buffer.length < 54) return null;
  if (buffer[0] !== 0x42 || buffer[1] !== 0x4d) return null; // "BM"

  const pixelOffset = buffer.readUInt32LE(10);
  const dibHeaderSize = buffer.readUInt32LE(14);
  if (dibHeaderSize < 40 || pixelOffset >= buffer.length) return null;

  const width = buffer.readInt32LE(18);
  const rawHeight = buffer.readInt32LE(22);
  const planes = buffer.readUInt16LE(26);
  const bpp = buffer.readUInt16LE(28);
  const compression = buffer.readUInt32LE(30);

  if (planes !== 1) return null;
  // Support BI_RGB (0) and BI_BITFIELDS (3) for 32-bit
  if (compression !== 0 && !(compression === 3 && bpp === 32)) return null;

  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  if (
    width <= 0 ||
    height <= 0 ||
    width > MAX_DECODE_EDGE ||
    height > MAX_DECODE_EDGE ||
    width * height > MAX_DECODE_PIXELS
  ) {
    return null;
  }

  if (bpp !== 24 && bpp !== 32 && bpp !== 8) return null;

  const paletteOffset = 14 + dibHeaderSize;
  let palette: Buffer | null = null;
  if (bpp === 8) {
    const colorsUsed = buffer.readUInt32LE(46) || 256;
    if (paletteOffset + colorsUsed * 4 > buffer.length) return null;
    palette = buffer.subarray(paletteOffset, paletteOffset + colorsUsed * 4);
  }

  const rowStride = Math.floor((bpp * width + 31) / 32) * 4;
  if (pixelOffset + rowStride * height > buffer.length) return null;

  const out = Buffer.allocUnsafe(width * height * 4);

  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y;
    const srcBase = pixelOffset + srcRow * rowStride;
    const dstBase = y * width * 4;

    if (bpp === 24) {
      for (let x = 0; x < width; x++) {
        const s = srcBase + x * 3;
        const d = dstBase + x * 4;
        out[d] = buffer[s + 2];
        out[d + 1] = buffer[s + 1];
        out[d + 2] = buffer[s];
        out[d + 3] = 255;
      }
    } else if (bpp === 32) {
      let hasNonZeroAlpha = false;
      for (let x = 0; x < width; x++) {
        const s = srcBase + x * 4;
        const d = dstBase + x * 4;
        out[d] = buffer[s + 2];
        out[d + 1] = buffer[s + 1];
        out[d + 2] = buffer[s];
        const a = buffer[s + 3];
        if (a !== 0) hasNonZeroAlpha = true;
        out[d + 3] = a;
      }
      if (!hasNonZeroAlpha) {
        for (let x = 0; x < width; x++) {
          out[dstBase + x * 4 + 3] = 255;
        }
      }
    } else if (bpp === 8 && palette) {
      for (let x = 0; x < width; x++) {
        const idx = buffer[srcBase + x] * 4;
        const d = dstBase + x * 4;
        if (idx + 2 < palette.length) {
          out[d] = palette[idx + 2];
          out[d + 1] = palette[idx + 1];
          out[d + 2] = palette[idx];
        } else {
          out[d] = 0;
          out[d + 1] = 0;
          out[d + 2] = 0;
        }
        out[d + 3] = 255;
      }
    }
  }

  return {
    width,
    height,
    channels: 4,
    data: out,
    bitDepth: 8,
    colorSpace: "srgb",
  };
}

function decodePackBitsRow(
  src: Buffer,
  startOffset: number,
  byteCount: number,
  dest: Uint8Array,
  destOffset: number,
  expectedBytes: number
): boolean {
  let s = startOffset;
  const sEnd = Math.min(src.length, startOffset + byteCount);
  let d = destOffset;
  const dEnd = destOffset + expectedBytes;

  while (s < sEnd && d < dEnd) {
    const header = src.readInt8(s++);
    if (header >= 0) {
      const count = header + 1;
      if (s + count > src.length || d + count > dEnd) {
        const safeCount = Math.min(count, src.length - s, dEnd - d);
        if (safeCount > 0) {
          src.copy(dest, d, s, s + safeCount);
          d += safeCount;
        }
        s += count;
      } else {
        src.copy(dest, d, s, s + count);
        s += count;
        d += count;
      }
    } else if (header !== -128) {
      const count = 1 - header;
      if (s >= src.length) break;
      const value = src[s++];
      const safeCount = Math.min(count, dEnd - d);
      dest.fill(value, d, d + safeCount);
      d += safeCount;
    }
  }
  return d === dEnd;
}

/**
 * Decodes Adobe Photoshop PSD (8BPS v1) Section 5 flattened composite image
 * (RGB, Grayscale, or CMYK; 8-bit or 16-bit; Raw or PackBits RLE) into RGBA.
 */
export function decodePsdCompositeToRgba(
  buffer: Buffer
): DecodedRgbaImage | null {
  if (buffer.length < 34) return null;
  if (buffer.toString("ascii", 0, 4) !== "8BPS") return null;

  const version = buffer.readUInt16BE(4);
  if (version !== 1) return null; // Standard PSD (v2 PSB uses 64-bit lengths)

  const numChannels = buffer.readUInt16BE(12);
  const height = buffer.readUInt32BE(14);
  const width = buffer.readUInt32BE(18);
  const depth = buffer.readUInt16BE(22);
  const colorMode = buffer.readUInt16BE(24);
  // Color modes: 1 = Grayscale, 3 = RGB, 4 = CMYK
  if (colorMode !== 1 && colorMode !== 3 && colorMode !== 4) return null;
  if (depth !== 8 && depth !== 16) return null;
  if (
    width <= 0 ||
    height <= 0 ||
    width > MAX_DECODE_EDGE ||
    height > MAX_DECODE_EDGE ||
    width * height > MAX_DECODE_PIXELS
  ) {
    return null;
  }

  let offset = 26;
  // Section 2: Color Mode Data
  if (offset + 4 > buffer.length) return null;
  const colorDataLen = buffer.readUInt32BE(offset);
  offset += 4 + colorDataLen;

  // Section 3: Image Resources
  if (offset + 4 > buffer.length) return null;
  const resourcesLen = buffer.readUInt32BE(offset);
  offset += 4 + resourcesLen;

  // Section 4: Layer and Mask Information
  if (offset + 4 > buffer.length) return null;
  const layerInfoLen = buffer.readUInt32BE(offset);
  offset += 4 + layerInfoLen;

  // Section 5: Merged Image Data
  if (offset + 2 > buffer.length) return null;
  const compression = buffer.readUInt16BE(offset);
  offset += 2;
  if (compression !== 0 && compression !== 1) return null;

  const bytesPerSample = depth === 16 ? 2 : 1;
  const rowBytes = width * bytesPerSample;
  const neededChannels =
    colorMode === 1
      ? Math.min(numChannels, 2)
      : colorMode === 3
        ? Math.min(numChannels, 4)
        : Math.min(numChannels, 5);
  const pixelCount = width * height;

  const channelPlanes: Uint8Array[] = [];

  if (compression === 0) {
    const planeBytes = pixelCount * bytesPerSample;
    for (let ch = 0; ch < neededChannels; ch++) {
      if (offset + planeBytes > buffer.length) return null;
      const plane = new Uint8Array(pixelCount);
      if (bytesPerSample === 1) {
        plane.set(buffer.subarray(offset, offset + planeBytes));
      } else {
        for (let i = 0; i < pixelCount; i++) {
          plane[i] = buffer[offset + i * 2]; // High byte of 16-bit big-endian sample
        }
      }
      channelPlanes.push(plane);
      offset += planeBytes;
    }
  } else {
    // PackBits RLE: row byte-count table for ALL channels × height
    const tableEntries = numChannels * height;
    const tableBytes = tableEntries * 2;
    if (offset + tableBytes > buffer.length) return null;
    const rowLengths = new Uint16Array(tableEntries);
    for (let i = 0; i < tableEntries; i++) {
      rowLengths[i] = buffer.readUInt16BE(offset + i * 2);
    }
    offset += tableBytes;

    const rawRow = new Uint8Array(rowBytes);
    for (let ch = 0; ch < numChannels; ch++) {
      const storePlane = ch < neededChannels ? new Uint8Array(pixelCount) : null;
      for (let y = 0; y < height; y++) {
        const rLen = rowLengths[ch * height + y];
        if (offset + rLen > buffer.length) return null;
        if (storePlane) {
          decodePackBitsRow(buffer, offset, rLen, rawRow, 0, rowBytes);
          const rowOut = y * width;
          if (bytesPerSample === 1) {
            storePlane.set(rawRow, rowOut);
          } else {
            for (let x = 0; x < width; x++) {
              storePlane[rowOut + x] = rawRow[x * 2];
            }
          }
        }
        offset += rLen;
      }
      if (storePlane) {
        channelPlanes.push(storePlane);
      }
    }
  }

  const out = Buffer.allocUnsafe(pixelCount * 4);
  if (colorMode === 3 && channelPlanes.length >= 3) {
    const r = channelPlanes[0];
    const g = channelPlanes[1];
    const b = channelPlanes[2];
    const a = channelPlanes[3];
    for (let i = 0; i < pixelCount; i++) {
      const d = i * 4;
      out[d] = r[i];
      out[d + 1] = g[i];
      out[d + 2] = b[i];
      out[d + 3] = a ? a[i] : 255;
    }
  } else if (colorMode === 1 && channelPlanes.length >= 1) {
    const gray = channelPlanes[0];
    const a = channelPlanes[1];
    for (let i = 0; i < pixelCount; i++) {
      const d = i * 4;
      const v = gray[i];
      out[d] = v;
      out[d + 1] = v;
      out[d + 2] = v;
      out[d + 3] = a ? a[i] : 255;
    }
  } else if (colorMode === 4 && channelPlanes.length >= 4) {
    // PSD CMYK planes are stored inverted (255 = 0% ink, 0 = 100% ink)
    const cP = channelPlanes[0];
    const mP = channelPlanes[1];
    const yP = channelPlanes[2];
    const kP = channelPlanes[3];
    const aP = channelPlanes[4];
    for (let i = 0; i < pixelCount; i++) {
      const d = i * 4;
      const c = cP[i] / 255;
      const m = mP[i] / 255;
      const y = yP[i] / 255;
      const k = kP[i] / 255;
      out[d] = Math.round(255 * c * k);
      out[d + 1] = Math.round(255 * m * k);
      out[d + 2] = Math.round(255 * y * k);
      out[d + 3] = aP ? aP[i] : 255;
    }
  } else {
    return null;
  }

  return {
    width,
    height,
    channels: 4,
    data: out,
    bitDepth: depth,
    colorSpace: colorMode === 4 ? "cmyk" : colorMode === 1 ? "b-w" : "srgb",
  };
}

/**
 * Parses JPEG XL (`.jxl`) dimensions & container metadata directly from either
 * a naked codestream (`FF 0A`) or an ISOBMFF container (`00 00 00 0C 'JXL ' 0D 0A 87 0A`).
 * Extracts exact pixel width, height, and megapixels per ISO/IEC 18181-1 SizeHeader.
 */
export function parseJxlHeaderSpecs(buffer: Buffer): ExtractedImageSpecs | null {
  if (buffer.length < 4) return null;

  let codestream: Buffer | null = null;
  let iccProfile: string | null = null;

  // Naked codestream: FF 0A
  if (buffer[0] === 0xff && buffer[1] === 0x0a) {
    codestream = buffer;
  } else if (
    buffer.length >= 12 &&
    buffer[0] === 0x00 &&
    buffer[1] === 0x00 &&
    buffer[2] === 0x00 &&
    buffer[3] === 0x0c &&
    buffer.toString("ascii", 4, 8) === "JXL " &&
    buffer[8] === 0x0d &&
    buffer[9] === 0x0a &&
    buffer[10] === 0x87 &&
    buffer[11] === 0x0a
  ) {
    // Scan ISO BMFF top-level boxes for `jxlc` (full codestream), `jxlp` (partial codestream), or `colr`
    let offset = 12;
    const partialChunks: Buffer[] = [];
    while (offset + 8 <= buffer.length) {
      let boxSize = buffer.readUInt32BE(offset);
      const boxType = buffer.toString("ascii", offset + 4, offset + 8);
      let headerLen = 8;
      if (boxSize === 1 && offset + 16 <= buffer.length) {
        const hi = buffer.readUInt32BE(offset + 8);
        const lo = buffer.readUInt32BE(offset + 12);
        boxSize = hi * 0x100000000 + lo;
        headerLen = 16;
      } else if (boxSize === 0) {
        boxSize = buffer.length - offset;
      }
      if (boxSize < headerLen || offset + boxSize > buffer.length) break;

      const payloadStart = offset + headerLen;
      const payloadEnd = offset + boxSize;

      if (boxType === "jxlc" && !codestream) {
        codestream = buffer.subarray(payloadStart, Math.min(payloadEnd, payloadStart + 64));
      } else if (boxType === "jxlp" && payloadEnd - payloadStart > 4) {
        // First 4 bytes of jxlp are index (MSB set on final chunk)
        partialChunks.push(
          buffer.subarray(payloadStart + 4, Math.min(payloadEnd, payloadStart + 68))
        );
      } else if (boxType === "colr" && payloadEnd - payloadStart > 4 && !iccProfile) {
        const colrType = buffer.toString("ascii", payloadStart, payloadStart + 4);
        if (colrType === "rICC" || colrType === "prof") {
          iccProfile = parseIccProfileName(buffer.subarray(payloadStart + 4, payloadEnd));
        }
      }

      offset += boxSize;
    }

    if (!codestream && partialChunks.length > 0) {
      codestream = Buffer.concat(partialChunks);
    }
  }

  if (!codestream || codestream.length < 4 || codestream[0] !== 0xff || codestream[1] !== 0x0a) {
    return null;
  }

  // LSB-first bit reader starting after `FF 0A` signature (byte 2)
  let bitPos = 16;
  const readBits = (n: number): number => {
    let val = 0;
    for (let i = 0; i < n; i++) {
      const byteIdx = bitPos >> 3;
      const bitIdx = bitPos & 7;
      if (byteIdx >= codestream!.length) return 0;
      const bit = (codestream![byteIdx] >> bitIdx) & 1;
      val |= bit << i;
      bitPos += 1;
    }
    return val;
  };

  const readU32Var = (
    bits0: number,
    bits1: number,
    bits2: number,
    bits3: number
  ): number => {
    const sel = readBits(2);
    const bitLens = [bits0, bits1, bits2, bits3];
    const len = bitLens[sel] ?? 0;
    return len > 0 ? readBits(len) + 1 : 1;
  };

  const div8 = readBits(1);
  let height: number;
  if (div8 === 1) {
    height = (readBits(5) + 1) * 8;
  } else {
    height = readU32Var(9, 13, 18, 30);
  }

  const ratio = readBits(3);
  let width: number;
  if (ratio === 0) {
    if (div8 === 1) {
      width = (readBits(5) + 1) * 8;
    } else {
      width = readU32Var(9, 13, 18, 30);
    }
  } else {
    const ratios: Record<number, [number, number]> = {
      1: [1, 1],
      2: [12, 10],
      3: [4, 3],
      4: [3, 2],
      5: [16, 9],
      6: [5, 4],
      7: [2, 1],
    };
    const [num, den] = ratios[ratio] ?? [1, 1];
    width = Math.floor((height * num) / den);
  }

  if (width <= 0 || height <= 0 || width > 200_000 || height > 200_000) {
    return null;
  }

  return {
    width,
    height,
    megapixels: Number(((width * height) / 1_000_000).toFixed(2)),
    format: "JXL",
    colorSpace: "srgb",
    iccProfile,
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

/**
 * Extracts ICC color profile description (e.g. "Display P3", "sRGB IEC61966-2.1").
 */
export function parseIccProfileName(iccBuffer?: Buffer | null): string | null {
  if (!iccBuffer || iccBuffer.length < 132) return null;
  try {
    const tagCount = iccBuffer.readUInt32BE(128);
    const maxTags = Math.min(tagCount, 128);
    for (let i = 0; i < maxTags; i++) {
      const base = 132 + i * 12;
      if (base + 12 > iccBuffer.length) break;
      const sig = iccBuffer.toString("ascii", base, base + 4);
      if (sig !== "desc") continue;
      const tagOffset = iccBuffer.readUInt32BE(base + 4);
      const tagSize = iccBuffer.readUInt32BE(base + 8);
      if (tagOffset + 12 > iccBuffer.length || tagSize < 12) return null;
      const typeSig = iccBuffer.toString("ascii", tagOffset, tagOffset + 4);
      if (typeSig === "desc") {
        const asciiLen = iccBuffer.readUInt32BE(tagOffset + 8);
        const start = tagOffset + 12;
        const end = Math.min(iccBuffer.length, start + Math.min(asciiLen, 128));
        const raw = iccBuffer
          .toString("ascii", start, end)
          .replace(/\0+$/g, "")
          .trim();
        return raw || null;
      }
      if (typeSig === "mluc" && tagOffset + 28 <= iccBuffer.length) {
        const recLen = iccBuffer.readUInt32BE(tagOffset + 20);
        const recOff = iccBuffer.readUInt32BE(tagOffset + 24);
        const start = tagOffset + recOff;
        const end = Math.min(iccBuffer.length, start + Math.min(recLen, 256));
        if (end > start + 1) {
          // UTF-16BE string
          const chars: string[] = [];
          for (let p = start; p + 1 < end; p += 2) {
            const code = iccBuffer.readUInt16BE(p);
            if (code === 0) break;
            chars.push(String.fromCharCode(code));
          }
          const text = chars.join("").trim();
          return text || null;
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

interface ParsedExifFields {
  cameraMake: string | null;
  cameraModel: string | null;
  lensModel: string | null;
  exposureTime: string | null;
  aperture: string | null;
  iso: number | null;
  focalLength: string | null;
  capturedAt: string | null;
  software: string | null;
}

/**
 * Lightweight TIFF-header EXIF IFD0 + ExifIFD parser (zero external dependencies).
 */
export function parseExifBuffer(exifBuffer?: Buffer | null): ParsedExifFields {
  const empty: ParsedExifFields = {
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
  if (!exifBuffer || exifBuffer.length < 14) return empty;

  // Sharp may include a 6-byte "Exif\0\0" prefix before the TIFF header
  let tiffStart = 0;
  if (exifBuffer.toString("ascii", 0, 4) === "Exif") {
    tiffStart = 6;
  }
  if (tiffStart + 8 > exifBuffer.length) return empty;

  const endian = exifBuffer.toString("ascii", tiffStart, tiffStart + 2);
  const le = endian === "II";
  if (!le && endian !== "MM") return empty;

  const readU16 = (pos: number) =>
    le ? exifBuffer.readUInt16LE(pos) : exifBuffer.readUInt16BE(pos);
  const readU32 = (pos: number) =>
    le ? exifBuffer.readUInt32LE(pos) : exifBuffer.readUInt32BE(pos);

  if (readU16(tiffStart + 2) !== 42) return empty;

  const readAsciiTag = (
    count: number,
    valueFieldOffset: number
  ): string | null => {
    if (count <= 0 || count > 256) return null;
    const dataPos =
      count <= 4 ? valueFieldOffset : tiffStart + readU32(valueFieldOffset);
    if (dataPos < 0 || dataPos + count > exifBuffer.length) return null;
    const str = exifBuffer
      .toString("utf8", dataPos, dataPos + count)
      .replace(/\0+$/g, "")
      .trim();
    return str || null;
  };

  const readRational = (valueFieldOffset: number): [number, number] | null => {
    const dataPos = tiffStart + readU32(valueFieldOffset);
    if (dataPos < 0 || dataPos + 8 > exifBuffer.length) return null;
    const num = readU32(dataPos);
    const den = readU32(dataPos + 4);
    if (den === 0) return null;
    return [num, den];
  };

  const result = { ...empty };
  let exifIfdOffset: number | null = null;

  const parseIfd = (ifdPos: number, isSubIfd: boolean) => {
    if (ifdPos < tiffStart || ifdPos + 2 > exifBuffer.length) return;
    const entryCount = Math.min(readU16(ifdPos), 128);
    for (let i = 0; i < entryCount; i++) {
      const entryPos = ifdPos + 2 + i * 12;
      if (entryPos + 12 > exifBuffer.length) break;
      const tag = readU16(entryPos);
      const type = readU16(entryPos + 2);
      const count = readU32(entryPos + 4);
      const valueOffsetPos = entryPos + 8;

      if (!isSubIfd) {
        if (tag === 0x010f && type === 2) {
          result.cameraMake = readAsciiTag(count, valueOffsetPos);
        } else if (tag === 0x0110 && type === 2) {
          result.cameraModel = readAsciiTag(count, valueOffsetPos);
        } else if (tag === 0x0131 && type === 2) {
          result.software = readAsciiTag(count, valueOffsetPos);
        } else if (tag === 0x0132 && type === 2 && !result.capturedAt) {
          result.capturedAt = readAsciiTag(count, valueOffsetPos);
        } else if (tag === 0x8769 && type === 4) {
          exifIfdOffset = tiffStart + readU32(valueOffsetPos);
        }
      } else {
        if (tag === 0x9003 && type === 2) {
          result.capturedAt = readAsciiTag(count, valueOffsetPos);
        } else if (tag === 0xa434 && type === 2) {
          result.lensModel = readAsciiTag(count, valueOffsetPos);
        } else if (tag === 0x829a && type === 5) {
          const rat = readRational(valueOffsetPos);
          if (rat) {
            const [num, den] = rat;
            if (num > 0 && num < den) {
              const denom = Math.round(den / num);
              result.exposureTime = `1/${denom} s`;
            } else {
              const sec = num / den;
              result.exposureTime = `${sec >= 10 ? Math.round(sec) : Number(sec.toFixed(2))} s`;
            }
          }
        } else if (tag === 0x829d && type === 5) {
          const rat = readRational(valueOffsetPos);
          if (rat) {
            const fVal = rat[0] / rat[1];
            if (Number.isFinite(fVal) && fVal > 0 && fVal < 256) {
              result.aperture = `f/${Number(fVal.toFixed(1))}`;
            }
          }
        } else if (tag === 0x8827 && (type === 3 || type === 4)) {
          const iso =
            type === 3 ? readU16(valueOffsetPos) : readU32(valueOffsetPos);
          if (iso > 0 && iso < 10_000_000) {
            result.iso = iso;
          }
        } else if (tag === 0x920a && type === 5) {
          const rat = readRational(valueOffsetPos);
          if (rat) {
            const mm = rat[0] / rat[1];
            if (Number.isFinite(mm) && mm > 0 && mm < 10_000) {
              result.focalLength = `${Number(mm.toFixed(1))} mm`;
            }
          }
        }
      }
    }
  };

  const ifd0Offset = tiffStart + readU32(tiffStart + 4);
  parseIfd(ifd0Offset, false);
  if (exifIfdOffset !== null) {
    parseIfd(exifIfdOffset, true);
  }

  return result;
}

export interface SharpMetadataInput {
  width?: number;
  height?: number;
  orientation?: number;
  format?: string;
  space?: string;
  channels?: number;
  depth?: string;
  density?: number;
  hasAlpha?: boolean;
  exif?: Buffer;
  icc?: Buffer;
}

export function extractImageSpecsFromSharpMetadata(
  meta: SharpMetadataInput
): ExtractedImageSpecs {
  const isQuarterTurn =
    meta.orientation === 5 ||
    meta.orientation === 6 ||
    meta.orientation === 7 ||
    meta.orientation === 8;
  const width = (isQuarterTurn ? meta.height : meta.width) ?? null;
  const height = (isQuarterTurn ? meta.width : meta.height) ?? null;
  const megapixels =
    width && height ? Number(((width * height) / 1_000_000).toFixed(2)) : null;

  let bitDepth: number | null = null;
  if (meta.depth) {
    if (meta.depth.includes("16")) bitDepth = 16;
    else if (meta.depth.includes("32")) bitDepth = 32;
    else if (meta.depth.includes("8") || meta.depth === "uchar") bitDepth = 8;
  }

  const exif = parseExifBuffer(meta.exif);
  const iccProfile = parseIccProfileName(meta.icc);

  return {
    width,
    height,
    megapixels,
    format: meta.format ? meta.format.toUpperCase() : null,
    colorSpace: meta.space ?? null,
    iccProfile,
    bitDepth,
    channels: meta.channels ?? null,
    hasAlpha: typeof meta.hasAlpha === "boolean" ? meta.hasAlpha : null,
    densityDpi:
      typeof meta.density === "number" && Number.isFinite(meta.density) && meta.density > 0
        ? Math.round(meta.density)
        : null,
    ...exif,
  };
}

function sanitizeArchiveEntryPath(raw: string): string {
  const cleaned = raw
    .replace(/\\/g, "/")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/^\/+/, "");
  const safeSegments = cleaned
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== "." && seg !== "..");
  return safeSegments.join("/");
}

function dosDateTimeToIso(dosTime: number, dosDate: number): string | null {
  if (dosDate === 0) return null;
  const year = ((dosDate >> 9) & 0x7f) + 1980;
  const month = (dosDate >> 5) & 0x0f;
  const day = dosDate & 0x1f;
  const hour = (dosTime >> 11) & 0x1f;
  const minute = (dosTime >> 5) & 0x3f;
  const second = (dosTime & 0x1f) * 2;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

function zipMethodName(method: number): string {
  switch (method) {
    case 0:
      return "Stored";
    case 8:
      return "Deflate";
    case 12:
      return "BZIP2";
    case 14:
      return "LZMA";
    case 93:
      return "Zstd";
    default:
      return `Method ${method}`;
  }
}

interface RawZipEntryRecord {
  safePath: string;
  isDirectory: boolean;
  compressionMethodNum: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  modifiedAt: string | null;
}

async function readSmallZipEntryUtf8(
  handle: fs.FileHandle,
  entry: RawZipEntryRecord,
  maxBytes = 262_144
): Promise<string | null> {
  if (
    entry.isDirectory ||
    entry.uncompressedSize > maxBytes ||
    entry.compressedSize > maxBytes ||
    (entry.compressionMethodNum !== 0 && entry.compressionMethodNum !== 8)
  ) {
    return null;
  }
  const lhBuf = Buffer.alloc(30);
  const { bytesRead } = await handle.read(lhBuf, 0, 30, entry.localHeaderOffset);
  if (bytesRead < 30 || lhBuf.readUInt32LE(0) !== 0x04034b50) return null;
  const nameLen = lhBuf.readUInt16LE(26);
  const extraLen = lhBuf.readUInt16LE(28);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const payload = Buffer.alloc(entry.compressedSize);
  const readRes = await handle.read(payload, 0, entry.compressedSize, dataStart);
  if (readRes.bytesRead < entry.compressedSize) return null;

  if (entry.compressionMethodNum === 0) {
    return payload.toString("utf8");
  }
  try {
    const inflated = zlib.inflateRawSync(payload, { maxOutputLength: maxBytes });
    return inflated.toString("utf8");
  } catch {
    return null;
  }
}

function extractXmlTagText(xml: string, tagPattern: string): string | null {
  const re = new RegExp(`<${tagPattern}[^>]*>([\\s\\S]*?)</${tagPattern}>`, "i");
  const match = xml.match(re);
  if (!match?.[1]) return null;
  return match[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Zero-decompression ZIP/EPUB/CBZ/Office Central Directory reader.
 * Reads only the EOCD and Central Directory headers directly from disk so even
 * 400 MB archives inspect instantaneously and are immune to zip bombs.
 */
export async function readZipCentralDirectory(
  filePath: string,
  options?: { maxEntries?: number; formatLabel?: string }
): Promise<ArchiveInspectionResult | null> {
  const maxEntries = Math.min(Math.max(options?.maxEntries ?? 500, 1), 1000);
  const handle = await fs.open(filePath, "r");
  try {
    const stat = await handle.stat();
    if (stat.size < 22) return null;

    const tailSize = Math.min(stat.size, 65_557);
    const tailOffset = stat.size - tailSize;
    const tailBuf = Buffer.alloc(tailSize);
    await handle.read(tailBuf, 0, tailSize, tailOffset);

    // Scan backward for End of Central Directory signature 0x06054b50
    let eocdPos = -1;
    for (let i = tailSize - 22; i >= 0; i--) {
      if (tailBuf.readUInt32LE(i) === 0x06054b50) {
        const commentLen = tailBuf.readUInt16LE(i + 20);
        if (i + 22 + commentLen <= tailSize) {
          eocdPos = i;
          break;
        }
      }
    }
    if (eocdPos === -1) return null;

    const totalEntries = tailBuf.readUInt16LE(eocdPos + 10);
    const cdSize = tailBuf.readUInt32LE(eocdPos + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdPos + 16);

    // Cap Central Directory buffer read to 16 MB for memory safety
    if (cdSize === 0 || cdSize > 16 * 1024 * 1024 || cdOffset + cdSize > stat.size) {
      return null;
    }

    const cdBuf = Buffer.alloc(cdSize);
    await handle.read(cdBuf, 0, cdSize, cdOffset);

    const rawRecords: RawZipEntryRecord[] = [];
    const entries: ArchiveEntrySummary[] = [];
    let totalCompressedBytes = 0;
    let totalUncompressedBytes = 0;
    let parsedCount = 0;

    let pos = 0;
    while (pos + 46 <= cdBuf.length) {
      if (cdBuf.readUInt32LE(pos) !== 0x02014b50) break;
      const compressionMethodNum = cdBuf.readUInt16LE(pos + 10);
      const dosTime = cdBuf.readUInt16LE(pos + 12);
      const dosDate = cdBuf.readUInt16LE(pos + 14);
      const compressedSize = cdBuf.readUInt32LE(pos + 20);
      const uncompressedSize = cdBuf.readUInt32LE(pos + 24);
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      const localHeaderOffset = cdBuf.readUInt32LE(pos + 42);

      const headerTotal = 46 + nameLen + extraLen + commentLen;
      if (pos + headerTotal > cdBuf.length) break;

      const rawName = cdBuf.toString("utf8", pos + 46, pos + 46 + nameLen);
      const isDirectory = rawName.endsWith("/");
      const safePath = sanitizeArchiveEntryPath(rawName);
      const modifiedAt = dosDateTimeToIso(dosTime, dosDate);

      totalCompressedBytes += compressedSize;
      totalUncompressedBytes += uncompressedSize;
      parsedCount += 1;

      if (safePath && entries.length < maxEntries) {
        const rec: RawZipEntryRecord = {
          safePath,
          isDirectory,
          compressionMethodNum,
          compressedSize,
          uncompressedSize,
          localHeaderOffset,
          modifiedAt,
        };
        rawRecords.push(rec);
        entries.push({
          path: safePath,
          isDirectory,
          compressedSize,
          uncompressedSize,
          compressionMethod: zipMethodName(compressionMethodNum),
          modifiedAt,
        });
      }

      pos += headerTotal;
    }

    // Optional EPUB metadata inspection (strictly bounded to <= 256 KB per XML)
    let epub: ArchiveInspectionResult["epub"] = null;
    const isEpub =
      options?.formatLabel?.toUpperCase() === "EPUB" ||
      rawRecords.some((r) => r.safePath === "META-INF/container.xml");
    if (isEpub) {
      const containerEntry = rawRecords.find(
        (r) => r.safePath === "META-INF/container.xml"
      );
      let opfPath: string | null = null;
      if (containerEntry) {
        const containerXml = await readSmallZipEntryUtf8(handle, containerEntry);
        const fullPathMatch = containerXml?.match(/full-path\s*=\s*["']([^"']+)["']/i);
        if (fullPathMatch?.[1]) {
          opfPath = sanitizeArchiveEntryPath(fullPathMatch[1]);
        }
      }
      const opfEntry =
        (opfPath && rawRecords.find((r) => r.safePath === opfPath)) ||
        rawRecords.find((r) => r.safePath.toLowerCase().endsWith(".opf"));
      if (opfEntry) {
        const opfXml = await readSmallZipEntryUtf8(handle, opfEntry);
        if (opfXml) {
          const itemRefMatches = opfXml.match(/<itemref\b/gi);
          epub = {
            title: extractXmlTagText(opfXml, "(?:dc:)?title"),
            author: extractXmlTagText(opfXml, "(?:dc:)?creator"),
            language: extractXmlTagText(opfXml, "(?:dc:)?language"),
            chapterCount: itemRefMatches?.length ?? 0,
          };
        }
      }
    }

    return {
      format: options?.formatLabel || (isEpub ? "EPUB" : "ZIP"),
      totalEntries: Math.max(totalEntries, parsedCount),
      totalCompressedBytes,
      totalUncompressedBytes,
      truncated: parsedCount > entries.length || totalEntries > entries.length,
      entries,
      ...(epub ? { epub } : {}),
    };
  } finally {
    await handle.close();
  }
}

/**
 * RFC-4180 compliant bounded CSV / TSV parser for safe table previews.
 */
export function parseDelimitedTable(
  text: string,
  delimiter: "," | "\t",
  maxRows = 500
): {
  headers: string[];
  rows: string[][];
  totalRows: number;
  truncatedRows: boolean;
} {
  const allRows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let totalRows = 0;

  const pushRow = () => {
    row.push(field);
    field = "";
    // Skip trailing empty line
    if (row.length === 1 && row[0] === "" && totalRows > 0) {
      row = [];
      return;
    }
    totalRows += 1;
    if (allRows.length <= maxRows) {
      allRows.push(row);
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      pushRow();
    } else if (ch === "\n") {
      pushRow();
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    pushRow();
  }

  const headers = allRows[0] ?? [];
  const dataRows = allRows.slice(1, maxRows + 1);
  const totalDataRows = Math.max(0, totalRows - 1);
  return {
    headers,
    rows: dataRows,
    totalRows: totalDataRows,
    truncatedRows: totalDataRows > dataRows.length,
  };
}

/**
 * Builds a bounded structured text/table/JSON preview from a local file buffer slice.
 */
export function parseStructuredTextPreview(
  sliceBuffer: Buffer,
  totalByteLength: number,
  ext: string,
  mimeType: string
): StructuredDataPreviewResult {
  const normalizedExt = ext.replace(/^\./, "").toLowerCase();
  const truncated = totalByteLength > sliceBuffer.byteLength;
  const previewText = sliceBuffer.toString("utf8");

  if (normalizedExt === "csv" || mimeType === "text/csv") {
    return {
      kind: "csv",
      language: "csv",
      truncated,
      byteLength: totalByteLength,
      previewText,
      table: parseDelimitedTable(previewText, ","),
    };
  }

  if (normalizedExt === "tsv" || mimeType === "text/tab-separated-values") {
    return {
      kind: "tsv",
      language: "tsv",
      truncated,
      byteLength: totalByteLength,
      previewText,
      table: parseDelimitedTable(previewText, "\t"),
    };
  }

  if (
    normalizedExt === "json" ||
    normalizedExt === "geojson" ||
    mimeType === "application/json"
  ) {
    let jsonValid = false;
    let jsonFormatted = previewText;
    if (!truncated) {
      try {
        const parsed = JSON.parse(previewText);
        jsonFormatted = JSON.stringify(parsed, null, 2);
        jsonValid = true;
      } catch {
        jsonValid = false;
      }
    }
    return {
      kind: "json",
      language: "json",
      truncated,
      byteLength: totalByteLength,
      previewText,
      jsonFormatted,
      jsonValid,
    };
  }

  if (
    normalizedExt === "md" ||
    normalizedExt === "markdown" ||
    mimeType === "text/markdown"
  ) {
    return {
      kind: "markdown",
      language: "markdown",
      truncated,
      byteLength: totalByteLength,
      previewText,
    };
  }

  const codeExts = new Set([
    "yaml",
    "yml",
    "toml",
    "xml",
    "rss",
    "atom",
    "css",
    "bib",
    "tex",
    "vtt",
    "srt",
    "ics",
  ]);
  if (codeExts.has(normalizedExt)) {
    return {
      kind: "code",
      language: normalizedExt,
      truncated,
      byteLength: totalByteLength,
      previewText,
    };
  }

  return {
    kind: "text",
    language: "text",
    truncated,
    byteLength: totalByteLength,
    previewText,
  };
}
