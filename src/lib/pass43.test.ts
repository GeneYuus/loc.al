import assert from "node:assert/strict";
import { promises as fs, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import sharp from "sharp";
import {
  detectAllowedFileType,
  detectIsoBmffType,
  resolveMaxUploadBytes,
  storeMediaBuffer,
} from "./storage";
import {
  CLIENT_MAX_UPLOAD_BYTES,
  DEFAULT_UPLOAD_CONCURRENCY,
  computeUploadProgress,
  parseApiJsonSafe,
  runBoundedQueue,
  validateUploadFile,
} from "./upload-queue";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

function buildFtypBuffer(majorBrand: string, compatibleBrands: string[] = []): Buffer {
  const totalLength = 16 + compatibleBrands.length * 4;
  const buf = Buffer.alloc(totalLength);
  buf.writeUInt32BE(totalLength, 0);
  buf.write("ftyp", 4, 4, "ascii");
  buf.write(majorBrand.padEnd(4, " ").slice(0, 4), 8, 4, "ascii");
  buf.writeUInt32BE(0, 12); // minor version
  compatibleBrands.forEach((brand, idx) => {
    buf.write(brand.padEnd(4, " ").slice(0, 4), 16 + idx * 4, 4, "ascii");
  });
  return buf;
}

describe("Pass 43 — Fast, Reliable Channel Media Uploads & Minimal Hover Overlay", () => {
  it("classifies ISO BMFF brands (AVIF, HEIC, M4A, MOV, MP4) and WebM/WAV/OGG/FLAC magic bytes accurately", () => {
    // AVIF (major & compatible)
    const avifMajor = detectAllowedFileType(buildFtypBuffer("avif", ["mif1"]));
    assert.deepEqual(avifMajor, {
      mimeType: "image/avif",
      extension: "avif",
      isThumbnailable: true,
    });

    const avisCompat = detectIsoBmffType(buildFtypBuffer("mif1", ["avis"]));
    assert.deepEqual(avisCompat, {
      mimeType: "image/avif",
      extension: "avif",
      isThumbnailable: true,
    });

    // HEIC / HEIF
    const heic = detectAllowedFileType(buildFtypBuffer("heic", ["mif1"]));
    assert.deepEqual(heic, {
      mimeType: "image/heic",
      extension: "heic",
      isThumbnailable: true,
    });

    const mif1Heif = detectIsoBmffType(buildFtypBuffer("mif1", ["heix"]));
    assert.deepEqual(mif1Heif, {
      mimeType: "image/heic",
      extension: "heic",
      isThumbnailable: true,
    });

    // M4A audio
    const m4a = detectAllowedFileType(buildFtypBuffer("M4A ", ["mp42", "isom"]));
    assert.deepEqual(m4a, {
      mimeType: "audio/mp4",
      extension: "m4a",
      isThumbnailable: false,
    });

    // QuickTime MOV
    const mov = detectAllowedFileType(buildFtypBuffer("qt  ", ["qt  "]));
    assert.deepEqual(mov, {
      mimeType: "video/quicktime",
      extension: "mov",
      isThumbnailable: false,
    });

    // Standard MP4
    const mp4Isom = detectAllowedFileType(buildFtypBuffer("isom", ["iso2", "avc1"]));
    assert.deepEqual(mp4Isom, {
      mimeType: "video/mp4",
      extension: "mp4",
      isThumbnailable: false,
    });

    const mp42 = detectIsoBmffType(buildFtypBuffer("mp42", ["isom"]));
    assert.deepEqual(mp42, {
      mimeType: "video/mp4",
      extension: "mp4",
      isThumbnailable: false,
    });

    // WebM, WAV, OGG, FLAC
    const webm = detectAllowedFileType(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42]));
    assert.deepEqual(webm, {
      mimeType: "video/webm",
      extension: "webm",
      isThumbnailable: false,
    });

    const wavBuf = Buffer.alloc(16);
    wavBuf.write("RIFF", 0, 4, "ascii");
    wavBuf.write("WAVE", 8, 4, "ascii");
    assert.deepEqual(detectAllowedFileType(wavBuf), {
      mimeType: "audio/wav",
      extension: "wav",
      isThumbnailable: false,
    });

    const oggBuf = Buffer.from("OggS\x00\x02\x00\x00\x00\x00", "latin1");
    assert.deepEqual(detectAllowedFileType(oggBuf), {
      mimeType: "audio/ogg",
      extension: "ogg",
      isThumbnailable: false,
    });

    const flacBuf = Buffer.from("fLaC\x00\x00\x00\x22", "latin1");
    assert.deepEqual(detectAllowedFileType(flacBuf), {
      mimeType: "audio/flac",
      extension: "flac",
      isThumbnailable: false,
    });

    // MAX_UPLOAD_MB override resolution (Pass 52 raised default to 500 MB)
    assert.equal(resolveMaxUploadBytes(undefined), 500 * 1024 * 1024);
    assert.equal(resolveMaxUploadBytes("120"), 120 * 1024 * 1024);
    assert.equal(resolveMaxUploadBytes("-5"), 500 * 1024 * 1024);
  });

  it("swaps reported width/height for an EXIF orientation-6 JPEG and generates a valid WebP thumbnail", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "loc-al-pass43-"));
    const prevMediaRoot = process.env.MEDIA_ROOT;
    process.env.MEDIA_ROOT = tempDir;

    try {
      // Raw 80x40 JPEG tagged with EXIF orientation 6 (90° CW -> displayed 40x80 portrait)
      const rotatedJpeg = await sharp({
        create: {
          width: 80,
          height: 40,
          channels: 3,
          background: { r: 210, g: 130, b: 80 },
        },
      })
        .jpeg({ quality: 85 })
        .withMetadata({ orientation: 6 })
        .toBuffer();

      const stored = await storeMediaBuffer(rotatedJpeg, {
        originalFilename: "portrait-phone.jpg",
      });

      assert.equal(stored.mimeType, "image/jpeg");
      assert.equal(stored.width, 40);
      assert.equal(stored.height, 80);
      assert.ok(stored.thumbFilePath && stored.thumbFilePath.endsWith(".webp"));

      const thumbDiskPath = path.join(tempDir, stored.thumbFilePath);
      const thumbBuf = await fs.readFile(thumbDiskPath);
      const thumbMeta = await sharp(thumbBuf).metadata();
      assert.equal(thumbMeta.format, "webp");
      assert.equal(thumbMeta.width, 40);
      assert.equal(thumbMeta.height, 80);
    } finally {
      if (prevMediaRoot === undefined) {
        delete process.env.MEDIA_ROOT;
      } else {
        process.env.MEDIA_ROOT = prevMediaRoot;
      }
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("bounds queue concurrency to 3, tolerates per-item rejections, validates files, parses non-JSON 413 responses, and clamps progress", async () => {
    assert.equal(DEFAULT_UPLOAD_CONCURRENCY, 3);

    const items = [0, 1, 2, 3, 4, 5, 6];
    let inFlight = 0;
    let peakInFlight = 0;
    const executed: number[] = [];

    const results = await runBoundedQueue(items, 3, async (item) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      executed.push(item);
      await new Promise((resolve) => setTimeout(resolve, 12));
      inFlight -= 1;
      if (item === 2) {
        throw new Error("Simulated single-item failure");
      }
      return item * 10;
    });

    assert.ok(peakInFlight <= 3, `Expected peak concurrency <= 3, got ${peakInFlight}`);
    assert.equal(peakInFlight, 3);
    assert.equal(executed.length, items.length);
    assert.deepEqual(results[0], { ok: true, value: 0 });
    assert.deepEqual(results[1], { ok: true, value: 10 });
    assert.equal(results[2].ok, false);
    assert.ok(!results[2].ok && results[2].error instanceof Error);
    assert.deepEqual(results[3], { ok: true, value: 30 });
    assert.deepEqual(results[6], { ok: true, value: 60 });

    // Progress clamping & 8% initial floor
    assert.equal(computeUploadProgress({ total: 0, completed: 0, failed: 0 }), 0);
    assert.equal(computeUploadProgress({ total: 5, completed: 0, failed: 0 }), 8);
    assert.equal(computeUploadProgress({ total: 4, completed: 1, failed: 0 }), 25);
    assert.equal(computeUploadProgress({ total: 4, completed: 3, failed: 1 }), 100);
    assert.equal(computeUploadProgress({ total: 4, completed: 6, failed: 0 }), 100);

    // Client-side file validation
    assert.ok(validateUploadFile({ name: "empty.png", size: 0 }));
    assert.ok(
      validateUploadFile({ name: "huge.mov", size: CLIENT_MAX_UPLOAD_BYTES + 1 })
    );
    assert.equal(validateUploadFile({ name: "photo.avif", size: 1024 * 512 }), null);

    // Safe JSON parser on reverse-proxy HTML 413 response
    const html413 = new Response(
      "<html><head><title>413 Request Entity Too Large</title></head><body>nginx</body></html>",
      { status: 413, headers: { "content-type": "text/html" } }
    );
    const parsed413 = await parseApiJsonSafe<{ error?: string }>(html413);
    assert.equal(parsed413.ok, false);
    assert.equal(parsed413.status, 413);
    assert.equal(parsed413.data, null);
    assert.match(parsed413.error ?? "", /413/);

    const validJson = new Response(JSON.stringify({ ok: true, id: "abc" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
    const parsedOk = await parseApiJsonSafe<{ ok: boolean; id: string }>(validJson);
    assert.equal(parsedOk.ok, true);
    assert.equal(parsedOk.status, 201);
    assert.deepEqual(parsedOk.data, { ok: true, id: "abc" });
  });

  it("verifies POST /api/blocks cache invalidation + size guard, ChannelWorkspace drag-depth + toast, and minimal BlockCard hover overlay", () => {
    const blocksRoute = readSrc("src/app/api/blocks/route.ts");
    assert.match(blocksRoute, /invalidateMediaAuthCache\(/);
    assert.match(blocksRoute, /MAX_UPLOAD_BYTES/);
    assert.match(blocksRoute, /status:\s*413/);

    const channelWs = readSrc("src/components/ChannelWorkspace.tsx");
    const appChrome = readSrc("src/components/AppChrome.tsx");
    assert.match(channelWs, /dragDepthRef/);
    assert.match(channelWs, /publishUploadToast/);
    assert.match(appChrome, /<UploadProgressToast\b/);
    assert.match(channelWs, /connectedAt=\{conn\.connectedAt\}/);
    assert.match(channelWs, /onUploadFiles=/);

    // Verify handleCanvasDragOver never calls setIsFileDragging(true)
    const dragOverMatch = channelWs.match(
      /const handleCanvasDragOver\s*=\s*\([^)]*\)\s*=>\s*\{[\s\S]*?\n\s*\};/
    );
    assert.ok(dragOverMatch, "Expected handleCanvasDragOver handler in ChannelWorkspace.tsx");
    assert.doesNotMatch(
      dragOverMatch[0],
      /setIsFileDragging\(true\)/,
      "handleCanvasDragOver must not call setIsFileDragging(true) at 60Hz"
    );

    const toastSrc = readSrc("src/components/UploadProgressToast.tsx");
    assert.match(toastSrc, /arena-spec-pill/);
    assert.match(toastSrc, /z-\[77\]/);
    assert.match(toastSrc, /role="status"/);
    assert.match(toastSrc, /h-\[2px\]/);

    const blockCard = readSrc("src/components/BlockCard.tsx");
    const hoverOverlay = readSrc("src/components/BlockHoverOverlay.tsx");
    const actionMenu = readSrc("src/components/BlockCardActionMenu.tsx");
    assert.match(blockCard, /BlockHoverOverlay/);
    assert.match(hoverOverlay, /GripVertical/);
    assert.match(hoverOverlay, /MoreHorizontal/);
    assert.match(hoverOverlay, /Added by /);
    assert.match(hoverOverlay, /data-connect-trigger="true"/);
    assert.match(hoverOverlay, /bg-gradient-to-b from-black\/32 via-black\/18 to-black\/60/);
    // Ensure old boxed top-row action button strip is gone from BlockCard
    assert.doesNotMatch(
      blockCard,
      /rounded-\[3px\] border border-arena-border-strong bg-arena-bg\/95/
    );
    assert.match(actionMenu, /arena-spec-popover/);
    assert.match(actionMenu, /Open source/);
    assert.match(actionMenu, /Pin block/);
    assert.match(actionMenu, /Disconnect/);
  });
});
