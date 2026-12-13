import { isSafeHttpUrl, toMediaUrl } from "@/lib/media-url";
import type {
  BlockSummary,
  ChannelSummary,
  CommentWithAuthor,
} from "@/lib/types";

export interface ExportConnectionItem {
  connectionId: string;
  position: number;
  isPinned: boolean;
  connectedAt: string;
  block: BlockSummary;
  comments: CommentWithAuthor[];
}

export interface ChannelExportPayload {
  schemaVersion: "loc.al/channel-export/v1";
  exportedAt: string;
  channel: ChannelSummary;
  blocks: ExportConnectionItem[];
}

export function escapeHtml(input: string | null | undefined): string {
  if (!input) return "";
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function sanitizeDownloadFilename(slug: string): string {
  const cleaned = slug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return cleaned || "localna-channel";
}

export function buildChannelExportJson(
  payload: ChannelExportPayload,
  mediaPathMap?: Map<string, string>
): string {
  if (!mediaPathMap || mediaPathMap.size === 0) {
    return JSON.stringify(payload, null, 2);
  }

  const enriched = {
    ...payload,
    blocks: payload.blocks.map((item) => ({
      ...item,
      archiveFiles: {
        original: item.block.localFilePath
          ? (mediaPathMap.get(item.block.localFilePath) ?? null)
          : null,
        thumbnail: item.block.thumbFilePath
          ? (mediaPathMap.get(item.block.thumbFilePath) ?? null)
          : null,
      },
    })),
  };

  return JSON.stringify(enriched, null, 2);
}

export function buildChannelExportHtml(
  payload: ChannelExportPayload,
  options?: { mediaPathMap?: Map<string, string> }
): string {
  const mediaMap = options?.mediaPathMap;
  const { channel, blocks, exportedAt } = payload;

  const resolveHref = (relativePath: string | null): string | null => {
    if (!relativePath) return null;
    if (mediaMap && mediaMap.has(relativePath)) {
      return mediaMap.get(relativePath) ?? null;
    }
    return toMediaUrl(relativePath);
  };

  const renderedBlocks = blocks
    .map((entry, idx) => {
      const { block, comments } = entry;
      const title = escapeHtml(
        block.title || block.linkedChannel?.title || `Untitled ${block.type}`
      );
      const originLabel =
        block.origin === "arena_bridged" ? "Are.na Bridged" : "Local";
      const safeSourceUrl = isSafeHttpUrl(block.sourceUrl)
        ? block.sourceUrl
        : null;
      const safeArenaUrl = isSafeHttpUrl(block.arenaSourceUrl)
        ? block.arenaSourceUrl
        : null;

      const origHref = resolveHref(block.localFilePath);
      const thumbHref = resolveHref(block.thumbFilePath);
      const imageHref = thumbHref || origHref;
      const isImageBlock =
        Boolean(imageHref) &&
        (block.type === "Image" ||
          block.type === "Link" ||
          block.type === "Media" ||
          block.mimeType?.startsWith("image/"));

      const mediaMarkup = isImageBlock && imageHref
        ? `<figure class="media-frame"><img src="${escapeHtml(
            imageHref
          )}" alt="${escapeHtml(
            block.altText || block.title || block.type
          )}" />${
            origHref && origHref !== imageHref
              ? `<figcaption><a href="${escapeHtml(origHref)}">Original asset</a></figcaption>`
              : ""
          }</figure>`
        : origHref
          ? `<p class="asset-link">Local file: <a href="${escapeHtml(
              origHref
            )}">${escapeHtml(origHref)}</a>${
              block.mimeType ? ` (${escapeHtml(block.mimeType)})` : ""
            }</p>`
          : "";

      const contentMarkup = block.contentMd
        ? `<pre class="content-body">${escapeHtml(block.contentMd)}</pre>`
        : "";

      const descriptionMarkup = block.descriptionMd
        ? `<p class="description">${escapeHtml(block.descriptionMd)}</p>`
        : "";

      const sourceLinks: string[] = [];
      if (safeSourceUrl) {
        sourceLinks.push(
          `<a href="${escapeHtml(safeSourceUrl)}" target="_blank" rel="noopener noreferrer">Source: ${escapeHtml(
            safeSourceUrl
          )}</a>`
        );
      }
      if (safeArenaUrl) {
        sourceLinks.push(
          `<a href="${escapeHtml(safeArenaUrl)}" target="_blank" rel="noopener noreferrer">Are.na: ${escapeHtml(
            safeArenaUrl
          )}</a>`
        );
      }

      const commentsMarkup =
        comments.length > 0
          ? `<div class="comments"><h4>Comments (${comments.length})</h4><ul>${comments
              .map(
                (cm) =>
                  `<li><span class="comment-meta">@${escapeHtml(
                    cm.authorUsername
                  )} · ${escapeHtml(
                    new Date(cm.createdAt).toISOString().slice(0, 10)
                  )}</span><p>${escapeHtml(cm.bodyMd)}</p></li>`
              )
              .join("")}</ul></div>`
          : "";

      return `<article class="block">
        <header class="block-header">
          <span class="mono">#${idx + 1}${entry.isPinned ? " · PINNED" : ""}</span>
          <h2>${title}</h2>
          <div class="meta">
            <span>${escapeHtml(block.type)}</span>
            <span>${escapeHtml(originLabel)}</span>
            <span class="mono">Connected ${escapeHtml(
              new Date(entry.connectedAt).toISOString().slice(0, 10)
            )}</span>
          </div>
        </header>
        ${mediaMarkup}
        ${descriptionMarkup}
        ${contentMarkup}
        ${
          sourceLinks.length > 0
            ? `<div class="links">${sourceLinks.join(" · ")}</div>`
            : ""
        }
        ${commentsMarkup}
      </article>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(channel.title)} — loc.al Export</title>
  <style>
    :root {
      color-scheme: light;
      --fg: #111111;
      --muted: #585858;
      --border: #d9d9d9;
      --surface: #f7f7f7;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 40px 24px 64px;
      background: #ffffff;
      color: var(--fg);
      font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
      line-height: 1.55;
    }
    main {
      max-width: 920px;
      margin: 0 auto;
    }
    .channel-header {
      border-bottom: 1px solid var(--border);
      padding-bottom: 24px;
      margin-bottom: 32px;
    }
    .channel-header h1 {
      margin: 8px 0 10px;
      font-size: 32px;
      font-weight: 500;
      letter-spacing: -0.02em;
    }
    .channel-meta, .meta {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      font-size: 12px;
      color: var(--muted);
    }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    .channel-desc {
      margin: 14px 0 0;
      font-size: 14px;
      color: #2b2b2b;
      white-space: pre-wrap;
    }
    .block {
      border: 1px solid var(--border);
      border-radius: 3px;
      padding: 20px;
      margin-bottom: 20px;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .block-header h2 {
      margin: 4px 0 6px;
      font-size: 18px;
      font-weight: 500;
    }
    .media-frame {
      margin: 14px 0;
      padding: 12px;
      background: var(--surface);
      border: 1px solid var(--border);
      text-align: center;
    }
    .media-frame img {
      max-width: 100%;
      max-height: 560px;
      object-fit: contain;
    }
    .media-frame figcaption {
      margin-top: 8px;
      font-size: 12px;
      color: var(--muted);
    }
    .description {
      margin: 12px 0;
      font-size: 14px;
      color: #2b2b2b;
      white-space: pre-wrap;
    }
    .content-body {
      margin: 12px 0;
      padding: 14px;
      background: var(--surface);
      border: 1px solid var(--border);
      white-space: pre-wrap;
      word-break: break-word;
      font-family: inherit;
      font-size: 14px;
    }
    .links, .asset-link {
      margin-top: 12px;
      font-size: 12px;
      color: var(--muted);
      word-break: break-all;
    }
    a {
      color: var(--fg);
      text-decoration: underline;
    }
    .comments {
      margin-top: 16px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
    }
    .comments h4 {
      margin: 0 0 8px;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
    }
    .comments ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .comments li {
      padding: 8px 0;
      border-bottom: 1px solid #ececec;
      font-size: 13px;
    }
    .comments li:last-child { border-bottom: none; }
    .comment-meta {
      display: block;
      font-size: 11px;
      color: var(--muted);
      margin-bottom: 4px;
    }
    .comments p { margin: 0; white-space: pre-wrap; }
    @media print {
      body { padding: 0; }
      .block { border-color: #999999; }
    }
  </style>
</head>
<body>
  <main>
    <header class="channel-header">
      <div class="channel-meta">
        <span>loc.al Channel Archive</span>
        <span>@${escapeHtml(channel.ownerUsername)} / ${escapeHtml(channel.slug)}</span>
        <span class="mono">${blocks.length} ${blocks.length === 1 ? "block" : "blocks"}</span>
        <span>Visibility: ${escapeHtml(channel.visibility)}</span>
        <span class="mono">Exported ${escapeHtml(exportedAt)}</span>
      </div>
      <h1>${escapeHtml(channel.title)}</h1>
      ${
        channel.descriptionMd
          ? `<p class="channel-desc">${escapeHtml(channel.descriptionMd)}</p>`
          : ""
      }
    </header>
    <section>
      ${
        renderedBlocks ||
        `<p class="description">This channel contains no blocks.</p>`
      }
    </section>
  </main>
</body>
</html>`;
}
