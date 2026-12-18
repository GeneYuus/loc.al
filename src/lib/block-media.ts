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

  const pathLower = parsed.pathname.toLowerCase();
  if (/\.(?:jpe?g|png|gif|webp|avif|svg)$/.test(pathLower)) {
    return { kind: "image" };
  }
  if (/\.(?:mp4|webm|mov|m4v)$/.test(pathLower)) {
    return { kind: "video" };
  }
  if (/\.(?:mp3|m4a|wav|ogg|flac|aac)$/.test(pathLower)) {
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
 * allowlisted iframe embeds, and clean web snippets from existing block columns
 * and stored Are.na snapshots (zero network calls).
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

  const mime = (input.mimeType ?? "").toLowerCase();
  const hasFile = Boolean(input.localFilePath || input.thumbFilePath);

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
      } else {
        resolvedType = "Link";
      }
    } else if (
      input.localFilePath &&
      (mime.startsWith("video/") ||
        mime.startsWith("audio/") ||
        mime === "application/pdf")
    ) {
      resolvedType = "Attachment";
    } else if (input.localFilePath && mime.startsWith("image/")) {
      resolvedType = "Image";
    }
  } else if (resolvedType === "Link" && Boolean(resolvedEmbedHtml)) {
    resolvedType = "Media";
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
  const hasPreview = Boolean(input.thumbFilePath || input.localFilePath);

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
  };
}

export interface ResolvedBlockPresentation {
  effectiveType: BlockType;
  displayTitle: string;
  previewImageUrl: string | null;
  originalMediaUrl: string | null;
  safeSourceUrl: string | null;
  hostname: string | null;
  safeIframe: SafeIframeProps | null;
  webSnippet: string | null;
  isVideoFile: boolean;
  isAudioFile: boolean;
  isPdfFile: boolean;
  isImageFile: boolean;
  attachmentChip: string;
}

/**
 * Unified presentation resolver consumed across Grid, Table, Presentation,
 * Lightbox, Home, Search, and Profile views so changing views never degrades
 * a linked or media block into bare plain text.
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
  >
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

  const isVideoFile = Boolean(
    originalMediaUrl &&
      (mime.startsWith("video/") ||
        /\.(?:mp4|webm|mov|m4v)(?:\?|$)/i.test(originalMediaUrl))
  );
  const isAudioFile = Boolean(
    originalMediaUrl &&
      (mime.startsWith("audio/") ||
        /\.(?:mp3|m4a|wav|ogg|flac|aac)(?:\?|$)/i.test(originalMediaUrl))
  );
  const isPdfFile = Boolean(
    originalMediaUrl &&
      (mime === "application/pdf" || /\.pdf(?:\?|$)/i.test(originalMediaUrl))
  );
  const isImageFile = Boolean(
    originalMediaUrl &&
      (mime.startsWith("image/") ||
        /\.(?:jpe?g|png|gif|webp|avif|svg)(?:\?|$)/i.test(originalMediaUrl))
  );

  // Never feed a video/audio/pdf file path into an <img> tag as previewImageUrl
  const thumbUrl = toMediaUrl(block.thumbFilePath);
  const fallbackLocalImageUrl =
    !isVideoFile && !isAudioFile && !isPdfFile ? originalMediaUrl : null;
  const previewImageUrl = thumbUrl || fallbackLocalImageUrl || null;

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

  const attachmentChip =
    (isPdfFile
      ? "PDF"
      : isVideoFile
        ? "VIDEO"
        : isAudioFile
          ? "AUDIO"
          : block.mimeType
              ?.split("/")
              .pop()
              ?.replace(/^vnd\./i, "")
              .slice(0, 6)
              ?.toUpperCase()) || "FILE";

  return {
    effectiveType,
    displayTitle,
    previewImageUrl,
    originalMediaUrl,
    safeSourceUrl,
    hostname,
    safeIframe,
    webSnippet,
    isVideoFile,
    isAudioFile,
    isPdfFile,
    isImageFile,
    attachmentChip,
  };
}
