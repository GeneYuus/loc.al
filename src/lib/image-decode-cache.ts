/**
 * Shared client-side decoded-image LRU cache and safe off-thread decode helper.
 *
 * Keeps grid cards, table/profile thumbnails, lightbox stages, and fullscreen
 * presentation mode synchronized so:
 * - Already-decoded images paint immediately on Frame 0 without re-fade flashes.
 * - Newly loaded images wait for raster decode (`img.decode()`) before revealing
 *   so high-resolution assets never pop or tear mid-opacity ramp.
 * - Adjacent lightbox & presentation slides can warm silently in the background.
 */

export const MAX_DECODED_IMAGE_CACHE = 800;
const MAX_PRELOADING_URLS = 48;

const decodedImageUrls = new Set<string>();
const preloadingImageUrls = new Set<string>();

export function hasDecodedImage(url: string | null | undefined): boolean {
  if (!url) return false;
  return decodedImageUrls.has(url);
}

export function markDecodedImage(url: string | null | undefined): void {
  if (!url) return;
  if (decodedImageUrls.has(url)) {
    decodedImageUrls.delete(url);
  }
  decodedImageUrls.add(url);
  while (decodedImageUrls.size > MAX_DECODED_IMAGE_CACHE) {
    const oldest = decodedImageUrls.keys().next().value;
    if (oldest === undefined) break;
    decodedImageUrls.delete(oldest);
  }
}

export function getDecodedImageCacheSize(): number {
  return decodedImageUrls.size;
}

export function resetDecodedImageCacheForTests(): void {
  decodedImageUrls.clear();
  preloadingImageUrls.clear();
}

/**
 * Awaits off-thread browser image rasterization (`img.decode()`) before firing
 * the opacity reveal, falling back cleanly if `decode()` is unsupported or
 * rejects (e.g. certain SVG/animated assets) so an image can never stay hidden.
 */
export async function decodeImageElement(
  img: HTMLImageElement | null,
  url: string
): Promise<void> {
  if (img && typeof img.decode === "function") {
    try {
      await img.decode();
    } catch {
      // Never block reveal if decode() rejects on non-standard or aborted frames
    }
  }
  markDecodedImage(url);
}

/**
 * Silently preloads and decodes an image URL in the background (used for
 * adjacent lightbox & presentation slides). Safe no-op on SSR or duplicate URLs.
 */
export function preloadImageUrl(url: string | null | undefined): void {
  if (!url || typeof window === "undefined" || typeof Image === "undefined") {
    return;
  }
  if (decodedImageUrls.has(url) || preloadingImageUrls.has(url)) {
    return;
  }
  if (preloadingImageUrls.size >= MAX_PRELOADING_URLS) {
    const oldest = preloadingImageUrls.keys().next().value;
    if (oldest !== undefined) {
      preloadingImageUrls.delete(oldest);
    }
  }
  preloadingImageUrls.add(url);

  const img = new Image();
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";

  const finalize = (decoded: boolean) => {
    preloadingImageUrls.delete(url);
    if (decoded) {
      markDecodedImage(url);
    }
  };

  img.onload = () => {
    void decodeImageElement(img, url).then(() => finalize(true));
  };
  img.onerror = () => {
    finalize(false);
  };
  img.src = url;
}
