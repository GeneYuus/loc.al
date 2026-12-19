import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { Block as ArenaBlock } from "@aredotna/sdk";
import { normalizeRemoteBlock } from "./arena-bridge-core";
import {
  detectCanonicalMediaFromUrl,
  inferCanonicalBlockClassification,
  isAllowedEmbedUrl,
  resolveBlockPresentation,
} from "./block-media";
import { BLOCK_REPAIR_VERSION } from "./block-repair";
import { buildMediaResponseHeaders } from "./media-access";
import { scrapeUrl } from "./scraper";
import {
  detectAllowedFileType,
  isAnimatedWebpBuffer,
  storeMediaBuffer,
} from "./storage";

const REPO_ROOT = process.cwd();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

// Minimal valid 1x1 GIF89a (animated-capable format)
const SAMPLE_GIF_BUFFER = Buffer.from(
  "47494638396101000100800000ffffff00000021f90401000000002c00000000010001000002024401003b",
  "hex"
);

// Minimal synthetic animated WebP header (RIFF....WEBPVP8X....ANIM)
function makeAnimatedWebpHeader(): Buffer {
  const buf = Buffer.alloc(40, 0);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(32, 4);
  buf.write("WEBP", 8, "ascii");
  buf.write("VP8X", 12, "ascii");
  buf.writeUInt32LE(10, 16);
  buf[20] = 0x02; // animation flag bit
  buf.write("ANIM", 30, "ascii");
  return buf;
}

describe("Pass 51 — Non-executable media storage, GIF animation & hardened serving", () => {
  it("blocks native executables, scripts, and raw HTML while allowing obscure non-executable files verbatim", () => {
    // Blocked native binaries
    const peExe = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
    const elfBin = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
    const machoBin = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01]);
    const wasmBin = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const shebang = Buffer.from("#!/bin/sh\necho hi\n", "utf8");
    const rawHtml = Buffer.from("<!doctype html><html><body>x</body></html>", "utf8");

    assert.throws(() => detectAllowedFileType(peExe, "tool.bin"), /Unsupported file type/i);
    assert.throws(() => detectAllowedFileType(elfBin, "linux-app"), /Unsupported file type/i);
    assert.throws(() => detectAllowedFileType(machoBin, "mac-app"), /Unsupported file type/i);
    assert.throws(() => detectAllowedFileType(wasmBin, "module.wasm"), /Unsupported file type/i);
    assert.throws(() => detectAllowedFileType(shebang, "notes.txt"), /Unsupported file type/i);
    assert.throws(() => detectAllowedFileType(rawHtml, "index.html"), /Unsupported file type/i);

    // Blocked executable/script extensions even with benign content
    const benignBytes = Buffer.from("hello world", "utf8");
    for (const badName of ["run.exe", "script.sh", "payload.js", "page.html", "shell.php", "cmd.bat"]) {
      assert.throws(
        () => detectAllowedFileType(benignBytes, badName),
        /Unsupported file type/i,
        `expected ${badName} to be rejected`
      );
    }

    // Allowed obscure non-executable formats
    const psdBuf = Buffer.concat([Buffer.from("8BPS"), Buffer.alloc(16, 0)]);
    const psd = detectAllowedFileType(psdBuf, "poster.psd");
    assert.equal(psd?.mimeType, "image/vnd.adobe.photoshop");
    assert.equal(psd?.extension, "psd");

    const tiffBuf = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const tiff = detectAllowedFileType(tiffBuf, "scan.tiff");
    assert.equal(tiff?.mimeType, "image/tiff");
    assert.equal(tiff?.extension, "tiff");

    const woff2Buf = Buffer.concat([Buffer.from("wOF2"), Buffer.alloc(16, 0)]);
    const woff2 = detectAllowedFileType(woff2Buf, "grotesk.woff2");
    assert.equal(woff2?.mimeType, "font/woff2");
    assert.equal(woff2?.extension, "woff2");

    const glbBuf = Buffer.concat([Buffer.from("glTF"), Buffer.alloc(16, 0)]);
    const glb = detectAllowedFileType(glbBuf, "sculpture.glb");
    assert.equal(glb?.mimeType, "model/gltf-binary");
    assert.equal(glb?.extension, "glb");

    const zipBuf = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00]);
    assert.equal(detectAllowedFileType(zipBuf, "book.epub")?.mimeType, "application/epub+zip");
    assert.equal(detectAllowedFileType(zipBuf, "archive.zip")?.mimeType, "application/zip");

    const jsonBuf = Buffer.from('{"hello":"world"}', "utf8");
    assert.equal(detectAllowedFileType(jsonBuf, "tokens.json")?.mimeType, "application/json");

    // Unknown non-executable custom binary format falls back to application/octet-stream verbatim
    const customBuf = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
    const custom = detectAllowedFileType(customBuf, "patch.syx");
    assert.equal(custom?.mimeType, "application/octet-stream");
    assert.equal(custom?.extension, "syx");
  });

  it("detects animated WebP headers and stores animated GIFs with thumbFilePath === null while preserving bytes verbatim", async () => {
    assert.equal(isAnimatedWebpBuffer(makeAnimatedWebpHeader()), true);
    assert.equal(isAnimatedWebpBuffer(SAMPLE_GIF_BUFFER), false);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-pass51-"));
    const prevMediaRoot = process.env.MEDIA_ROOT;
    process.env.MEDIA_ROOT = tmpRoot;
    try {
      const storedGif = await storeMediaBuffer(SAMPLE_GIF_BUFFER, {
        originalFilename: "loop.gif",
      });
      assert.equal(storedGif.mimeType, "image/gif");
      assert.equal(storedGif.thumbFilePath, null);
      assert.equal(storedGif.width, 1);
      assert.equal(storedGif.height, 1);
      assert.ok(storedGif.localFilePath.endsWith(".gif"));

      const savedBytes = fs.readFileSync(path.join(tmpRoot, storedGif.localFilePath));
      assert.deepEqual(savedBytes, SAMPLE_GIF_BUFFER);

      const customBytes = Buffer.from([0x38, 0x42, 0x50, 0x53, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]);
      const storedPsd = await storeMediaBuffer(customBytes, {
        originalFilename: "layered-study.psd",
      });
      assert.equal(storedPsd.mimeType, "image/vnd.adobe.photoshop");
      assert.equal(storedPsd.thumbFilePath, null);
      assert.deepEqual(
        fs.readFileSync(path.join(tmpRoot, storedPsd.localFilePath)),
        customBytes
      );
    } finally {
      if (prevMediaRoot === undefined) {
        delete process.env.MEDIA_ROOT;
      } else {
        process.env.MEDIA_ROOT = prevMediaRoot;
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("serves non-inline obscure files with Content-Disposition: attachment and sandbox CSP", () => {
    const gifHeaders = buildMediaResponseHeaders({
      contentType: "image/gif",
      etag: '"etag-gif"',
      ext: ".gif",
      isPrivateOnly: false,
    });
    assert.equal(gifHeaders["Content-Disposition"], "inline");
    assert.equal(gifHeaders["X-Content-Type-Options"], "nosniff");

    const psdHeaders = buildMediaResponseHeaders({
      contentType: "image/vnd.adobe.photoshop",
      etag: '"etag-psd"',
      ext: ".psd",
      isPrivateOnly: false,
    });
    assert.equal(psdHeaders["Content-Disposition"], "attachment");
    assert.equal(psdHeaders["Content-Security-Policy"], "default-src 'none'; sandbox");
    assert.equal(psdHeaders["X-Content-Type-Options"], "nosniff");

    const zipHeaders = buildMediaResponseHeaders({
      contentType: "application/zip",
      etag: '"etag-zip"',
      ext: ".zip",
      isPrivateOnly: false,
    });
    assert.equal(zipHeaders["Content-Disposition"], "attachment");
    assert.equal(zipHeaders["Content-Security-Policy"], "default-src 'none'; sandbox");
  });
});

describe("Pass 51 — Are.na media fidelity, GIF presentation, scraping & embed allowlist", () => {
  it("normalizes Are.na GIF Image blocks using image.src (not static large.src) and preserves Attachment URLs", () => {
    const remoteGif = {
      id: 91001,
      type: "Image",
      title: "Spinning Loop",
      description: null,
      source: null,
      image: {
        src: "https://images.are.na/eyJ/original-loop.gif",
        content_type: "image/gif",
        filename: "original-loop.gif",
        alt_text: "Loop",
        large: { src: "https://images.are.na/eyJ/static-large.jpg" },
        medium: { src: "https://images.are.na/eyJ/static-medium.jpg" },
        square: { src: "https://images.are.na/eyJ/static-square.jpg" },
      },
      user: { id: 1, name: "Curator", slug: "curator" },
      state: "Available",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
    } as unknown as ArenaBlock;

    const normalizedGif = normalizeRemoteBlock(remoteGif);
    assert.equal(normalizedGif.type, "Image");
    assert.equal(
      normalizedGif.previewImageUrl,
      "https://images.are.na/eyJ/original-loop.gif"
    );
    assert.equal(
      normalizedGif.thumbnailUrl,
      "https://images.are.na/eyJ/original-loop.gif"
    );
    assert.equal(normalizedGif.imageContentType, "image/gif");

    const remoteAttachment = {
      id: 91002,
      type: "Attachment",
      title: "Specimen.epub",
      description: null,
      source: null,
      attachment: {
        url: "https://attachments.are.na/12345/specimen.epub",
        filename: "Specimen.epub",
        content_type: "application/epub+zip",
        file_size: 450_000,
      },
      image: {
        large: { src: "https://images.are.na/cover-preview.jpg" },
      },
      user: { id: 1, name: "Curator", slug: "curator" },
      state: "Available",
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-02T00:00:00.000Z",
    } as unknown as ArenaBlock;

    const normalizedAtt = normalizeRemoteBlock(remoteAttachment);
    assert.equal(normalizedAtt.type, "Attachment");
    assert.equal(
      normalizedAtt.attachmentUrl,
      "https://attachments.are.na/12345/specimen.epub"
    );
    assert.equal(normalizedAtt.attachmentContentType, "application/epub+zip");
  });

  it("resolveBlockPresentation prefers original .gif over legacy static .webp thumbnails and emits crisp obscure chips", () => {
    const gifPresentation = resolveBlockPresentation({
      type: "Image",
      title: "Kinetic Grid",
      descriptionMd: null,
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      localFilePath: "2026/05/abc123.gif",
      thumbFilePath: "2026/05/thumbs/abc123.webp",
      mimeType: "image/gif",
      linkedChannelId: null,
      linkedChannel: null,
    });
    assert.equal(gifPresentation.isAnimatedImage, true);
    assert.equal(gifPresentation.previewImageUrl, "/api/media/2026/05/abc123.gif");
    assert.equal(gifPresentation.attachmentChip, "GIF");

    const psdPresentation = resolveBlockPresentation({
      type: "Attachment",
      title: "Poster.psd",
      descriptionMd: null,
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      localFilePath: "2026/12/poster.psd",
      thumbFilePath: null,
      mimeType: "image/vnd.adobe.photoshop",
      linkedChannelId: null,
      linkedChannel: null,
    });
    assert.equal(psdPresentation.previewImageUrl, null);
    assert.equal(psdPresentation.attachmentChip, "PSD");

    const epubPresentation = resolveBlockPresentation({
      type: "Attachment",
      title: "Catalogue.epub",
      descriptionMd: null,
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      localFilePath: "2026/12/catalogue.epub",
      thumbFilePath: null,
      mimeType: "application/epub+zip",
      linkedChannelId: null,
      linkedChannel: null,
    });
    assert.equal(epubPresentation.attachmentChip, "EPUB");

    const glbPresentation = resolveBlockPresentation({
      type: "Attachment",
      title: "Bust.glb",
      descriptionMd: null,
      contentMd: null,
      sourceUrl: null,
      embedHtml: null,
      localFilePath: "2026/12/bust.glb",
      thumbFilePath: null,
      mimeType: "model/gltf-binary",
      linkedChannelId: null,
      linkedChannel: null,
    });
    assert.equal(glbPresentation.attachmentChip, "3D");
  });

  it("recovers missing media URLs from arenaSnapshotJson and advances BLOCK_REPAIR_VERSION to >= 2", () => {
    assert.ok(BLOCK_REPAIR_VERSION >= 2);

    const recovered = inferCanonicalBlockClassification({
      type: "Text",
      title: "Recovered GIF",
      localFilePath: null,
      thumbFilePath: null,
      mimeType: null,
      arenaSnapshotJson: {
        type: "Image",
        image: {
          src: "https://images.are.na/recovered.gif",
          content_type: "image/gif",
        },
      },
    });
    assert.equal(recovered.type, "Image");
    assert.equal(recovered.recoveredLocalFilePath, "https://images.are.na/recovered.gif");
    assert.equal(recovered.recoveredMimeType, "image/gif");
    assert.equal(recovered.recoveredThumbFilePath, null);
  });

  it("supports expanded embed allowlist hosts while rejecting non-HTTPS and untrusted hosts", () => {
    assert.ok(isAllowedEmbedUrl("https://giphy.com/embed/3oEjI6SIIHBdRxXI40"));
    assert.ok(isAllowedEmbedUrl("https://streamable.com/e/abc123"));
    assert.ok(isAllowedEmbedUrl("https://sketchfab.com/models/abcdef1234567890abcdef12/embed"));
    assert.ok(isAllowedEmbedUrl("https://www.figma.com/embed?embed_host=share&url=https://www.figma.com/file/abc"));
    assert.ok(isAllowedEmbedUrl("https://www.dailymotion.com/embed/video/x8abc12"));

    assert.equal(isAllowedEmbedUrl("http://giphy.com/embed/abc"), null);
    assert.equal(isAllowedEmbedUrl("https://giphy.com/gifs/not-embed"), null);
    assert.equal(isAllowedEmbedUrl("https://evil.example.com/embed/123"), null);

    const giphyHint = detectCanonicalMediaFromUrl(
      "https://giphy.com/gifs/cool-loop-3oEjI6SIIHBdRxXI40",
      "Cool GIF"
    );
    assert.equal(giphyHint?.kind, "embed");
    assert.equal(giphyHint?.providerName, "Giphy");
  });

  it("scrapeUrl stores direct GIF URLs as Image and direct archive URLs as Attachment without HTML parsing", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-scrape51-"));
    const prevMediaRoot = process.env.MEDIA_ROOT;
    process.env.MEDIA_ROOT = tmpRoot;
    const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
    try {
      const gifResult = await scrapeUrl("https://cdn.example.com/motion.gif", {
        lookupFn: publicDns,
        fetchImpl: (async () =>
          new Response(SAMPLE_GIF_BUFFER, {
            status: 200,
            headers: { "content-type": "image/gif" },
          })) as unknown as typeof fetch,
      });
      assert.equal(gifResult.blockType, "Image");
      assert.equal(gifResult.mimeType, "image/gif");
      assert.equal(gifResult.thumbFilePath, null);
      assert.ok(gifResult.localFilePath?.endsWith(".gif"));

      const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00]);
      const zipResult = await scrapeUrl("https://cdn.example.com/archive.zip", {
        lookupFn: publicDns,
        fetchImpl: (async () =>
          new Response(zipBytes, {
            status: 200,
            headers: { "content-type": "application/zip" },
          })) as unknown as typeof fetch,
      });
      assert.equal(zipResult.blockType, "Attachment");
      assert.equal(zipResult.mimeType, "application/zip");
      assert.equal(zipResult.excerptMd, null);
      assert.ok(zipResult.localFilePath?.endsWith(".zip"));
    } finally {
      if (prevMediaRoot === undefined) {
        delete process.env.MEDIA_ROOT;
      } else {
        process.env.MEDIA_ROOT = prevMediaRoot;
      }
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("Pass 51 — Visual & design cohesion across workspaces, cards, and glass chrome", () => {
  it("HomeWorkspace and ArenaHubWorkspace use resolveBlockPresentation and borderless stages", () => {
    const home = readRepoFile("src/components/HomeWorkspace.tsx");
    const hub = readRepoFile("src/components/ArenaHubWorkspace.tsx");

    assert.match(home, /resolveBlockPresentation/);
    assert.match(hub, /resolveBlockPresentation/);
    assert.match(hub, /arena-block-stage/);
    assert.doesNotMatch(
      hub,
      /flex h-10 w-10 items-center justify-center rounded-full border border-arena-bg/,
      "ArenaHubWorkspace RemoteBlockTile must use unified micro-chips rather than oversized play circles"
    );
  });

  it("SearchWorkspace, FollowingWorkspace, and ArenaHubWorkspace align to seamless open-canvas headers", () => {
    const search = readRepoFile("src/components/SearchWorkspace.tsx");
    const following = readRepoFile("src/components/FollowingWorkspace.tsx");
    const hub = readRepoFile("src/components/ArenaHubWorkspace.tsx");

    assert.doesNotMatch(search, /<section className="border-b border-arena-border/);
    assert.doesNotMatch(following, /<header className="border-b border-arena-border/);
    assert.doesNotMatch(hub, /<header className="flex flex-col justify-between gap-4 border-b border-arena-border/);
  });

  it("frosted-glass modals and popovers align internal dividers to var(--arena-glass-border)", () => {
    for (const rel of [
      "src/components/AddBlockModal.tsx",
      "src/components/NewChannelModal.tsx",
      "src/components/ArenaConnectModal.tsx",
      "src/components/ConnectPopover.tsx",
      "src/components/BridgeConnectPopover.tsx",
    ]) {
      const content = readRepoFile(rel);
      assert.match(
        content,
        /border-\[var\(--arena-glass-border\)\]/,
        `${rel} should use glass hairline borders inside frosted-glass shells`
      );
    }
  });
});
