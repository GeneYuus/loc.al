import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import { resolveBlockPresentation } from "./block-media";
import { matchesIfNoneMatch } from "./media-access";
import { storeMediaBuffer } from "./storage";

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

// Minimal valid 2-frame animated 2x2 GIF89a (Netscape loop + two 100ms frames)
const TWO_FRAME_ANIMATED_GIF = Buffer.from(
  "47494638396102000200800000ff00000000ff21ff0b4e45545343415045322e300301000000" +
    "21f904040a0000002c00000000020002000002024c0100" +
    "21f904040a0000002c00000000020002000002024c01003b",
  "hex"
);

test("Pass 65: schema.ts and migrate.ts define blur_data_url on blocks and discovery_items", () => {
  const schema = readSrc("src/db/schema.ts");
  const migrate = readSrc("src/db/migrate.ts");

  const blocksStart = schema.indexOf("export const blocks = pgTable(");
  const connectionsStart = schema.indexOf("export const connections = pgTable(");
  const discoveryStart = schema.indexOf("export const discoveryItems = pgTable(");

  assert.ok(blocksStart >= 0 && connectionsStart > blocksStart);
  assert.ok(discoveryStart > connectionsStart);

  const blocksSection = schema.slice(blocksStart, connectionsStart);
  const discoverySection = schema.slice(discoveryStart);

  assert.match(blocksSection, /blurDataUrl:\s*text\("blur_data_url"\)/);
  assert.match(discoverySection, /blurDataUrl:\s*text\("blur_data_url"\)/);

  assert.match(
    migrate,
    /ALTER TABLE blocks ADD COLUMN IF NOT EXISTS blur_data_url text;/
  );
  assert.match(
    migrate,
    /ALTER TABLE discovery_items ADD COLUMN IF NOT EXISTS blur_data_url text;/
  );
});

test("Pass 65: storeMediaBuffer emits single-pass Sharp 24px WebP blurDataUrl for static images and frame-0 blurDataUrl for animated GIFs without flattening thumbFilePath", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-pass65-"));
  const prevMediaRoot = process.env.MEDIA_ROOT;
  process.env.MEDIA_ROOT = tmpDir;

  try {
    const pngBuffer = await sharp({
      create: {
        width: 96,
        height: 64,
        channels: 3,
        background: { r: 42, g: 120, b: 180 },
      },
    })
      .png()
      .toBuffer();

    const staticStored = await storeMediaBuffer(pngBuffer, {
      originalFilename: "specimen.png",
    });

    assert.ok(
      staticStored.blurDataUrl,
      "Static raster upload must emit blurDataUrl"
    );
    assert.match(
      staticStored.blurDataUrl,
      /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/
    );
    assert.ok(
      staticStored.thumbFilePath && staticStored.thumbFilePath.endsWith(".webp"),
      "Static raster upload must still emit a WebP thumbnail"
    );
    assert.equal(staticStored.width, 96);
    assert.equal(staticStored.height, 64);

    const gifStored = await storeMediaBuffer(TWO_FRAME_ANIMATED_GIF, {
      originalFilename: "loop.gif",
    });

    assert.equal(
      gifStored.thumbFilePath,
      null,
      "Animated GIF must keep thumbFilePath === null so it animates in grids"
    );
    assert.ok(
      gifStored.blurDataUrl,
      "Animated GIF must still emit a static frame-0 blurDataUrl"
    );
    assert.match(
      gifStored.blurDataUrl,
      /^data:image\/webp;base64,[A-Za-z0-9+/=]+$/
    );
  } finally {
    if (prevMediaRoot === undefined) {
      delete process.env.MEDIA_ROOT;
    } else {
      process.env.MEDIA_ROOT = prevMediaRoot;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Pass 65: resolveBlockPresentation prefers inline blurDataUrl and falls back to safe remote small/square image URLs", () => {
  const inlineBlur = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=";
  const baseBlock = {
    type: "Image" as const,
    descriptionMd: null,
    contentMd: null,
    sourceUrl: null,
    embedHtml: null,
    mimeType: "image/jpeg",
    linkedChannelId: null,
    linkedChannel: null,
  };

  const withInline = resolveBlockPresentation({
    ...baseBlock,
    title: "Mirrored specimen",
    localFilePath: "sha256/aa/abc.jpg",
    thumbFilePath: "thumbs/aa/abc.webp",
    blurDataUrl: inlineBlur,
    smallImageUrl: "https://images.are.na/small.jpg",
    squareImageUrl: "https://images.are.na/square.jpg",
  });
  assert.equal(withInline.lowResPreviewUrl, inlineBlur);

  const remoteFallbackDirect = resolveBlockPresentation({
    ...baseBlock,
    title: "Unmirrored remote block",
    localFilePath: "https://images.are.na/large.jpg",
    thumbFilePath: "https://images.are.na/medium.jpg",
    blurDataUrl: null,
    smallImageUrl: "https://images.are.na/small.jpg",
    squareImageUrl: "https://images.are.na/square.jpg",
  });
  assert.equal(
    remoteFallbackDirect.lowResPreviewUrl,
    "https://images.are.na/square.jpg"
  );

  const remoteFallbackSnapshot = resolveBlockPresentation({
    ...baseBlock,
    title: "Snapshot remote block",
    localFilePath: "https://images.are.na/large.jpg",
    thumbFilePath: "https://images.are.na/medium.jpg",
    blurDataUrl: null,
    arenaSnapshotJson: {
      image: {
        small: { src: "https://images.are.na/snap-small.jpg" },
      },
    },
  });
  assert.equal(
    remoteFallbackSnapshot.lowResPreviewUrl,
    "https://images.are.na/snap-small.jpg"
  );

  const sameAsPreview = resolveBlockPresentation({
    ...baseBlock,
    title: "Identical preview URL",
    localFilePath: "https://images.are.na/same.jpg",
    thumbFilePath: "https://images.are.na/same.jpg",
    blurDataUrl: null,
    smallImageUrl: "https://images.are.na/same.jpg",
    squareImageUrl: "https://images.are.na/same.jpg",
  });
  assert.equal(sameAsPreview.lowResPreviewUrl, null);
});

test("Pass 65: ProgressiveBlockImage enforces cached instant reveal, frosted blur-up, stationary opacity-only motion, and reduced-motion support", () => {
  const src = readSrc("src/components/ProgressiveBlockImage.tsx");

  assert.match(src, /img\.complete\s*&&\s*img\.naturalWidth\s*>\s*0/);
  assert.match(src, /useLayoutEffect/);
  assert.match(src, /blur-\[14px\]/);
  assert.match(src, /duration-\[180ms\]/);
  assert.match(src, /duration-\[220ms\]/);
  assert.match(src, /cubic-bezier\(0\.2,0,0,1\)/);
  assert.match(src, /motion-reduce:transition-none/);

  // Strictly stationary: no scale, translate, or pulse animations
  assert.doesNotMatch(src, /\bscale-\d|\bscale-\[/);
  assert.doesNotMatch(src, /\btranslate-[xy]-/);
  assert.doesNotMatch(src, /\banimate-pulse\b/);
});

test("Pass 65: Grids wire ProgressiveBlockImage and raise above-the-fold eager priority to 12", () => {
  const blockCard = readSrc("src/components/BlockCard.tsx");
  const homeWorkspace = readSrc("src/components/HomeWorkspace.tsx");
  const discoveryFeed = readSrc("src/components/DiscoveryFeedPanel.tsx");
  const channelWorkspace = readSrc("src/components/ChannelWorkspace.tsx");

  assert.match(blockCard, /<ProgressiveBlockImage\b/);
  assert.match(homeWorkspace, /<ProgressiveBlockImage\b/);
  assert.match(discoveryFeed, /<ProgressiveBlockImage\b/);

  assert.match(channelWorkspace, /priority=\{idx < 12\}/);
  assert.match(discoveryFeed, /priority=\{entryIdx < 12\}/);
  assert.match(homeWorkspace, /priority=\{groupStartIndex \+ blockIdx < 12\}/);
  assert.match(homeWorkspace, /priority=\{groupStartIndex \+ blockIndex < 12\}/);
});

test("Pass 65: matchesIfNoneMatch supports RFC 9110 weak comparison, comma lists, and wildcard", () => {
  const etag = '"abc123def456"';

  assert.equal(matchesIfNoneMatch(etag, etag), true);
  assert.equal(matchesIfNoneMatch(`W/${etag}`, etag), true);
  assert.equal(matchesIfNoneMatch(`"other", W/${etag}, "third"`, etag), true);
  assert.equal(matchesIfNoneMatch("*", etag), true);
  assert.equal(matchesIfNoneMatch('"other", "mismatch"', etag), false);
  assert.equal(matchesIfNoneMatch(null, etag), false);
  assert.equal(matchesIfNoneMatch("", etag), false);
});
