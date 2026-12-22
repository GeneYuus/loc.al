import type { ChannelVisibility } from "@/lib/tokens";
import type { BlockType, RemoteArenaChannelRef } from "@/lib/types";
import { safeDecodeParam } from "@/lib/url-utils";

export type ParsedArenaTarget =
  | { kind: "block"; blockId: number; raw: string }
  | { kind: "channel"; slug: string; ownerSlug?: string; raw: string }
  | { kind: "user"; slug: string; raw: string }
  | { kind: "numeric"; id: number; raw: string }
  | { kind: "search"; query: string; raw: string };

const ARENA_HOSTS = new Set([
  "are.na",
  "www.are.na",
  "api.are.na",
]);

const RESERVED_TOP_SEGMENTS = new Set([
  "explore",
  "feed",
  "search",
  "settings",
  "about",
  "pricing",
  "blog",
  "terms",
  "privacy",
  "developers",
  "oauth",
  "log-in",
  "sign-up",
]);

function normalizeCandidateUrl(trimmed: string): URL | null {
  const withScheme = /^(?:https?:)?\/\//i.test(trimmed)
    ? trimmed.startsWith("//")
      ? `https:${trimmed}`
      : trimmed
    : /^(?:www\.|api\.)?are\.na\//i.test(trimmed)
      ? `https://${trimmed}`
      : null;

  if (!withScheme) return null;

  try {
    const parsed = new URL(withScheme);
    if (!ARENA_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Parses any user input into a canonical Are.na target:
 * - Full block URL (`https://www.are.na/block/12345` or `are.na/block/12345`)
 * - Full channel URL (`https://www.are.na/user/channel-slug` or `are.na/user/channel-slug`)
 * - API v3 URL (`https://api.are.na/v3/channels/slug` or `/v3/blocks/12345`)
 * - Bare numeric ID (`12345`)
 * - Direct channel slug (`arena-influences`)
 * - Free-text search query (`swiss editorial grid`)
 */
export function parseArenaInput(rawInput: string): ParsedArenaTarget {
  const raw = rawInput.trim();
  if (!raw) {
    return { kind: "search", query: "", raw: "" };
  }

  // 1. Bare numeric ID (could be a block ID or channel ID)
  if (/^\d{1,12}$/.test(raw)) {
    const id = Number(raw);
    if (Number.isSafeInteger(id) && id > 0) {
      return { kind: "numeric", id, raw };
    }
  }

  // 2. Full or scheme-less Are.na URL
  const arenaUrl = normalizeCandidateUrl(raw);
  if (arenaUrl) {
    const segments = arenaUrl.pathname
      .split("/")
      .map((s) => safeDecodeParam(s).trim())
      .filter(Boolean);

    // API v3 paths: /v3/blocks/:id, /v3/channels/:slug, or /v3/users/:slug
    if (segments[0]?.toLowerCase() === "v3" && segments.length >= 3) {
      const resource = segments[1].toLowerCase();
      const target = segments[2];
      if (resource === "blocks" && /^\d+$/.test(target)) {
        return { kind: "block", blockId: Number(target), raw };
      }
      if (resource === "channels" && target) {
        return { kind: "channel", slug: target, raw };
      }
      if (resource === "users" && target) {
        return { kind: "user", slug: target, raw };
      }
    }

    // Web block path: /block/:id or /blocks/:id
    if (
      (segments[0]?.toLowerCase() === "block" ||
        segments[0]?.toLowerCase() === "blocks") &&
      segments[1] &&
      /^\d+$/.test(segments[1])
    ) {
      return { kind: "block", blockId: Number(segments[1]), raw };
    }

    // Web channel path: /:owner/:slug (skip reserved top-level routes)
    if (
      segments.length >= 2 &&
      !RESERVED_TOP_SEGMENTS.has(segments[0].toLowerCase())
    ) {
      return {
        kind: "channel",
        ownerSlug: segments[0],
        slug: segments[1],
        raw,
      };
    }

    // Single non-reserved segment on are.na/something -> treat as channel slug
    if (
      segments.length === 1 &&
      !RESERVED_TOP_SEGMENTS.has(segments[0].toLowerCase())
    ) {
      return { kind: "channel", slug: segments[0], raw };
    }
  }

  // 2b. Explicit @username shorthand (supports exact Are.na Unicode slugs including em-dashes)
  if (/^@[^\s/\\?#]{1,80}$/u.test(raw)) {
    return { kind: "user", slug: raw.slice(1).toLowerCase(), raw };
  }

  // 3. Relative shorthand: owner/channel-slug or block/12345
  if (/^blocks?\/\d{1,12}\/?$/i.test(raw)) {
    const id = Number(raw.replace(/^blocks?\//i, "").replace(/\/$/, ""));
    return { kind: "block", blockId: id, raw };
  }

  if (/^[^\s/\\?#]{1,80}\/[a-z0-9][a-z0-9_-]{1,120}\/?$/iu.test(raw)) {
    const [ownerSlug, slug] = raw.replace(/\/$/, "").split("/");
    return { kind: "channel", ownerSlug, slug, raw };
  }

  // 4. Direct channel slug (single hyphenated token without spaces, e.g. "arena-influences")
  if (/^[a-z0-9]+(?:-[a-z0-9]+)+$/i.test(raw) && raw.length <= 128) {
    return { kind: "channel", slug: raw.toLowerCase(), raw };
  }

  // 5. Fallback: search query (or single word which might be searched or matched)
  return { kind: "search", query: raw, raw };
}

export function mapArenaVisibility(
  visibility: string | null | undefined
): ChannelVisibility {
  switch (visibility?.toLowerCase()) {
    case "public":
    case "open":
      return "open";
    case "private":
      return "private";
    case "closed":
    default:
      return "closed";
  }
}

export function mapArenaBlockType(
  arenaType: string | null | undefined
): Exclude<BlockType, "Channel"> {
  switch (arenaType) {
    case "Image":
      return "Image";
    case "Text":
      return "Text";
    case "Link":
      return "Link";
    case "Attachment":
      return "Attachment";
    case "Embed":
    case "Media":
      return "Media";
    default:
      return "Link";
  }
}

export function buildArenaBlockUrl(blockId: number): string {
  return `https://www.are.na/block/${blockId}`;
}

export function buildArenaChannelUrl(
  slug: string,
  ownerSlug?: string | null
): string {
  if (ownerSlug) {
    return `https://www.are.na/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(slug)}`;
  }
  return `https://www.are.na/${encodeURIComponent(slug)}`;
}

/**
 * Safely extracts stored remote Are.na channel connections from `blocks.arena_snapshot_json`.
 */
export function extractRemoteChannelsFromSnapshot(
  snapshot: Record<string, unknown> | null | undefined
): RemoteArenaChannelRef[] {
  if (!snapshot || typeof snapshot !== "object") return [];
  const rawList = Array.isArray(snapshot.remoteConnections)
    ? snapshot.remoteConnections
    : Array.isArray(snapshot.connections)
      ? snapshot.connections
      : null;
  if (!rawList) return [];

  const refs: RemoteArenaChannelRef[] = [];
  const seenIds = new Set<number>();
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "number" ? record.id : null;
    const slug = typeof record.slug === "string" ? record.slug : null;
    const title = typeof record.title === "string" ? record.title : null;
    if (!id || !slug || !title || seenIds.has(id)) continue;
    seenIds.add(id);

    const ownerObj =
      record.owner && typeof record.owner === "object"
        ? (record.owner as Record<string, unknown>)
        : null;
    const userObj =
      record.user && typeof record.user === "object"
        ? (record.user as Record<string, unknown>)
        : null;
    const ownerUsername =
      typeof record.ownerUsername === "string" && record.ownerUsername.trim()
        ? record.ownerUsername.trim()
        : typeof ownerObj?.slug === "string" && ownerObj.slug.trim()
          ? ownerObj.slug.trim()
          : typeof userObj?.slug === "string" && userObj.slug.trim()
            ? userObj.slug.trim()
            : null;

    const rawVisibility =
      typeof record.visibility === "string"
        ? record.visibility
        : typeof record.status === "string"
          ? record.status
          : "closed";
    const visibility = mapArenaVisibility(rawVisibility);

    const countsObj =
      record.counts && typeof record.counts === "object"
        ? (record.counts as Record<string, unknown>)
        : null;
    const rawBlockCount =
      typeof record.blockCount === "number"
        ? record.blockCount
        : typeof record.length === "number"
          ? record.length
          : typeof countsObj?.blocks === "number"
            ? countsObj.blocks
            : typeof countsObj?.contents === "number"
              ? countsObj.contents
              : null;
    const blockCount =
      rawBlockCount !== null && Number.isFinite(rawBlockCount)
        ? Math.max(0, Math.floor(rawBlockCount))
        : null;

    const url =
      typeof record.url === "string" && record.url.startsWith("https://www.are.na/")
        ? record.url
        : buildArenaChannelUrl(slug, ownerUsername);

    refs.push({
      id,
      slug,
      title,
      ownerUsername,
      visibility,
      url,
      ...(blockCount !== null ? { blockCount } : {}),
    });
  }

  return refs;
}

function asSafeHttpString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  return trimmed;
}

/**
 * Extracts ordered, deduplicated Are.na CDN image fallback URLs from a stored
 * `blocks.arena_snapshot_json` payload (supporting both v3 `image.{src,large,medium,small,square}`
 * and legacy v2 `image.{original,large,display,thumb,square}` shapes).
 */
export function extractFallbackMediaUrlsFromSnapshot(
  snapshot: Record<string, unknown> | null | undefined,
  options?: { includeAttachment?: boolean }
): string[] {
  if (!snapshot || typeof snapshot !== "object") return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  const pushUrl = (candidate: unknown) => {
    const safe = asSafeHttpString(candidate);
    if (!safe || seen.has(safe)) return;
    seen.add(safe);
    urls.push(safe);
  };

  const image = snapshot.image as Record<string, unknown> | undefined;
  if (image && typeof image === "object") {
    pushUrl(image.src);
    pushUrl((image.original as Record<string, unknown> | undefined)?.url);
    pushUrl((image.large as Record<string, unknown> | undefined)?.src);
    pushUrl((image.large as Record<string, unknown> | undefined)?.url);
    pushUrl((image.display as Record<string, unknown> | undefined)?.url);
    pushUrl((image.medium as Record<string, unknown> | undefined)?.src);
    pushUrl((image.medium as Record<string, unknown> | undefined)?.url);
    pushUrl((image.small as Record<string, unknown> | undefined)?.src);
    pushUrl((image.small as Record<string, unknown> | undefined)?.url);
    pushUrl((image.thumb as Record<string, unknown> | undefined)?.url);
    pushUrl((image.square as Record<string, unknown> | undefined)?.src);
    pushUrl((image.square as Record<string, unknown> | undefined)?.url);
  }

  pushUrl(snapshot.originalImageUrl);
  pushUrl(snapshot.previewImageUrl);
  pushUrl(snapshot.remoteThumbUrl);
  pushUrl(snapshot.thumbnailUrl);

  if (options?.includeAttachment) {
    const attachment = snapshot.attachment as Record<string, unknown> | undefined;
    if (attachment && typeof attachment === "object") {
      pushUrl(attachment.url);
    }
    pushUrl(snapshot.attachmentUrl);
  }

  return urls;
}

/**
 * Extracts the direct remote attachment URL from `arena_snapshot_json`, if present.
 */
export function extractAttachmentUrlFromSnapshot(
  snapshot: Record<string, unknown> | null | undefined
): string | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const attachment = snapshot.attachment as Record<string, unknown> | undefined;
  const fromObj =
    attachment && typeof attachment === "object"
      ? asSafeHttpString(attachment.url)
      : null;
  return fromObj || asSafeHttpString(snapshot.attachmentUrl);
}

