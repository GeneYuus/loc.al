import { isSafeHttpUrl, toMediaUrl } from "@/lib/media-url";
import type { BlockSummary, BlockType } from "@/lib/types";

/**
 * Pure, framework-free media classification, safe iframe parsing, and view
 * presentation helpers shared across PostgreSQL sync, demo store, background
 * block repair, and every frontend view (Grid, Table, Presentation, Lightbox).
 */

export const ALLOWED_EMBED_HOSTS = new Set([
  "www.youtube.com",
  "youtube.com",
  "www.youtube-nocookie.com",
  "player.vimeo.com",
  "w.soundcloud.com",
  "open.spotify.com",
  "bandcamp.com",
  "www.loom.com",
  "codepen.io",
  "archive.org",
  "giphy.com",
  "tenor.com",
  "streamable.com",
  "fast.wistia.net",
  "www.mixcloud.com",
  "player-widget.mixcloud.com",
  "www.figma.com",
  "embed.figma.com",
  "observablehq.com",
  "sketchfab.com",
  "www.dailymotion.com",
  "geo.dailymotion.com",
]);

export interface SafeIframeProps {
  src: string;
  title: string;
}

export interface CanonicalMediaHint {
  kind: "embed" | "image" | "video" | "audio" | "pdf";
  providerName?: string;
  embedSrc?: string;
  embedHtml?: string;
  thumbnailUrl?: string;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function isAllowedEmbedUrl(rawSrc: string): URL | null {
  try {
    const parsed = new URL(rawSrc);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_EMBED_HOSTS.has(host)) return null;

    if (
      (host === "www.youtube.com" ||
        host === "youtube.com" ||
        host === "www.youtube-nocookie.com") &&
      !parsed.pathname.startsWith("/embed/")
    ) {
      return null;
    }

    if (host === "player.vimeo.com" && !parsed.pathname.startsWith("/video/")) {
      return null;
    }

    if (host === "w.soundcloud.com" && !parsed.pathname.startsWith("/player")) {
      return null;
    }

    if (host === "open.spotify.com" && !parsed.pathname.startsWith("/embed/")) {
      return null;
    }

    if (host === "bandcamp.com" && !parsed.pathname.startsWith("/EmbeddedPlayer")) {
      return null;
    }

    if (host === "www.loom.com" && !parsed.pathname.startsWith("/embed/")) {
      return null;
    }

    if (host === "codepen.io" && !parsed.pathname.includes("/embed/")) {
      return null;
    }

    if (host === "archive.org" && !parsed.pathname.startsWith("/embed/")) {
      return null;
    }

    if (
      (host === "giphy.com" || host === "tenor.com") &&
      !parsed.pathname.startsWith("/embed/")
    ) {
      return null;
    }

    if (
      host === "streamable.com" &&
      !parsed.pathname.startsWith("/e/") &&
      !parsed.pathname.startsWith("/o/")
    ) {
      return null;
    }

    if (
      host === "fast.wistia.net" &&
      !parsed.pathname.startsWith("/embed/iframe/")
    ) {
      return null;
    }

    if (
      (host === "www.mixcloud.com" || host === "player-widget.mixcloud.com") &&
      !parsed.pathname.startsWith("/widget/iframe")
    ) {
      return null;
    }

    if (host === "www.figma.com" && parsed.pathname !== "/embed") {
      return null;
    }

    if (
      host === "embed.figma.com" &&
      !/^\/(?:design|file|proto|board|slides|deck)\//.test(parsed.pathname)
    ) {
      return null;
    }

    if (
      host === "observablehq.com" &&
      !parsed.pathname.startsWith("/embed/")
    ) {
      return null;
    }

    if (
      host === "sketchfab.com" &&
      !/^\/models\/[a-zA-Z0-9_-]+\/embed\/?$/.test(parsed.pathname)
    ) {
      return null;
    }

    if (
      host === "www.dailymotion.com" &&
      !parsed.pathname.startsWith("/embed/video/")
    ) {
      return null;
    }

    if (
      host === "geo.dailymotion.com" &&
      parsed.pathname !== "/player.html"
    ) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

export function buildSafeIframeHtml(src: string, title = "Embedded media"): string | null {
  const safe = isAllowedEmbedUrl(src);
  if (!safe) return null;
  const cleanTitle = (title.trim() || "Embedded media").slice(0, 140);
  return `<iframe src="${escapeHtmlAttr(safe.toString())}" title="${escapeHtmlAttr(cleanTitle)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen referrerpolicy="no-referrer" loading="lazy"></iframe>`;
}

export function extractSafeIframeProps(
  embedHtml: string | null | undefined
): SafeIframeProps | null {
  if (!embedHtml) return null;
  const srcMatch = embedHtml.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
  const matchedSrc = srcMatch?.[1] ?? srcMatch?.[2];
  if (!matchedSrc) return null;
  const rawSrc = matchedSrc.replace(/&amp;/g, "&").trim();
  const safeUrl = isAllowedEmbedUrl(rawSrc);
  if (!safeUrl) return null;
  const titleMatch = embedHtml.match(/\btitle\s*=\s*(?:"([^"]+)"|'([^']+)')/i);
  const rawTitle = (titleMatch?.[1] ?? titleMatch?.[2] ?? "Embedded media")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
  return {
    src: safeUrl.toString(),
    title: rawTitle || "Embedded media",
  };
}

export function extractYouTubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === "youtu.be") {
    const seg = url.pathname.split("/").filter(Boolean)[0];
    return seg && /^[a-zA-Z0-9_-]{11}$/.test(seg) ? seg : null;
  }
  if (
    host === "www.youtube.com" ||
    host === "youtube.com" ||
    host === "m.youtube.com" ||
    host === "www.youtube-nocookie.com"
  ) {
    if (url.pathname === "/watch") {
      const v = url.searchParams.get("v");
      return v && /^[a-zA-Z0-9_-]{11}$/.test(v) ? v : null;
    }
    const shortsOrEmbed = url.pathname.match(
      /^\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{11})/
    );
    if (shortsOrEmbed) return shortsOrEmbed[1];
  }
  return null;
}

export function extractVimeoVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === "vimeo.com" || host === "www.vimeo.com") {
    const match = url.pathname.match(/^\/(\d{4,15})(?:\/|$)/);
    return match ? match[1] : null;
  }
  if (host === "player.vimeo.com") {
    const match = url.pathname.match(/^\/video\/(\d{4,15})(?:\/|$)/);
    return match ? match[1] : null;
  }
  return null;
}

export function isSoundCloudTrackUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return (
    (host === "soundcloud.com" ||
      host === "www.soundcloud.com" ||
      host === "m.soundcloud.com") &&
    url.pathname.split("/").filter(Boolean).length >= 2
  );
}

export function extractSpotifyEmbedPath(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host !== "open.spotify.com") return null;
  const match = url.pathname.match(
    /^\/(?:intl-[a-z]{2}\/)?(?:embed\/)?(track|album|playlist|episode|show)\/([a-zA-Z0-9]{10,40})(?:\/|$)/
  );
  if (!match) return null;
  return `/embed/${match[1]}/${match[2]}`;
}

export function extractLoomVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host !== "www.loom.com" && host !== "loom.com") return null;
  const match = url.pathname.match(/^\/(?:share|embed)\/([a-zA-Z0-9]{16,40})(?:\/|$)/);
  return match ? match[1] : null;
}

/**
 * Deterministically infers rich media/embed characteristics directly from a URL
 * without making any external network calls.
 */
export function detectCanonicalMediaFromUrl(
  rawUrl: string | null | undefined,
  title?: string | null
): CanonicalMediaHint | null {
  if (!rawUrl || !isSafeHttpUrl(rawUrl)) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  const ytId = extractYouTubeVideoId(parsed);
  if (ytId) {
    const embedSrc = `https://www.youtube-nocookie.com/embed/${ytId}`;
    return {
      kind: "embed",
      providerName: "YouTube",
      embedSrc,
      embedHtml: buildSafeIframeHtml(embedSrc, title || "YouTube video") ?? undefined,
      thumbnailUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
    };
  }

  const vimeoId = extractVimeoVideoId(parsed);
  if (vimeoId) {
    const embedSrc = `https://player.vimeo.com/video/${vimeoId}`;
    return {
      kind: "embed",
      providerName: "Vimeo",
      embedSrc,
      embedHtml: buildSafeIframeHtml(embedSrc, title || "Vimeo video") ?? undefined,
    };
  }

  if (isSoundCloudTrackUrl(parsed)) {
    const embedSrc = `https://w.soundcloud.com/player/?url=${encodeURIComponent(parsed.toString())}&visual=true`;
    return {
      kind: "embed",
      providerName: "SoundCloud",
      embedSrc,
      embedHtml: buildSafeIframeHtml(embedSrc, title || "SoundCloud audio") ?? undefined,
    };
  }

  const spotifyPath = extractSpotifyEmbedPath(parsed);
  if (spotifyPath) {
    const embedSrc = `https://open.spotify.com${spotifyPath}`;
    return {
      kind: "embed",
      providerName: "Spotify",
      embedSrc,
      embedHtml: buildSafeIframeHtml(embedSrc, title || "Spotify embed") ?? undefined,
    };
  }

  const loomId = extractLoomVideoId(parsed);
  if (loomId) {
    const embedSrc = `https://www.loom.com/embed/${loomId}`;
    return {
      kind: "embed",
      providerName: "Loom",
      embedSrc,
      embedHtml: buildSafeIframeHtml(embedSrc, title || "Loom video") ?? undefined,
    };
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (hostLower === "giphy.com" || hostLower === "www.giphy.com") {
    const giphyMatch =
      parsed.pathname.match(/^\/embed\/([a-zA-Z0-9]+)/) ??
      parsed.pathname.match(/^\/gifs\/(?:.*-)?([a-zA-Z0-9]{8,32})(?:\/|$)/);
    if (giphyMatch) {
      const embedSrc = `https://giphy.com/embed/${giphyMatch[1]}`;
      return {
        kind: "embed",
        providerName: "Giphy",
        embedSrc,
        embedHtml: buildSafeIframeHtml(embedSrc, title || "Giphy GIF") ?? undefined,
      };
    }
  }

  if (hostLower === "streamable.com" || hostLower === "www.streamable.com") {
    const streamMatch = parsed.pathname.match(
      /^\/(?:e\/|o\/)?([a-zA-Z0-9]{4,16})(?:\/|$)/
    );
    if (streamMatch) {
      const embedSrc = `https://streamable.com/e/${streamMatch[1]}`;
      return {
        kind: "embed",
        providerName: "Streamable",
        embedSrc,
        embedHtml: buildSafeIframeHtml(embedSrc, title || "Streamable video") ?? undefined,
      };
    }
  }

  if (hostLower === "www.dailymotion.com" || hostLower === "dailymotion.com" || hostLower === "dai.ly") {
    const dmMatch =
      hostLower === "dai.ly"
        ? parsed.pathname.match(/^\/([a-zA-Z0-9]{5,12})(?:\/|$)/)
        : parsed.pathname.match(/^\/(?:embed\/)?video\/([a-zA-Z0-9]{5,12})(?:\/|$)/);
    if (dmMatch) {
      const embedSrc = `https://www.dailymotion.com/embed/video/${dmMatch[1]}`;
      return {
        kind: "embed",
        providerName: "Dailymotion",
        embedSrc,
        embedHtml: buildSafeIframeHtml(embedSrc, title || "Dailymotion video") ?? undefined,
      };
    }
  }

  if (hostLower === "sketchfab.com" || hostLower === "www.sketchfab.com") {
    const sfMatch = parsed.pathname.match(
      /^\/(?:3d-models\/(?:.*-)?|models\/)([a-f0-9]{20,40})(?:\/embed)?\/?$/i
    );
    if (sfMatch) {
      const embedSrc = `https://sketchfab.com/models/${sfMatch[1]}/embed`;
      return {
        kind: "embed",
        providerName: "Sketchfab",
        embedSrc,
        embedHtml: buildSafeIframeHtml(embedSrc, title || "Sketchfab 3D model") ?? undefined,
      };
    }
  }

  const pathLower = parsed.pathname.toLowerCase();
  if (/\.(?:jpe?g|png|gif|webp|avif|svg|bmp|ico)$/.test(pathLower)) {
    return { kind: "image" };
  }
  if (/\.(?:mp4|webm|mov|m4v|mkv|avi|ogv|3gp)$/.test(pathLower)) {
    return { kind: "video" };
  }
  if (/\.(?:mp3|m4a|wav|ogg|flac|aac|aiff?|mid|midi)$/.test(pathLower)) {
    return { kind: "audio" };
  }
  if (/\.pdf$/.test(pathLower)) {
    return { kind: "pdf" };
  }

  return null;
}

/**
 * Extracts a bare standalone URL when a legacy Text block's body contains only
 * a single http(s) link (optionally wrapped in markdown `<url>` or `[label](url)`).
 */
export function extractStandaloneUrlFromText(
  contentMd: string | null | undefined
): string | null {
  if (!contentMd) return null;
  const trimmed = contentMd.trim();
  if (!trimmed || trimmed.includes("\n")) return null;

  // Bare URL or <https://...>
  const bareCandidate = trimmed.replace(/^<(.+)>$/, "$1").trim();
  if (
    /^https?:\/\/[^\s<>"]+$/i.test(bareCandidate) &&
    isSafeHttpUrl(bareCandidate)
  ) {
    return bareCandidate;
  }

  // Single markdown link [label](https://...)
  const mdLink = trimmed.match(/^\[[^\]]{1,160}\]\((https?:\/\/[^\s)]+)\)$/i);
  if (mdLink && isSafeHttpUrl(mdLink[1])) {
    return mdLink[1];
  }

  return null;
}

export function isPlaceholderBookmarkText(
  text: string | null | undefined
): boolean {
  if (!text) return false;
  return /^Saved bookmark:\s*https?:\/\//i.test(text.trim());
}

export function getHostnameLabel(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

export interface CanonicalBlockClassificationInput {
  type: BlockType;
  rawArenaType?: string | null;
  title?: string | null;
  sourceUrl?: string | null;
  embedHtml?: string | null;
  mimeType?: string | null;
  localFilePath?: string | null;
  thumbFilePath?: string | null;
  contentMd?: string | null;
  descriptionMd?: string | null;
  linkedChannelId?: string | null;
  arenaSnapshotJson?: Record<string, unknown> | null;
}

export interface CanonicalBlockClassificationResult {
  type: BlockType;
  sourceUrl: string | null;
  embedHtml: string | null;
  descriptionMd: string | null;
  contentMd: string | null;
  needsWebEnrichment: boolean;
  recoveredLocalFilePath?: string | null;
  recoveredThumbFilePath?: string | null;
  recoveredMimeType?: string | null;
}

function readSnapshotString(
  obj: Record<string, unknown> | null | undefined,
  ...path: string[]
): string | null {
  let curr: unknown = obj;
  for (const key of path) {
    if (!curr || typeof curr !== "object") return null;
    curr = (curr as Record<string, unknown>)[key];
  }
  return typeof curr === "string" && curr.trim().length > 0 ? curr.trim() : null;
}

/**
 * Deterministically infers the canonical BlockType and recovers lost source URLs,
 * allowlisted iframe embeds, remote snapshot media URLs, and clean web snippets
 * from existing block columns and stored Are.na snapshots (zero network calls).
 */
export function inferCanonicalBlockClassification(
  input: CanonicalBlockClassificationInput
): CanonicalBlockClassificationResult {
  if (input.linkedChannelId || input.type === "Channel") {
    return {
      type: "Channel",
      sourceUrl: input.sourceUrl ?? null,
      embedHtml: input.embedHtml ?? null,
      descriptionMd: input.descriptionMd ?? null,
      contentMd: input.contentMd ?? null,
      needsWebEnrichment: false,
    };
  }

  const snapshot = input.arenaSnapshotJson ?? null;
  const rawArenaType = (
    input.rawArenaType ||
    readSnapshotString(snapshot, "type") ||
    readSnapshotString(snapshot, "class") ||
    ""
  )
    .trim()
    .toLowerCase();

  const snapshotSourceUrl =
    readSnapshotString(snapshot, "source", "url") ||
    readSnapshotString(snapshot, "embed", "source_url") ||
    readSnapshotString(snapshot, "embed", "url");

  const snapshotImageSrc =
    readSnapshotString(snapshot, "image", "src") ||
    readSnapshotString(snapshot, "image", "large", "src") ||
    readSnapshotString(snapshot, "image", "medium", "src");
  const snapshotImageThumb =
    readSnapshotString(snapshot, "image", "medium", "src") ||
    readSnapshotString(snapshot, "image", "large", "src") ||
    snapshotImageSrc;
  const snapshotImageMime = readSnapshotString(snapshot, "image", "content_type");
  const snapshotAttachmentUrl = readSnapshotString(snapshot, "attachment", "url");
  const snapshotAttachmentMime = readSnapshotString(
    snapshot,
    "attachment",
    "content_type"
  );

  const safeSnapshotImageSrc = isSafeHttpUrl(snapshotImageSrc)
    ? snapshotImageSrc
    : null;
  const safeSnapshotImageThumb = isSafeHttpUrl(snapshotImageThumb)
    ? snapshotImageThumb
    : null;
  const safeSnapshotAttachmentUrl = isSafeHttpUrl(snapshotAttachmentUrl)
    ? snapshotAttachmentUrl
    : null;

  const bareTextUrl =
    input.type === "Text"
      ? extractStandaloneUrlFromText(input.contentMd)
      : null;

  const candidateSourceUrl =
    (isSafeHttpUrl(input.sourceUrl) ? input.sourceUrl!.trim() : null) ??
    (isSafeHttpUrl(snapshotSourceUrl) ? snapshotSourceUrl : null) ??
    bareTextUrl;

  const existingIframe = extractSafeIframeProps(input.embedHtml);
  const snapshotEmbedHtml = readSnapshotString(snapshot, "embed", "html");
  const snapshotIframe = extractSafeIframeProps(snapshotEmbedHtml);
  const urlHint = detectCanonicalMediaFromUrl(candidateSourceUrl, input.title);

  let resolvedEmbedHtml: string | null = existingIframe
    ? input.embedHtml!.trim()
    : snapshotIframe
      ? buildSafeIframeHtml(snapshotIframe.src, snapshotIframe.title)
      : (urlHint?.embedHtml ?? null);

  if (resolvedEmbedHtml && !extractSafeIframeProps(resolvedEmbedHtml)) {
    resolvedEmbedHtml = null;
  }

  const effectiveMime = (
    input.mimeType ||
    snapshotAttachmentMime ||
    snapshotImageMime ||
    ""
  ).toLowerCase();
  const effectiveLocalFile =
    input.localFilePath ||
    (rawArenaType === "attachment"
      ? safeSnapshotAttachmentUrl
      : safeSnapshotImageSrc);
  const hasFile = Boolean(effectiveLocalFile || input.thumbFilePath);

  let resolvedType: BlockType = input.type;

  if (
    rawArenaType === "embed" ||
    rawArenaType === "media" ||
    Boolean(resolvedEmbedHtml) ||
    urlHint?.kind === "embed"
  ) {
    resolvedType = "Media";
  } else if (rawArenaType === "image") {
    resolvedType = "Image";
  } else if (rawArenaType === "attachment") {
    resolvedType = "Attachment";
  } else if (rawArenaType === "link") {
    resolvedType = "Link";
  } else if (resolvedType === "Text") {
    if (candidateSourceUrl) {
      if (urlHint?.kind === "image" && hasFile && !input.contentMd?.trim()) {
        resolvedType = "Image";
      } else if (
        (urlHint?.kind === "video" ||
          urlHint?.kind === "audio" ||
          urlHint?.kind === "pdf") &&
        hasFile &&
        !input.contentMd?.trim()
      ) {
        resolvedType = "Attachment";
      } else {
        resolvedType = "Link";
      }
    } else if (
      effectiveLocalFile &&
      effectiveMime.startsWith("image/") &&
      effectiveMime !== "image/vnd.adobe.photoshop"
    ) {
      resolvedType = "Image";
    } else if (
      effectiveLocalFile &&
      (effectiveMime.startsWith("video/") ||
        effectiveMime.startsWith("audio/") ||
        effectiveMime.startsWith("application/") ||
        effectiveMime.startsWith("font/") ||
        effectiveMime.startsWith("model/") ||
        effectiveMime === "image/vnd.adobe.photoshop")
    ) {
      resolvedType = "Attachment";
    }
  } else if (resolvedType === "Link" && Boolean(resolvedEmbedHtml)) {
    resolvedType = "Media";
  }

  let recoveredLocalFilePath: string | null = null;
  let recoveredThumbFilePath: string | null = null;
  let recoveredMimeType: string | null = null;

  if (!input.localFilePath) {
    if (resolvedType === "Image" && safeSnapshotImageSrc) {
      recoveredLocalFilePath = safeSnapshotImageSrc;
    } else if (resolvedType === "Attachment" && safeSnapshotAttachmentUrl) {
      recoveredLocalFilePath = safeSnapshotAttachmentUrl;
    }
  }
  if (!input.thumbFilePath && safeSnapshotImageThumb) {
    const isGif =
      effectiveMime === "image/gif" ||
      /\.gif(?:$|\?|#)/i.test(recoveredLocalFilePath ?? input.localFilePath ?? "");
    if (!isGif && (resolvedType === "Attachment" || resolvedType === "Link" || resolvedType === "Media")) {
      recoveredThumbFilePath = safeSnapshotImageThumb;
    }
  }
  if (!input.mimeType) {
    if (resolvedType === "Attachment" && snapshotAttachmentMime) {
      recoveredMimeType = snapshotAttachmentMime;
    } else if (resolvedType === "Image" && snapshotImageMime) {
      recoveredMimeType = snapshotImageMime;
    }
  }

  let cleanDescription = input.descriptionMd ?? null;
  if (isPlaceholderBookmarkText(cleanDescription)) {
    cleanDescription = null;
  }

  let cleanContent = input.contentMd ?? null;
  if (isPlaceholderBookmarkText(cleanContent)) {
    cleanContent = null;
  }
  // If we promoted a bare-URL Text block to Link/Media, clear the redundant raw URL body
  if (
    input.type === "Text" &&
    resolvedType !== "Text" &&
    bareTextUrl &&
    cleanContent?.trim().replace(/^<|>$/g, "") === bareTextUrl
  ) {
    cleanContent = null;
  }

  const hasSnippet = Boolean(cleanDescription?.trim() || cleanContent?.trim());
  const hasPreview = Boolean(
    input.thumbFilePath ||
      input.localFilePath ||
      recoveredThumbFilePath ||
      recoveredLocalFilePath
  );

  const needsWebEnrichment =
    (resolvedType === "Link" || resolvedType === "Media") &&
    Boolean(candidateSourceUrl) &&
    (!hasPreview || (resolvedType === "Link" && !hasSnippet));

  return {
    type: resolvedType,
    sourceUrl: candidateSourceUrl,
    embedHtml: resolvedEmbedHtml,
    descriptionMd: cleanDescription,
    contentMd: cleanContent,
    needsWebEnrichment,
    recoveredLocalFilePath,
    recoveredThumbFilePath,
    recoveredMimeType,
  };
}

export interface ResolvedBlockPresentation {
  effectiveType: BlockType;
  displayTitle: string;
  previewImageUrl: string | null;
  /** Inline WebP LQIP data URI or low-res remote fallback URL for frosted blur-up */
  lowResPreviewUrl: string | null;
  /** Full-resolution lossless image URL for Lightbox zoom/pan loupe when browser-displayable */
  lightboxImageUrl: string | null;
  originalMediaUrl: string | null;
  safeSourceUrl: string | null;
  hostname: string | null;
  safeIframe: SafeIframeProps | null;
  webSnippet: string | null;
  isVideoFile: boolean;
  isAudioFile: boolean;
  isPdfFile: boolean;
  isImageFile: boolean;
  isAnimatedImage: boolean;
  isFontFile: boolean;
  isModel3dFile: boolean;
  isArchiveFile: boolean;
  isStructuredDataFile: boolean;
  attachmentChip: string;
}

function extractFileExtensionChip(
  ...candidates: Array<string | null | undefined>
): string | null {
  for (const raw of candidates) {
    if (!raw) continue;
    const cleaned = raw.split(/[?#]/)[0]?.trim() ?? "";
    const match = cleaned.match(/\.([a-zA-Z0-9]{1,6})$/);
    if (!match) continue;
    const ext = match[1].toUpperCase();
    if (ext === "JPEG") return "JPG";
    if (ext === "TIFF") return "TIFF";
    if (ext === "TIF") return "TIFF";
    if (ext === "GLB" || ext === "GLTF" || ext === "OBJ" || ext === "STL" || ext === "USDZ") {
      return "3D";
    }
    if (ext === "WOFF" || ext === "WOFF2" || ext === "OTF" || ext === "TTF") {
      return "FONT";
    }
    return ext;
  }
  return null;
}

function resolveAttachmentChip(params: {
  isPdfFile: boolean;
  isVideoFile: boolean;
  isAudioFile: boolean;
  isAnimatedImage: boolean;
  mime: string;
  localFilePath: string | null | undefined;
  title: string | null | undefined;
}): string {
  const { isPdfFile, isVideoFile, isAudioFile, isAnimatedImage, mime, localFilePath, title } =
    params;
  if (isAnimatedImage) return "GIF";
  if (isPdfFile) return "PDF";
  if (isVideoFile) return "VIDEO";
  if (isAudioFile) return "AUDIO";
  if (mime === "image/svg+xml") return "SVG";
  if (mime === "image/jxl") return "JXL";
  if (mime === "image/vnd.adobe.photoshop") return "PSD";
  if (mime === "image/tiff") return "TIFF";
  if (mime === "image/heic" || mime === "image/heif") return "HEIC";
  if (mime === "image/bmp") return "BMP";
  if (mime === "application/epub+zip") return "EPUB";
  if (mime === "application/zip") return "ZIP";
  if (mime === "application/gzip") return "GZIP";
  if (mime === "application/x-7z-compressed") return "7Z";
  if (mime === "application/vnd.rar") return "RAR";
  if (mime === "application/rtf") return "RTF";
  if (mime === "application/json") return "JSON";
  if (mime === "text/csv") return "CSV";
  if (mime === "application/xml") return "XML";
  if (mime.startsWith("font/")) return "FONT";
  if (mime.startsWith("model/")) return "3D";
  if (mime.includes("wordprocessingml")) return "DOCX";
  if (mime.includes("spreadsheetml")) return "XLSX";
  if (mime.includes("presentationml")) return "PPTX";

  const extChip = extractFileExtensionChip(localFilePath, title);
  if (extChip) return extChip;

  if (mime && mime !== "application/octet-stream") {
    const sub = mime
      .split("/")
      .pop()
      ?.replace(/^(?:vnd\.|x-)/i, "")
      .split(/[.+]/)[0]
      ?.slice(0, 6)
      ?.toUpperCase();
    if (sub && sub !== "OCTET-") return sub;
  }

  return "FILE";
}

/**
 * Unified presentation resolver consumed across Grid, Table, Presentation,
 * Lightbox, Home, Search, Bridge, and Profile views so changing views never
 * degrades media/attachments into bare plain text or freezes animated GIFs.
 */
export function resolveBlockPresentation(
  block: Pick<
    BlockSummary,
    | "type"
    | "title"
    | "descriptionMd"
    | "contentMd"
    | "sourceUrl"
    | "embedHtml"
    | "localFilePath"
    | "thumbFilePath"
    | "mimeType"
    | "linkedChannelId"
    | "linkedChannel"
  > & {
    blurDataUrl?: string | null;
    smallImageUrl?: string | null;
    squareImageUrl?: string | null;
    arenaSnapshotJson?: Record<string, unknown> | null;
  }
): ResolvedBlockPresentation {
  const classified = inferCanonicalBlockClassification({
    type: block.type,
    title: block.title,
    sourceUrl: block.sourceUrl,
    embedHtml: block.embedHtml,
    mimeType: block.mimeType,
    localFilePath: block.localFilePath,
    thumbFilePath: block.thumbFilePath,
    contentMd: block.contentMd,
    descriptionMd: block.descriptionMd,
    linkedChannelId: block.linkedChannelId,
  });

  const effectiveType = classified.type;
  const safeSourceUrl = isSafeHttpUrl(classified.sourceUrl)
    ? classified.sourceUrl
    : null;
  const hostname = getHostnameLabel(safeSourceUrl);

  const originalMediaUrl = toMediaUrl(block.localFilePath);
  const mime = (block.mimeType ?? "").toLowerCase();

  const trimmedTitle = (block.title ?? "").trim();

  const isVideoFile = Boolean(
    originalMediaUrl &&
      (mime.startsWith("video/") ||
        /\.(?:mp4|webm|mov|m4v|mkv|avi|ogv|3gp)(?:\?|$|#)/i.test(
          originalMediaUrl
        ))
  );
  const isAudioFile = Boolean(
    originalMediaUrl &&
      (mime.startsWith("audio/") ||
        /\.(?:mp3|m4a|wav|ogg|flac|aac|aiff?|mid|midi)(?:\?|$|#)/i.test(
          originalMediaUrl
        ))
  );
  const isPdfFile = Boolean(
    originalMediaUrl &&
      (mime === "application/pdf" ||
        /\.pdf(?:\?|$|#)/i.test(originalMediaUrl) ||
        (effectiveType === "Attachment" &&
          (!mime || mime === "application/octet-stream") &&
          /\.pdf$/i.test(trimmedTitle)))
  );
  const isFontFile = Boolean(
    originalMediaUrl &&
      (mime.startsWith("font/") ||
        /\.(?:woff2?|otf|ttf)(?:\?|$|#)/i.test(originalMediaUrl))
  );
  const isModel3dFile = Boolean(
    originalMediaUrl &&
      (mime === "model/gltf-binary" ||
        mime === "model/gltf+json" ||
        /\.(?:glb|gltf|obj|stl)(?:\?|$|#)/i.test(originalMediaUrl))
  );
  const isArchiveFile = Boolean(
    originalMediaUrl &&
      (mime === "application/zip" ||
        mime === "application/epub+zip" ||
        mime.includes("officedocument") ||
        /\.(?:zip|epub|cbz|docx|xlsx|pptx|sketch|fig)(?:\?|$|#)/i.test(
          originalMediaUrl
        ) ||
        (effectiveType === "Attachment" &&
          (!mime || mime === "application/octet-stream") &&
          /\.(?:zip|epub|cbz|docx|xlsx|pptx|sketch|fig)$/i.test(trimmedTitle)))
  );
  const isStructuredDataFile = Boolean(
    originalMediaUrl &&
      !isModel3dFile &&
      (mime === "application/json" ||
        mime === "text/csv" ||
        mime === "text/tab-separated-values" ||
        mime === "text/markdown" ||
        mime === "text/plain" ||
        mime === "text/css" ||
        mime === "text/vtt" ||
        mime === "text/calendar" ||
        mime === "application/xml" ||
        /\.(?:json|geojson|csv|tsv|ya?ml|xml|rss|atom|md|markdown|txt|css|toml|srt|vtt|ics|bib|tex)(?:\?|$|#)/i.test(
          originalMediaUrl
        ))
  );

  const isAnimatedImage = Boolean(
    originalMediaUrl &&
      (mime === "image/gif" ||
        /\.gif(?:\?|$|#)/i.test(originalMediaUrl) ||
        (mime === "image/webp" && !block.thumbFilePath))
  );

  const isNonBrowserMasterImage = Boolean(
    mime === "image/vnd.adobe.photoshop" ||
      mime === "image/tiff" ||
      mime === "image/heic" ||
      mime === "image/heif" ||
      (originalMediaUrl &&
        /\.(?:psd|tiff?|heic|heif|dng|cr2|nef|arw|raw|eps|ai)(?:\?|$|#)/i.test(
          originalMediaUrl
        ))
  );

  const isExtensionlessImageBlockUrl = Boolean(
    originalMediaUrl &&
      effectiveType === "Image" &&
      !isNonBrowserMasterImage &&
      !isVideoFile &&
      !isAudioFile &&
      !isPdfFile &&
      !isFontFile &&
      !isModel3dFile &&
      !isArchiveFile &&
      !isStructuredDataFile
  );

  // Browser-renderable raster/vector image formats safe for <img> (including Safari/modern JPEG XL
  // and extensionless Are.na CDN / ImgProxy image URLs)
  const isBrowserRenderableImage = Boolean(
    originalMediaUrl &&
      !isNonBrowserMasterImage &&
      (mime.startsWith("image/") ||
        /\.(?:jpe?g|jfif|pjpeg|png|apng|gif|webp|avif|jxl|svg|bmp|ico)(?:\?|$|#)/i.test(
          originalMediaUrl
        ) ||
        isExtensionlessImageBlockUrl)
  );
  const isImageFile = isBrowserRenderableImage;

  const thumbUrl = toMediaUrl(block.thumbFilePath);
  // Animated GIFs MUST render their original `.gif` URL rather than any legacy static `.webp` thumbnail.
  // For grid cards, prefer crisp 1200px WebP preview (works cross-browser for JXL/TIFF/HEIC/PSD/large originals).
  const previewImageUrl = isAnimatedImage
    ? originalMediaUrl
    : thumbUrl || (isBrowserRenderableImage ? originalMediaUrl : null) || null;

  // For Lightbox 100% pixel inspection, prefer the full lossless original whenever browsers render it natively;
  // for non-browser-native masters (TIFF/PSD/HEIC) or when JXL has a server WebP preview, serve the high-DPI preview.
  const isJxlMaster = Boolean(
    mime === "image/jxl" ||
      (originalMediaUrl && /\.jxl(?:\?|$|#)/i.test(originalMediaUrl))
  );
  const isNativelyDisplayableOriginal = Boolean(
    originalMediaUrl &&
      !isNonBrowserMasterImage &&
      !isJxlMaster &&
      (mime.startsWith("image/") ||
        /\.(?:jpe?g|jfif|pjpeg|png|apng|gif|webp|avif|svg|bmp|ico)(?:\?|$|#)/i.test(
          originalMediaUrl
        ) ||
        isExtensionlessImageBlockUrl)
  );
  const lightboxImageUrl = isAnimatedImage
    ? originalMediaUrl
    : isNativelyDisplayableOriginal
      ? originalMediaUrl
      : thumbUrl || (isBrowserRenderableImage ? originalMediaUrl : null) || null;

  const safeIframe = extractSafeIframeProps(classified.embedHtml);

  const webSnippet =
    classified.descriptionMd?.trim() ||
    classified.contentMd?.trim() ||
    null;

  const displayTitle =
    block.title?.trim() ||
    (effectiveType === "Channel" && block.linkedChannel?.title) ||
    hostname ||
    `${effectiveType} block`;

  const attachmentChip = resolveAttachmentChip({
    isPdfFile,
    isVideoFile,
    isAudioFile,
    isAnimatedImage,
    mime,
    localFilePath: block.localFilePath,
    title: block.title,
  });

  const inlineBlur =
    typeof block.blurDataUrl === "string" && block.blurDataUrl.trim().length > 0
      ? block.blurDataUrl.trim()
      : null;
  let lowResPreviewUrl: string | null = inlineBlur;
  if (!lowResPreviewUrl) {
    const remoteLowResCandidates = [
      block.squareImageUrl,
      block.smallImageUrl,
      readSnapshotString(block.arenaSnapshotJson, "image", "square", "src"),
      readSnapshotString(block.arenaSnapshotJson, "image", "small", "src"),
    ];
    for (const candidate of remoteLowResCandidates) {
      if (
        typeof candidate === "string" &&
        isSafeHttpUrl(candidate) &&
        candidate.trim() !== previewImageUrl
      ) {
        lowResPreviewUrl = candidate.trim();
        break;
      }
    }
  }

  return {
    effectiveType,
    displayTitle,
    previewImageUrl,
    lowResPreviewUrl,
    lightboxImageUrl,
    originalMediaUrl,
    safeSourceUrl,
    hostname,
    safeIframe,
    webSnippet,
    isVideoFile,
    isAudioFile,
    isPdfFile,
    isImageFile,
    isAnimatedImage,
    isFontFile,
    isModel3dFile,
    isArchiveFile,
    isStructuredDataFile,
    attachmentChip,
  };
}
