import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  decodeImageElement,
  getDecodedImageCacheSize,
  hasDecodedImage,
  markDecodedImage,
  MAX_DECODED_IMAGE_CACHE,
  resetDecodedImageCacheForTests,
} from "./image-decode-cache";

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

test("Pass 70: image-decode-cache tracks decoded URLs with bounded LRU eviction", () => {
  resetDecodedImageCacheForTests();
  assert.equal(getDecodedImageCacheSize(), 0);
  assert.equal(hasDecodedImage(null), false);
  assert.equal(hasDecodedImage(""), false);

  markDecodedImage("https://cdn.example.com/a.webp");
  assert.equal(hasDecodedImage("https://cdn.example.com/a.webp"), true);
  assert.equal(getDecodedImageCacheSize(), 1);

  // Fill beyond MAX_DECODED_IMAGE_CACHE and verify oldest entry is evicted
  for (let i = 0; i < MAX_DECODED_IMAGE_CACHE + 25; i++) {
    markDecodedImage(`https://cdn.example.com/img-${i}.webp`);
  }
  assert.equal(getDecodedImageCacheSize(), MAX_DECODED_IMAGE_CACHE);
  assert.equal(hasDecodedImage("https://cdn.example.com/a.webp"), false);
  assert.equal(
    hasDecodedImage(
      `https://cdn.example.com/img-${MAX_DECODED_IMAGE_CACHE + 24}.webp`
    ),
    true
  );

  resetDecodedImageCacheForTests();
});

test("Pass 70: decodeImageElement awaits img.decode() and degrades cleanly on rejection or missing decode()", async () => {
  resetDecodedImageCacheForTests();

  let decodeCalled = false;
  const goodImg = {
    decode: async () => {
      decodeCalled = true;
    },
  } as unknown as HTMLImageElement;

  await decodeImageElement(goodImg, "https://cdn.example.com/good.webp");
  assert.equal(decodeCalled, true);
  assert.equal(hasDecodedImage("https://cdn.example.com/good.webp"), true);

  // Rejected decode() must never stall reveal or throw
  const rejectingImg = {
    decode: async () => {
      throw new Error("corrupt frame");
    },
  } as unknown as HTMLImageElement;

  await decodeImageElement(rejectingImg, "https://cdn.example.com/reject.webp");
  assert.equal(hasDecodedImage("https://cdn.example.com/reject.webp"), true);

  // Image element without decode() resolves cleanly
  const legacyImg = {} as unknown as HTMLImageElement;
  await decodeImageElement(legacyImg, "https://cdn.example.com/legacy.webp");
  assert.equal(hasDecodedImage("https://cdn.example.com/legacy.webp"), true);

  resetDecodedImageCacheForTests();
});

test("Pass 70: ProgressiveBlockImage uses shared decode cache, awaits decode(), supports cover fit & crisp preview mode", () => {
  const src = readSrc("src/components/ProgressiveBlockImage.tsx");

  assert.match(src, /from "@\/lib\/image-decode-cache"/);
  assert.match(src, /decodeImageElement\(/);
  assert.match(src, /objectFit\?:\s*"contain"\s*\|\s*"cover"/);
  assert.match(src, /blurPreview\?:\s*boolean/);
  assert.match(src, /duration-\[240ms\]/);
  assert.match(src, /duration-\[260ms\]/);
  assert.match(src, /duration-\[160ms\]/);
  assert.match(src, /motion-reduce:transition-none/);

  // Strictly stationary: no scale, translate, or animate-pulse
  assert.doesNotMatch(src, /\bscale-\d|\bscale-\[/);
  assert.doesNotMatch(src, /\btranslate-[xy]-/);
  assert.doesNotMatch(src, /\banimate-pulse\b/);
});

test("Pass 70: ZoomPanImageStage & BlockLightbox show cached preview instantly and cross-fade to decoded HD", () => {
  const stage = readSrc("src/components/viewers/ZoomPanImageStage.tsx");
  const lightbox = readSrc("src/components/BlockLightbox.tsx");

  // ZoomPanImageStage contract
  assert.match(stage, /previewSrc\?:\s*string\s*\|\s*null/);
  assert.match(stage, /blurSrc\?:\s*string\s*\|\s*null/);
  assert.match(stage, /decodeImageElement\(/);
  assert.match(stage, /hasDecodedImage\(/);
  assert.match(stage, /useLayoutEffect/);
  assert.match(stage, /duration-\[240ms\]/);
  assert.match(stage, /duration-\[260ms\]/);
  assert.match(stage, /motion-reduce:transition-none/);
  assert.match(stage, /width=\{!isZoomed && effectiveWidth/);
  assert.match(stage, /height=\{!isZoomed && effectiveHeight/);

  // BlockLightbox passes previewSrc and blurSrc to all 3 ZoomPanImageStage usages + Link hero uses ProgressiveBlockImage
  const previewSrcMatches = lightbox.match(/previewSrc=\{previewImageUrl\}/g) ?? [];
  assert.equal(previewSrcMatches.length, 3);
  assert.match(lightbox, /<ProgressiveBlockImage\b/);
});

test("Pass 70: LightboxNavProvider pre-warms BlockLightbox chunk on idle and preloads adjacent images", () => {
  const nav = readSrc("src/components/LightboxNavProvider.tsx");

  assert.match(nav, /const loadBlockLightbox\s*=/);
  assert.match(nav, /requestIdleCallback/);
  assert.match(nav, /preloadImageUrl\(/);
});

test("Pass 70: Video, PDF, Presentation, and workspace thumbnail surfaces use smooth stationary opacity transitions", () => {
  const player = readSrc("src/components/viewers/EnhancedMediaPlayer.tsx");
  const pdf = readSrc("src/components/viewers/InlinePdfViewer.tsx");
  const presentation = readSrc("src/components/PresentationMode.tsx");
  const table = readSrc("src/components/ChannelTableView.tsx");
  const profile = readSrc("src/components/ProfileWorkspace.tsx");
  const groups = readSrc("src/components/GroupsWorkspace.tsx");
  const notifications = readSrc("src/components/NotificationsWorkspace.tsx");

  // EnhancedMediaPlayer smooth poster -> video reveal
  assert.match(player, /<ProgressiveBlockImage\b/);
  assert.match(player, /onLoadedData=\{/);
  assert.match(player, /duration-\[240ms\]/);
  assert.match(player, /motion-reduce:transition-none/);

  // InlinePdfViewer smooth cover & canvas reveal
  assert.match(pdf, /<ProgressiveBlockImage\b/);
  assert.match(pdf, /duration-\[240ms\]/);
  assert.match(pdf, /motion-reduce:transition-none/);

  // PresentationMode overlapping cross-fade (never mode="wait"), neighbor preloading, ProgressiveBlockImage
  assert.match(presentation, /<AnimatePresence\s+initial=\{false\}>/);
  assert.doesNotMatch(presentation, /mode=["']wait["']/);
  assert.match(presentation, /lightboxCrossfadeVariants/);
  assert.match(presentation, /preloadImageUrl\(/);
  assert.match(presentation, /<ProgressiveBlockImage\b/);
  assert.match(presentation, /duration-\[240ms\]/);

  // Secondary thumbnail surfaces upgraded to ProgressiveBlockImage
  assert.match(table, /<ProgressiveBlockImage\b/);
  assert.match(profile, /<ProgressiveBlockImage\b/);
  assert.match(groups, /<ProgressiveBlockImage\b/);
  assert.match(notifications, /<ProgressiveBlockImage\b/);
});
