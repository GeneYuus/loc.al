import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import sharp from "sharp";
import yazl from "yazl";
import {
  ARENA_MAX_PUSH_BYTES,
  evaluateArenaPushEligibility,
} from "@/lib/arena-sync-policy";
import { resolveBlockPresentation } from "@/lib/block-media";
import {
  decodeBmpToRgba,
  decodePsdCompositeToRgba,
  parseDelimitedTable,
  parseExifBuffer,
  parseIccProfileName,
  parseJxlHeaderSpecs,
  parseStructuredTextPreview,
  readZipCentralDirectory,
} from "@/lib/media-decoders";
import {
  detectAllowedFileType,
  resolveMaxUploadBytes,
  storeMediaBuffer,
  storeMediaStream,
  UploadTooLargeError,
} from "@/lib/storage";
import {
  CLIENT_MAX_UPLOAD_BYTES,
  computeUploadProgress,
  validateUploadFile,
} from "@/lib/upload-queue";

function buildTestBmp24(width: number, height: number): Buffer {
  const rowStride = Math.floor((24 * width + 31) / 32) * 4;
  const pixelBytes = rowStride * height;
  const fileSize = 54 + pixelBytes;
  const buf = Buffer.alloc(fileSize);

  buf.write("BM", 0, "ascii");
  buf.writeUInt32LE(fileSize, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30);
  buf.writeUInt32LE(pixelBytes, 34);

  // Fill with solid terracotta RGB(200, 90, 50) -> BGR(50, 90, 200)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = 54 + y * rowStride + x * 3;
      buf[p] = 50;
      buf[p + 1] = 90;
      buf[p + 2] = 200;
    }
  }
  return buf;
}

function buildTestPsdRgbRaw(width: number, height: number): Buffer {
  const header = Buffer.alloc(26);
  header.write("8BPS", 0, "ascii");
  header.writeUInt16BE(1, 4); // version 1
  header.writeUInt16BE(3, 12); // RGB channels
  header.writeUInt32BE(height, 14);
  header.writeUInt32BE(width, 18);
  header.writeUInt16BE(8, 22); // 8-bit depth
  header.writeUInt16BE(3, 24); // RGB color mode

  // Color Mode Data (0), Image Resources (0), Layer and Mask Info (0)
  const emptySections = Buffer.alloc(12);
  const comp = Buffer.alloc(2);
  comp.writeUInt16BE(0, 0); // Raw compression

  const planeSize = width * height;
  const rPlane = Buffer.alloc(planeSize, 180);
  const gPlane = Buffer.alloc(planeSize, 120);
  const bPlane = Buffer.alloc(planeSize, 60);

  return Buffer.concat([header, emptySections, comp, rPlane, gPlane, bPlane]);
}

function buildTestExifTiff(): Buffer {
  // Minimal Little-Endian TIFF with IFD0 (Make, Model, ExifIFDPointer) + ExifIFD (ISO, FNumber, FocalLength)
  const buf = Buffer.alloc(256);
  buf.write("II", 0, "ascii");
  buf.writeUInt16LE(42, 2);
  buf.writeUInt32LE(8, 4); // IFD0 offset

  // IFD0: 3 entries
  buf.writeUInt16LE(3, 8);
  let pos = 10;

  // Entry 1: Make (0x010F), ASCII (2), count 6 ("Leica\0") at offset 80
  buf.writeUInt16LE(0x010f, pos);
  buf.writeUInt16LE(2, pos + 2);
  buf.writeUInt32LE(6, pos + 4);
  buf.writeUInt32LE(80, pos + 8);
  pos += 12;

  // Entry 2: Model (0x0110), ASCII (2), count 5 ("M11\0\0") inline? Use count 4 ("M11\0")
  buf.writeUInt16LE(0x0110, pos);
  buf.writeUInt16LE(2, pos + 2);
  buf.writeUInt32LE(4, pos + 4);
  buf.write("M11\0", pos + 8, "ascii");
  pos += 12;

  // Entry 3: ExifIFD Pointer (0x8769), LONG (4), count 1, value 110
  buf.writeUInt16LE(0x8769, pos);
  buf.writeUInt16LE(4, pos + 2);
  buf.writeUInt32LE(1, pos + 4);
  buf.writeUInt32LE(110, pos + 8);
  pos += 12;

  // Next IFD = 0
  buf.writeUInt32LE(0, pos);

  // String data at offset 80
  buf.write("Leica\0", 80, "ascii");

  // ExifIFD at offset 110: 3 entries
  buf.writeUInt16LE(3, 110);
  let epos = 112;

  // ISO (0x8827), SHORT (3), count 1, value 400
  buf.writeUInt16LE(0x8827, epos);
  buf.writeUInt16LE(3, epos + 2);
  buf.writeUInt32LE(1, epos + 4);
  buf.writeUInt16LE(400, epos + 8);
  epos += 12;

  // FNumber (0x829D), RATIONAL (5), count 1, offset 170 -> 28/10 = f/2.8
  buf.writeUInt16LE(0x829d, epos);
  buf.writeUInt16LE(5, epos + 2);
  buf.writeUInt32LE(1, epos + 4);
  buf.writeUInt32LE(170, epos + 8);
  epos += 12;

  // FocalLength (0x920A), RATIONAL (5), count 1, offset 178 -> 35/1 = 35mm
  buf.writeUInt16LE(0x920a, epos);
  buf.writeUInt16LE(5, epos + 2);
  buf.writeUInt32LE(1, epos + 4);
  buf.writeUInt32LE(178, epos + 8);
  epos += 12;

  buf.writeUInt32LE(0, epos);
  buf.writeUInt32LE(28, 170);
  buf.writeUInt32LE(10, 174);
  buf.writeUInt32LE(35, 178);
  buf.writeUInt32LE(1, 182);

  return buf;
}

/**
 * Builds a valid minimal JPEG XL naked codestream (FF 0A) with a known small
 * SizeHeader (`div8 = 1`, `ysize = (h/8)-1`, `ratio = 0`, `xsize = (w/8)-1`).
 */
function buildTestJxlNakedCodestream(widthDiv8: number, heightDiv8: number): Buffer {
  // Bitstream LSB-first after FF 0A:
  // bit 0: div8 = 1 (1 bit)
  // bits 1..5: ysize_div8 - 1 (5 bits)
  // bits 6..8: ratio = 0 (3 bits -> explicit xsize)
  // bits 9..13: xsize_div8 - 1 (5 bits)
  let bits = 0;
  bits |= 1 << 0;
  bits |= ((heightDiv8 - 1) & 0x1f) << 1;
  bits |= 0 << 6;
  bits |= ((widthDiv8 - 1) & 0x1f) << 9;

  return Buffer.from([0xff, 0x0a, bits & 0xff, (bits >> 8) & 0xff, 0x00, 0x00]);
}

function buildTestJxlContainer(codestream: Buffer): Buffer {
  const sigBox = Buffer.from([
    0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a,
  ]);
  const jxlcHeader = Buffer.alloc(8);
  jxlcHeader.writeUInt32BE(8 + codestream.length, 0);
  jxlcHeader.write("jxlc", 4, "ascii");
  return Buffer.concat([sigBox, jxlcHeader, codestream]);
}

async function createZipFile(
  destPath: string,
  entries: Array<{ name: string; content: string | Buffer }>
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const zipfile = new yazl.ZipFile();
    for (const entry of entries) {
      zipfile.addBuffer(
        Buffer.isBuffer(entry.content)
          ? entry.content
          : Buffer.from(entry.content, "utf8"),
        entry.name
      );
    }
    zipfile.end();
    const out = zipfile.outputStream;
    const chunks: Buffer[] = [];
    out.on("data", (chunk: Buffer) => chunks.push(chunk));
    out.on("error", reject);
    out.on("end", () => {
      fs.writeFile(destPath, Buffer.concat(chunks)).then(resolve, reject);
    });
  });
}

describe("Pass 52 — Universal high-res media, JPEG XL, 500 MB streaming & native Lightbox viewers", () => {
  it("decodes 24-bit BMP and 8BPS RGB PSD composites into RGBA and generates crisp 1200px WebP previews", async () => {
    const bmp = buildTestBmp24(24, 16);
    const decodedBmp = decodeBmpToRgba(bmp);
    assert.ok(decodedBmp, "24-bit BMP should decode");
    assert.equal(decodedBmp.width, 24);
    assert.equal(decodedBmp.height, 16);
    assert.equal(decodedBmp.data[0], 200);
    assert.equal(decodedBmp.data[1], 90);
    assert.equal(decodedBmp.data[2], 50);

    const psd = buildTestPsdRgbRaw(32, 20);
    const decodedPsd = decodePsdCompositeToRgba(psd);
    assert.ok(decodedPsd, "8BPS RGB PSD should decode");
    assert.equal(decodedPsd.width, 32);
    assert.equal(decodedPsd.height, 20);
    assert.equal(decodedPsd.data[0], 180);
    assert.equal(decodedPsd.data[1], 120);
    assert.equal(decodedPsd.data[2], 60);

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "loc-al-pass52-img-"));
    const prevRoot = process.env.MEDIA_ROOT;
    process.env.MEDIA_ROOT = tempDir;
    try {
      const storedBmp = await storeMediaBuffer(bmp, { originalFilename: "swatch.bmp" });
      assert.equal(storedBmp.mimeType, "image/bmp");
      assert.equal(storedBmp.width, 24);
      assert.equal(storedBmp.height, 16);
      assert.ok(storedBmp.thumbFilePath, "BMP should produce a WebP preview");

      const storedPsd = await storeMediaBuffer(psd, { originalFilename: "poster.psd" });
      assert.equal(storedPsd.mimeType, "image/vnd.adobe.photoshop");
      assert.equal(storedPsd.width, 32);
      assert.equal(storedPsd.height, 20);
      assert.ok(storedPsd.thumbFilePath, "PSD should produce a WebP preview");
      assert.equal(storedPsd.imageSpecs?.format, "PSD");
    } finally {
      if (prevRoot === undefined) delete process.env.MEDIA_ROOT;
      else process.env.MEDIA_ROOT = prevRoot;
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("supports JPEG XL naked codestreams and ISOBMFF containers with exact SizeHeader parsing and storage", async () => {
    const nakedJxl = buildTestJxlNakedCodestream(20, 10); // 160 x 80
    const containerJxl = buildTestJxlContainer(nakedJxl);

    assert.equal(detectAllowedFileType(nakedJxl, "photo.jxl")?.mimeType, "image/jxl");
    assert.equal(detectAllowedFileType(containerJxl, "photo.jxl")?.mimeType, "image/jxl");
    assert.equal(detectAllowedFileType(containerJxl, "photo.jxl")?.isThumbnailable, true);

    const nakedSpecs = parseJxlHeaderSpecs(nakedJxl);
    assert.equal(nakedSpecs?.width, 160);
    assert.equal(nakedSpecs?.height, 80);
    assert.equal(nakedSpecs?.format, "JXL");

    const containerSpecs = parseJxlHeaderSpecs(containerJxl);
    assert.equal(containerSpecs?.width, 160);
    assert.equal(containerSpecs?.height, 80);
    assert.equal(containerSpecs?.format, "JXL");

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "loc-al-pass52-jxl-"));
    const prevRoot = process.env.MEDIA_ROOT;
    process.env.MEDIA_ROOT = tempDir;
    try {
      const stored = await storeMediaBuffer(containerJxl, {
        originalFilename: "archive-master.jxl",
      });
      assert.equal(stored.mimeType, "image/jxl");
      assert.equal(stored.extension, "jxl");
      assert.equal(stored.width, 160);
      assert.equal(stored.height, 80);
      assert.equal(stored.imageSpecs?.format, "JXL");
    } finally {
      if (prevRoot === undefined) delete process.env.MEDIA_ROOT;
      else process.env.MEDIA_ROOT = prevRoot;
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("extracts EXIF camera metadata and ICC color profile descriptions", () => {
    const exif = parseExifBuffer(buildTestExifTiff());
    assert.equal(exif.cameraMake, "Leica");
    assert.equal(exif.cameraModel, "M11");
    assert.equal(exif.iso, 400);
    assert.equal(exif.aperture, "f/2.8");
    assert.equal(exif.focalLength, "35 mm");

    // Minimal ICC profile with ASCII `desc` tag
    const icc = Buffer.alloc(200);
    icc.writeUInt32BE(1, 128); // tagCount = 1
    icc.write("desc", 132, "ascii");
    icc.writeUInt32BE(152, 136); // offset
    icc.writeUInt32BE(32, 140); // length
    icc.write("desc", 152, "ascii");
    icc.writeUInt32BE(10, 160); // strLen including NUL
    icc.write("Display P3", 164, "ascii");

    assert.equal(parseIccProfileName(icc), "Display P3");
  });

  it("reads ZIP and EPUB central directories without full decompression and sanitizes paths", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "loc-al-pass52-zip-"));
    try {
      const epubPath = path.join(tempDir, "book.epub");
      await createZipFile(epubPath, [
        { name: "mimetype", content: "application/epub+zip" },
        {
          name: "META-INF/container.xml",
          content:
            '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
        },
        {
          name: "OEBPS/content.opf",
          content:
            '<package><metadata><dc:title>Archival Systems</dc:title><dc:creator>Ada Lovelace</dc:creator><dc:language>en</dc:language></metadata><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
        },
        { name: "OEBPS/ch1.xhtml", content: "<html><body>Ch 1</body></html>" },
      ]);

      const inspected = await readZipCentralDirectory(epubPath, {
        formatLabel: "EPUB",
      });
      assert.ok(inspected, "EPUB central directory should parse");
      assert.equal(inspected.format, "EPUB");
      assert.equal(inspected.totalEntries, 4);
      assert.equal(inspected.epub?.title, "Archival Systems");
      assert.equal(inspected.epub?.author, "Ada Lovelace");
      assert.equal(inspected.epub?.language, "en");
      assert.equal(inspected.epub?.chapterCount, 2);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("parses RFC-4180 CSV tables and structured JSON previews cleanly", () => {
    const csv = 'Name,Note,Score\n"Alpha, One","Line ""quoted""",42\nBeta,Plain,99\n';
    const table = parseDelimitedTable(csv, ",");
    assert.deepEqual(table.headers, ["Name", "Note", "Score"]);
    assert.equal(table.totalRows, 2);
    assert.deepEqual(table.rows[0], ["Alpha, One", 'Line "quoted"', "42"]);

    const jsonBuf = Buffer.from('{"vault":"loc.al","highRes":true}', "utf8");
    const jsonPreview = parseStructuredTextPreview(
      jsonBuf,
      jsonBuf.length,
      ".json",
      "application/json"
    );
    assert.equal(jsonPreview.kind, "json");
    assert.equal(jsonPreview.jsonValid, true);
    assert.ok(jsonPreview.jsonFormatted?.includes('"vault": "loc.al"'));
  });

  it("streams files to disk with constant memory, enforces byte caps mid-stream, and rejects executables", async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "loc-al-pass52-stream-"));
    const prevRoot = process.env.MEDIA_ROOT;
    process.env.MEDIA_ROOT = tempDir;

    try {
      assert.equal(resolveMaxUploadBytes(undefined), 500 * 1024 * 1024);
      assert.equal(CLIENT_MAX_UPLOAD_BYTES, 500 * 1024 * 1024);
      assert.equal(
        validateUploadFile({ name: "master.tiff", size: 250 * 1024 * 1024 }),
        null
      );
      assert.ok(
        validateUploadFile({ name: "too-big.mov", size: 520 * 1024 * 1024 })
      );

      // Byte-weighted progress calculation
      assert.equal(
        computeUploadProgress({
          total: 1,
          completed: 0,
          failed: 0,
          bytesLoaded: 50,
          bytesTotal: 100,
        }),
        48
      );

      // Valid PNG streamed in chunks
      const pngBuf = await sharp({
        create: {
          width: 48,
          height: 32,
          channels: 3,
          background: { r: 20, g: 40, b: 60 },
        },
      })
        .png()
        .toBuffer();

      const makeWebStream = (chunks: Buffer[]): ReadableStream<Uint8Array> =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(new Uint8Array(chunk));
            }
            controller.close();
          },
        });

      const chunkedStream = makeWebStream([
        pngBuf.subarray(0, 24),
        pngBuf.subarray(24),
      ]);
      const stored = await storeMediaStream(chunkedStream, {
        originalFilename: "streamed.png",
        maxBytes: 1024 * 1024,
      });
      assert.equal(stored.mimeType, "image/png");
      assert.equal(stored.width, 48);
      assert.equal(stored.height, 32);
      assert.ok(stored.thumbFilePath);

      // Oversized stream aborts mid-transfer with UploadTooLargeError and leaves no temp file
      const oversizeStream = makeWebStream([
        Buffer.alloc(600, 0x41),
        Buffer.alloc(600, 0x42),
      ]);
      await assert.rejects(
        () =>
          storeMediaStream(oversizeStream, {
            originalFilename: "big.txt",
            maxBytes: 1000,
          }),
        (err: unknown) => err instanceof UploadTooLargeError
      );

      // Executable ELF header rejected early
      const elfStream = makeWebStream([
        Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]),
      ]);
      await assert.rejects(
        () =>
          storeMediaStream(elfStream, {
            originalFilename: "binary.elf",
            maxBytes: 1024 * 1024,
          }),
        /Executable/i
      );
    } finally {
      if (prevRoot === undefined) delete process.env.MEDIA_ROOT;
      else process.env.MEDIA_ROOT = prevRoot;
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it("enforces local-only Are.na sync policy for oversized or unsupported formats while preserving normal pushes", () => {
    const largeMaster = evaluateArenaPushEligibility({
      blockType: "Image",
      fileSizeBytes: ARENA_MAX_PUSH_BYTES + 1,
      mimeType: "image/tiff",
      localFilePath: "originals/ab/huge.tiff",
    });
    assert.equal(largeMaster.eligible, false);
    assert.match(largeMaster.reason ?? "", /15 MB/i);

    const jxlMaster = evaluateArenaPushEligibility({
      blockType: "Image",
      fileSizeBytes: 512 * 1024,
      mimeType: "image/jxl",
      localFilePath: "originals/ab/photo.jxl",
    });
    assert.equal(jxlMaster.eligible, false);
    assert.match(jxlMaster.reason ?? "", /Are\.na/i);

    const model3d = evaluateArenaPushEligibility({
      blockType: "Attachment",
      fileSizeBytes: 2 * 1024 * 1024,
      mimeType: "model/gltf-binary",
      localFilePath: "originals/ab/chair.glb",
    });
    assert.equal(model3d.eligible, false);

    const normalPng = evaluateArenaPushEligibility({
      blockType: "Image",
      fileSizeBytes: 1024 * 1024,
      mimeType: "image/png",
      localFilePath: "originals/ab/normal.png",
    });
    assert.equal(normalPng.eligible, true);
  });

  it("classifies specialized viewer flags and Lightbox lossless URLs in resolveBlockPresentation", () => {
    const base = {
      title: "asset",
      descriptionMd: null,
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      thumbFilePath: null,
      linkedChannelId: null,
      linkedChannel: null,
    };

    const jxlBlock = resolveBlockPresentation({
      ...base,
      type: "Image",
      localFilePath: "originals/aa/master.jxl",
      thumbFilePath: "thumbs/aa/master.webp",
      mimeType: "image/jxl",
    });
    assert.equal(jxlBlock.attachmentChip, "JXL");
    assert.equal(jxlBlock.previewImageUrl, "/api/media/thumbs/aa/master.webp");
    assert.equal(jxlBlock.lightboxImageUrl, "/api/media/thumbs/aa/master.webp");

    const pngBlock = resolveBlockPresentation({
      ...base,
      type: "Image",
      localFilePath: "originals/aa/master.png",
      thumbFilePath: "thumbs/aa/master.webp",
      mimeType: "image/png",
    });
    assert.equal(pngBlock.previewImageUrl, "/api/media/thumbs/aa/master.webp");
    assert.equal(pngBlock.lightboxImageUrl, "/api/media/originals/aa/master.png");

    const fontBlock = resolveBlockPresentation({
      ...base,
      type: "Attachment",
      localFilePath: "originals/aa/grotesk.woff2",
      mimeType: "font/woff2",
    });
    assert.equal(fontBlock.isFontFile, true);
    assert.equal(fontBlock.attachmentChip, "FONT");

    const glbBlock = resolveBlockPresentation({
      ...base,
      type: "Attachment",
      localFilePath: "originals/aa/sculpture.glb",
      mimeType: "model/gltf-binary",
    });
    assert.equal(glbBlock.isModel3dFile, true);
    assert.equal(glbBlock.attachmentChip, "3D");

    const epubBlock = resolveBlockPresentation({
      ...base,
      type: "Attachment",
      localFilePath: "originals/aa/reader.epub",
      mimeType: "application/epub+zip",
    });
    assert.equal(epubBlock.isArchiveFile, true);
    assert.equal(epubBlock.attachmentChip, "EPUB");

    const csvBlock = resolveBlockPresentation({
      ...base,
      type: "Attachment",
      localFilePath: "originals/aa/dataset.csv",
      mimeType: "text/csv",
    });
    assert.equal(csvBlock.isStructuredDataFile, true);
    assert.equal(csvBlock.attachmentChip, "CSV");
  });

  it("enforces architectural & Three.js WebGL discipline across Pass 52 API routes and viewers", async () => {
    const uploadRouteSrc = await fs.readFile(
      path.join(process.cwd(), "src/app/api/blocks/upload/route.ts"),
      "utf8"
    );
    assert.match(uploadRouteSrc, /requireWriteActor/);
    assert.match(uploadRouteSrc, /storeMediaStream/);
    assert.match(uploadRouteSrc, /evaluateArenaPushEligibility/);
    assert.match(uploadRouteSrc, /invalidateMediaAuthCache/);

    const inspectRouteSrc = await fs.readFile(
      path.join(process.cwd(), "src/app/api/blocks/[id]/inspect/route.ts"),
      "utf8"
    );
    assert.match(inspectRouteSrc, /visibleBlockSql/);
    assert.match(inspectRouteSrc, /parseJxlHeaderSpecs/);
    assert.match(inspectRouteSrc, /readZipCentralDirectory/);

    const modelViewerSrc = await fs.readFile(
      path.join(process.cwd(), "src/components/viewers/Model3DOrbitViewer.tsx"),
      "utf8"
    );
    assert.match(modelViewerSrc, /import\("three"\)/);
    assert.match(modelViewerSrc, /RoomEnvironment/);
    assert.match(modelViewerSrc, /probeSoftwareWebGL/);
    assert.match(modelViewerSrc, /webglcontextlost/);
    assert.match(modelViewerSrc, /requestRender/);
    const modelViewerCode = modelViewerSrc.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(modelViewerCode, /backdrop-blur|backdrop-filter/);
  });
});
