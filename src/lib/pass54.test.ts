import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  extractAttachmentUrlFromSnapshot,
  extractFallbackMediaUrlsFromSnapshot,
} from "./arena-bridge-parser";
import { resolveBlockPresentation } from "./block-media";
import { cacheDiscoveryThumbnailBuffer } from "./cache-budget";
import {
  buildMediaResponseHeaders,
  evaluateMediaAccessPolicy,
  sniffSafeInlineMimeFromHeader,
} from "./media-access";
import { detectAllowedFileType } from "./storage";

const REPO_ROOT = process.cwd();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

// Valid 1x1 GIF89a (animated-capable)
const SAMPLE_GIF_BUFFER = Buffer.from(
  "47494638396101000100800000ffffff00000021f90401000000002c00000000010001000002024401003b",
  "hex"
);

// Valid 1x1 transparent PNG
const SAMPLE_PNG_BUFFER = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex"
);

// Minimal JPEG header bytes
const SAMPLE_JPEG_HEADER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);

// Minimal PDF header bytes
const SAMPLE_PDF_HEADER = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n", "utf8");

describe("Pass 54 — Explore media serving, GIF preservation, CDN auto-heal & Lightbox viewers", () => {
  it("authorizes referenced discovery-cache media while failing closed on unreferenced keys", () => {
    const unreferenced = evaluateMediaAccessPolicy([], null);
    assert.equal(unreferenced.allowed, false);
    assert.equal(unreferenced.isPrivateOnly, true);

    const discoveryRef = evaluateMediaAccessPolicy([], null, {
      isDiscoveryCache: true,
    });
    assert.equal(discoveryRef.allowed, true);
    assert.equal(discoveryRef.isPrivateOnly, false);

    const avatarRef = evaluateMediaAccessPolicy([], null, {
      isUserAvatar: true,
    });
    assert.equal(avatarRef.allowed, true);
    assert.equal(avatarRef.isPrivateOnly, false);
  });

  it("sniffs safe inline raster/PDF/media headers and refuses HTML, SVG, and native binaries", () => {
    assert.equal(sniffSafeInlineMimeFromHeader(SAMPLE_PNG_BUFFER), "image/png");
    assert.equal(sniffSafeInlineMimeFromHeader(SAMPLE_JPEG_HEADER), "image/jpeg");
    assert.equal(sniffSafeInlineMimeFromHeader(SAMPLE_GIF_BUFFER), "image/gif");
    assert.equal(sniffSafeInlineMimeFromHeader(SAMPLE_PDF_HEADER), "application/pdf");

    const mp4Header = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
    ]);
    assert.equal(sniffSafeInlineMimeFromHeader(mp4Header), "video/mp4");

    const avifHeader = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66,
    ]);
    assert.equal(sniffSafeInlineMimeFromHeader(avifHeader), "image/avif");

    // Must never sniff active web scripts or executables as safe inline MIME
    assert.equal(
      sniffSafeInlineMimeFromHeader(Buffer.from("<!doctype html><script>alert(1)</script>")),
      null
    );
    assert.equal(
      sniffSafeInlineMimeFromHeader(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
      null
    );
    assert.equal(
      sniffSafeInlineMimeFromHeader(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00])),
      null
    );
    assert.equal(
      sniffSafeInlineMimeFromHeader(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00])),
      null
    );
  });

  it("serves extensionless or .bin raster/PDF files inline when safely sniffed, while sandboxing SVG/HTML/unknown", () => {
    const binJpeg = buildMediaResponseHeaders({
      ext: ".bin",
      contentType: "image/jpeg",
      etag: '"test-1"',
      isPrivateOnly: false,
    });
    assert.equal(binJpeg["Content-Disposition"], "inline");
    assert.equal(binJpeg["Content-Type"], "image/jpeg");
    assert.equal(binJpeg["Content-Security-Policy"], undefined);

    const binPdf = buildMediaResponseHeaders({
      ext: ".bin",
      contentType: "application/pdf",
      etag: '"test-2"',
      isPrivateOnly: false,
    });
    assert.equal(binPdf["Content-Disposition"], "inline");
    assert.equal(binPdf["Content-Type"], "application/pdf");
    assert.match(binPdf["Content-Security-Policy"] ?? "", /object-src 'self'/);
    assert.doesNotMatch(binPdf["Content-Security-Policy"] ?? "", /sandbox/);

    const unknownBin = buildMediaResponseHeaders({
      ext: ".bin",
      contentType: "application/octet-stream",
      etag: '"test-3"',
      isPrivateOnly: false,
    });
    assert.equal(unknownBin["Content-Disposition"], "attachment");
    assert.match(unknownBin["Content-Security-Policy"] ?? "", /sandbox/);

    const svgHeaders = buildMediaResponseHeaders({
      ext: ".svg",
      contentType: "image/svg+xml",
      etag: '"test-4"',
      isPrivateOnly: false,
    });
    assert.equal(svgHeaders["Content-Disposition"], "inline");
    assert.match(svgHeaders["Content-Security-Policy"] ?? "", /sandbox/);
  });

  it("accepts genuine magic-byte images/PDFs from noisy URLs while still blocking executables and .jar/.apk ZIPs", () => {
    const phpJpeg = detectAllowedFileType(SAMPLE_JPEG_HEADER, "image.php");
    assert.equal(phpJpeg?.mimeType, "image/jpeg");
    assert.equal(phpJpeg?.extension, "jpg");

    const htmlPng = detectAllowedFileType(SAMPLE_PNG_BUFFER, "proxy.html");
    assert.equal(htmlPng?.mimeType, "image/png");
    assert.equal(htmlPng?.extension, "png");

    const aspxPdf = detectAllowedFileType(SAMPLE_PDF_HEADER, "download.aspx");
    assert.equal(aspxPdf?.mimeType, "application/pdf");
    assert.equal(aspxPdf?.extension, "pdf");

    // Executable ZIP containers (.jar/.apk/.war) MUST remain blocked
    const zipHeader = Buffer.from([
      0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00,
    ]);
    assert.throws(
      () => detectAllowedFileType(zipHeader, "applet.jar"),
      /Unsupported file type/i
    );
    assert.throws(
      () => detectAllowedFileType(zipHeader, "installer.apk"),
      /Unsupported file type/i
    );

    // Raw HTML/PHP/JS scripts and PE executables MUST remain blocked
    assert.throws(
      () => detectAllowedFileType(Buffer.from("<?php system($_GET['x']); ?>"), "shell.php"),
      /Unsupported file type/i
    );
    assert.throws(
      () => detectAllowedFileType(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]), "photo.jpg"),
      /Unsupported file type/i
    );
  });

  it("preserves animated GIFs verbatim in discovery-cache while optimizing static PNGs to WebP", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-pass54-"));
    try {
      const gifRes = await cacheDiscoveryThumbnailBuffer(SAMPLE_GIF_BUFFER, tmpRoot);
      assert.ok(gifRes, "expected cached GIF result");
      assert.ok(gifRes.thumbPath.startsWith("discovery-cache/"));
      assert.ok(gifRes.thumbPath.endsWith(".gif"), `expected .gif, got ${gifRes.thumbPath}`);
      const storedGif = fs.readFileSync(path.join(tmpRoot, gifRes.thumbPath));
      assert.equal(storedGif.equals(SAMPLE_GIF_BUFFER), true);

      const pngRes = await cacheDiscoveryThumbnailBuffer(SAMPLE_PNG_BUFFER, tmpRoot);
      assert.ok(pngRes, "expected cached PNG result");
      assert.ok(pngRes.thumbPath.startsWith("discovery-cache/"));
      assert.ok(pngRes.thumbPath.endsWith(".webp"), `expected .webp, got ${pngRes.thumbPath}`);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("extracts ordered safe fallback CDN URLs and attachment URLs from Are.na snapshots", () => {
    const v3Snapshot = {
      image: {
        src: "https://d2w9rnfcy7mm78.cloudfront.net/12345/original.jpg",
        large: { src: "https://d2w9rnfcy7mm78.cloudfront.net/12345/large.jpg" },
        medium: { src: "https://d2w9rnfcy7mm78.cloudfront.net/12345/medium.jpg" },
        small: { src: "javascript:alert(1)" },
        square: { src: "https://d2w9rnfcy7mm78.cloudfront.net/12345/square.jpg" },
      },
      attachment: {
        url: "https://arena-attachments.s3.amazonaws.com/12345/book.epub",
      },
    };

    const urls = extractFallbackMediaUrlsFromSnapshot(v3Snapshot);
    assert.deepEqual(urls, [
      "https://d2w9rnfcy7mm78.cloudfront.net/12345/original.jpg",
      "https://d2w9rnfcy7mm78.cloudfront.net/12345/large.jpg",
      "https://d2w9rnfcy7mm78.cloudfront.net/12345/medium.jpg",
      "https://d2w9rnfcy7mm78.cloudfront.net/12345/square.jpg",
    ]);
    assert.equal(
      extractAttachmentUrlFromSnapshot(v3Snapshot),
      "https://arena-attachments.s3.amazonaws.com/12345/book.epub"
    );

    const v2Snapshot = {
      image: {
        original: { url: "https://d2w9rnfcy7mm78.cloudfront.net/99/orig.gif" },
        display: { url: "https://d2w9rnfcy7mm78.cloudfront.net/99/disp.jpg" },
      },
    };
    assert.deepEqual(extractFallbackMediaUrlsFromSnapshot(v2Snapshot), [
      "https://d2w9rnfcy7mm78.cloudfront.net/99/orig.gif",
      "https://d2w9rnfcy7mm78.cloudfront.net/99/disp.jpg",
    ]);
  });

  it("classifies extensionless Are.na images and title-hinted PDFs/EPUBs accurately", () => {
    const extensionlessImg = resolveBlockPresentation({
      type: "Image",
      title: "Untitled photograph",
      descriptionMd: null,
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      localFilePath: "https://d2w9rnfcy7mm78.cloudfront.net/445566/photo",
      thumbFilePath: null,
      mimeType: null,
      linkedChannelId: null,
      linkedChannel: null,
    });
    assert.equal(extensionlessImg.effectiveType, "Image");
    assert.equal(
      extensionlessImg.lightboxImageUrl,
      "https://d2w9rnfcy7mm78.cloudfront.net/445566/photo"
    );

    const titleHintedPdf = resolveBlockPresentation({
      type: "Attachment",
      title: "Architecture_Monograph.pdf",
      descriptionMd: null,
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      localFilePath: "https://arena-attachments.s3.amazonaws.com/99/download",
      thumbFilePath: "discovery-cache/pdf-cover.webp",
      mimeType: "application/octet-stream",
      linkedChannelId: null,
      linkedChannel: null,
    });
    assert.equal(titleHintedPdf.isPdfFile, true);
    assert.equal(titleHintedPdf.attachmentChip, "PDF");

    const titleHintedEpub = resolveBlockPresentation({
      type: "Attachment",
      title: "Ways_of_Seeing.epub",
      descriptionMd: null,
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      localFilePath: "https://arena-attachments.s3.amazonaws.com/99/ebook",
      thumbFilePath: "discovery-cache/epub-cover.webp",
      mimeType: null,
      linkedChannelId: null,
      linkedChannel: null,
    });
    assert.equal(titleHintedEpub.isArchiveFile, true);
    assert.equal(titleHintedEpub.attachmentChip, "EPUB");

    const psdMaster = resolveBlockPresentation({
      type: "Image",
      title: "poster.psd",
      descriptionMd: null,
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      localFilePath: "ab/cd/poster.psd",
      thumbFilePath: "ab/cd/poster.thumb.webp",
      mimeType: "image/vnd.adobe.photoshop",
      linkedChannelId: null,
      linkedChannel: null,
    });
    assert.equal(psdMaster.attachmentChip, "PSD");
    assert.equal(psdMaster.lightboxImageUrl, "/api/media/ab/cd/poster.thumb.webp");
  });

  it("enforces production discovery-cache auth, CSRF on /api/media/heal, honest Lightbox errors, and cover fallbacks", () => {
    const mediaRouteSrc = readRepoFile("src/app/api/media/[...key]/route.ts");
    assert.match(mediaRouteSrc, /discoveryItems/);
    assert.match(mediaRouteSrc, /cachedAssetPath/);
    assert.match(mediaRouteSrc, /sniffSafeInlineMimeFromHeader/);

    const healRouteSrc = readRepoFile("src/app/api/media/heal/route.ts");
    assert.match(healRouteSrc, /isAllowedCookieOrigin/);
    assert.match(healRouteSrc, /healVaultBlockMedia/);
    assert.match(healRouteSrc, /healDiscoveryItemMedia/);

    const zoomStageSrc = readRepoFile("src/components/viewers/ZoomPanImageStage.tsx");
    assert.match(zoomStageSrc, /isNonBrowserNativeImageFormat/);
    assert.match(zoomStageSrc, /Fetching image from Are\.na/);
    assert.match(zoomStageSrc, /Image could not be loaded right now/);
    assert.match(zoomStageSrc, /onRequestHeal/);

    const pdfViewerSrc = readRepoFile("src/components/viewers/InlinePdfViewer.tsx");
    assert.match(pdfViewerSrc, /coverImageUrl/);
    assert.match(pdfViewerSrc, /Cover/);

    const archiveViewerSrc = readRepoFile("src/components/viewers/ArchiveTreeViewer.tsx");
    assert.match(archiveViewerSrc, /coverImageUrl/);
    assert.match(archiveViewerSrc, /isEpub/);

    const lightboxSrc = readRepoFile("src/components/BlockLightbox.tsx");
    assert.match(lightboxSrc, /\/api\/media\/heal/);
    assert.match(lightboxSrc, /resolveBlockPresentation/);
  });
});
