import path from "node:path";
import {
  ArenaApiError,
  ArenaAuthError,
  ArenaForbiddenError,
  ArenaNotFoundError,
  ArenaRateLimitError,
  type Arena,
  type Block as ArenaBlock,
  type Channel as ArenaChannel,
  type User as ArenaUser,
} from "@aredotna/sdk";
import { and, asc, eq, gte, isNotNull, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { ensureDefaultLocalOwner } from "@/db/migrate";
import {
  blocks,
  channels,
  connections,
  dismissedFollowedChannels,
  users,
} from "@/db/schema";
import { slugifyTitle } from "@/lib/db-bootstrap";
import { resolveArenaTokenForUser } from "@/lib/arena-credentials";
import {
  parseArenaTimestamp,
  resolveCanonicalBlockTimestamps,
  resolveCanonicalChannelTimestamps,
  resolveCanonicalConnectionTime,
  SYNC_STAMP_REPAIR_WINDOW_MS,
} from "@/lib/arena-timestamps";
import {
  buildArenaBlockUrl,
  buildArenaChannelUrl,
  mapArenaBlockType,
  mapArenaVisibility,
  parseArenaInput,
} from "@/lib/arena-bridge-parser";
import {
  getRedisUrl,
  getSharedArenaRateLimiter,
  InMemoryTokenBucket,
  resolveRateLimitIdentity,
} from "@/lib/arena-ratelimit";
import {
  createArenaV3Client,
  createArenaV3ClientForUser,
  DEFAULT_INTERACTIVE_PER,
  type ArenaV3Client,
} from "@/lib/arena-v3-client";
import {
  detectArenaRemoteCollaboratorCanAdd,
  upsertChannelCollaborator,
} from "@/lib/channel-collaborators";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { inferCanonicalBlockClassification } from "@/lib/block-media";
import { sanitizeEmbedHtml, scrapeUrl, ssrfSafeFetch } from "@/lib/scraper";
import {
  readMediaFile,
  storeMediaBuffer,
  verifyMediaFileSha256,
} from "@/lib/storage";
import {
  CANONICAL_POSITION_ORDER_VERSION,
  isBlockSyncUpToDate,
  isChannelSyncUpToDate,
  mapArenaPositionToLocalPosition,
  parseIsoTimestampMs,
} from "@/lib/sync-dedupe";
import type {
  ArenaRemoteUserProfile,
  BlockSummary,
  BridgeInspectResponse,
  BridgeJobProgress,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
  BridgeSyncMode,
  ChannelSummary,
  RemoteArenaChannelRef,
} from "@/lib/types";

import { BLOCK_REPAIR_VERSION } from "@/lib/block-repair";
import { isSafeHttpUrl, toMediaUrl } from "@/lib/media-url";

if (typeof window !== "undefined") {
  throw new Error("arena-bridge-core must never be imported in client code.");
}

const MAX_RETRY_ATTEMPTS = 3;
const MAX_IMAGE_MIRROR_BYTES = 50 * 1024 * 1024;
const MAX_ATTACHMENT_MIRROR_BYTES = 50 * 1024 * 1024;

export { getRedisUrl, InMemoryTokenBucket };

export function isArenaWriteEnabled(): boolean {
  return Boolean(process.env.ARENA_ACCESS_TOKEN?.trim());
}

function getArenaToken(): string | undefined {
  const token = process.env.ARENA_ACCESS_TOKEN?.trim();
  return token && token.length > 0 ? token : undefined;
}

/**
 * Returns an `@aredotna/sdk` instance backed by Pass 9's `createArenaV3Fetch`
 * middleware (mandatory `User-Agent`, dual-bucket Redis rate limiter, and
 * PostgreSQL/memory `ETag` + `Cache-Control` caching).
 */
export function createServerArenaClient(tokenOverride?: string | null): Arena {
  const token = tokenOverride?.trim() || getArenaToken();
  return createArenaV3Client({ token }).sdk;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getDefaultLimiterIdentity() {
  const hasToken = Boolean(getArenaToken());
  return resolveRateLimitIdentity({
    source: hasToken ? "server" : "none",
    hasToken,
  });
}

export async function acquireArenaRateLimitSlot(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET"
): Promise<void> {
  await getSharedArenaRateLimiter().acquireSlot(
    getDefaultLimiterIdentity(),
    method
  );
}

export async function recordArenaRateLimitPause(waitMs: number): Promise<void> {
  await getSharedArenaRateLimiter().recordPause(
    getDefaultLimiterIdentity(),
    "read-minute",
    waitMs
  );
}

export function computeRetryDelayMs(
  error: ArenaRateLimitError,
  attempt: number
): number {
  if (error.retryAfter instanceof Date) {
    const delta = error.retryAfter.getTime() - Date.now();
    if (delta > 0) {
      return Math.min(delta + 250, 60_000);
    }
  }

  const reset = error.rateLimit?.reset;
  if (reset instanceof Date) {
    const delta = reset.getTime() - Date.now();
    if (delta > 0) {
      return Math.min(delta + 250, 60_000);
    }
  }

  // Exponential backoff with small jitter
  const base = 1500 * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * 400);
  return Math.min(base + jitter, 60_000);
}

/**
 * Backwards-compatible wrapper for legacy callers invoking raw SDK functions
 * outside `createArenaV3Client`.
 */
export async function withArenaRateLimit<T>(fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= MAX_RETRY_ATTEMPTS; attempt++) {
    await acquireArenaRateLimitSlot();
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (error instanceof ArenaRateLimitError && attempt < MAX_RETRY_ATTEMPTS) {
        const waitMs = computeRetryDelayMs(error, attempt);
        await recordArenaRateLimitPause(waitMs);
        await sleep(waitMs);
        continue;
      }
      throw error;
    }
  }

  throw lastError;
}

function getChannelOwnerSlug(channel: ArenaChannel): string {
  return channel.owner.slug || "arena";
}

function getChannelOwnerName(channel: ArenaChannel): string {
  return channel.owner.name || channel.owner.slug || "Are.na";
}

export function normalizeRemoteChannel(
  channel: ArenaChannel
): BridgeRemoteChannelPreview {
  const ownerSlug = getChannelOwnerSlug(channel);
  const rawCapabilities = channel as unknown as {
    status?: string | null;
    open?: boolean | null;
    can?: { add_to?: boolean | null } | null;
    abilities?: { add_to?: boolean | null } | null;
  };
  const normalizedCan =
    rawCapabilities.can ?? rawCapabilities.abilities ?? null;
  const canAddBlocks = detectArenaRemoteCollaboratorCanAdd({
    visibility: channel.visibility,
    status: rawCapabilities.status,
    open: rawCapabilities.open,
    can: rawCapabilities.can,
    abilities: rawCapabilities.abilities,
  });
  return {
    arenaChannelId: channel.id,
    slug: channel.slug,
    title: channel.title,
    descriptionMd: channel.description?.markdown ?? null,
    visibility: mapArenaVisibility(channel.visibility),
    ownerName: getChannelOwnerName(channel),
    ownerSlug,
    ownerArenaUserId:
      typeof channel.owner?.id === "number" ? channel.owner.id : null,
    blockCount: channel.counts?.blocks ?? 0,
    totalContents: channel.counts?.contents ?? 0,
    arenaUrl: buildArenaChannelUrl(channel.slug, ownerSlug),
    createdAt: channel.created_at ?? null,
    updatedAt: channel.updated_at,
    can: normalizedCan,
    canAddBlocks,
  };
}

export function normalizeRemoteChannelRef(
  channel: ArenaChannel
): RemoteArenaChannelRef {
  const ownerSlug = getChannelOwnerSlug(channel);
  const blockCount =
    typeof channel.counts?.blocks === "number"
      ? channel.counts.blocks
      : typeof channel.counts?.contents === "number"
        ? channel.counts.contents
        : null;
  return {
    id: channel.id,
    slug: channel.slug,
    title: channel.title,
    ownerUsername: ownerSlug,
    visibility: mapArenaVisibility(channel.visibility),
    url: buildArenaChannelUrl(channel.slug, ownerSlug),
    ...(blockCount !== null ? { blockCount } : {}),
  };
}

function readArenaTextField(
  field: { markdown?: string | null; plain?: string | null } | null | undefined
): string | null {
  const md = typeof field?.markdown === "string" ? field.markdown.trim() : "";
  if (md) return md;
  const plain = typeof field?.plain === "string" ? field.plain.trim() : "";
  return plain || null;
}

function readArenaEmbedPayload(
  block: ArenaBlock
): { html?: string | null; thumbnail_url?: string | null; source_url?: string | null; url?: string | null } | null {
  const raw = (block as unknown as { embed?: unknown }).embed;
  if (!raw || typeof raw !== "object") return null;
  return raw as {
    html?: string | null;
    thumbnail_url?: string | null;
    source_url?: string | null;
    url?: string | null;
  };
}

function isGifMediaHint(
  contentType: string | null | undefined,
  ...candidates: Array<string | null | undefined>
): boolean {
  if (contentType && contentType.toLowerCase().includes("image/gif")) {
    return true;
  }
  return candidates.some(
    (value) => typeof value === "string" && /\.gif(?:$|\?|#)/i.test(value.trim())
  );
}

function readArenaImageUrls(block: ArenaBlock): {
  preview: string | null;
  thumb: string | null;
  small: string | null;
  square: string | null;
  original: string | null;
  alt: string | null;
  contentType: string | null;
  filename: string | null;
  isAnimatedGif: boolean;
  orderedCandidates: string[];
} {
  const img = (
    block as unknown as {
      image?: {
        src?: string | null;
        alt_text?: string | null;
        content_type?: string | null;
        filename?: string | null;
        large?: { src?: string | null } | null;
        medium?: { src?: string | null } | null;
        small?: { src?: string | null } | null;
        square?: { src?: string | null } | null;
      } | null;
    }
  ).image;
  const contentType =
    typeof img?.content_type === "string" && img.content_type.trim()
      ? img.content_type.trim()
      : null;
  const filename =
    typeof img?.filename === "string" && img.filename.trim()
      ? img.filename.trim()
      : null;
  const isAnimatedGif = isGifMediaHint(contentType, filename, img?.src);

  // Are.na v3 resized variants (large/medium/square) are static crops; preserve
  // `image.src` first for animated GIFs so animation plays directly in grids & lightbox.
  const orderedRaw = isAnimatedGif
    ? [img?.src, img?.large?.src, img?.medium?.src, img?.small?.src, img?.square?.src]
    : [img?.src, img?.large?.src, img?.medium?.src, img?.small?.src];
  const orderedCandidates = Array.from(
    new Set(
      orderedRaw.filter(
        (u): u is string => typeof u === "string" && isSafeHttpUrl(u.trim())
      ).map((u) => u.trim())
    )
  );

  const preview = isAnimatedGif
    ? (img?.src ?? img?.large?.src ?? img?.medium?.src ?? img?.small?.src ?? null)
    : (img?.large?.src ?? img?.medium?.src ?? img?.src ?? img?.small?.src ?? null);
  const thumb = isAnimatedGif
    ? (img?.src ?? preview ?? null)
    : (img?.square?.src ?? img?.medium?.src ?? img?.small?.src ?? preview ?? null);
  const small =
    typeof img?.small?.src === "string" && isSafeHttpUrl(img.small.src.trim())
      ? img.small.src.trim()
      : null;
  const square =
    typeof img?.square?.src === "string" && isSafeHttpUrl(img.square.src.trim())
      ? img.square.src.trim()
      : null;
  return {
    preview,
    thumb,
    small,
    square,
    original: img?.src ?? preview,
    alt: img?.alt_text ?? null,
    contentType,
    filename,
    isAnimatedGif,
    orderedCandidates,
  };
}

export function normalizeRemoteBlock(
  block: ArenaBlock
): BridgeRemoteBlockPreview {
  const mappedType = mapArenaBlockType(block.type);
  const rawTypeLower = String(block.type ?? "").toLowerCase();
  const embed = readArenaEmbedPayload(block);
  const img = readArenaImageUrls(block);
  const title =
    block.title ??
    block.source?.title ??
    (block.type === "Attachment" ? block.attachment?.filename ?? null : null);
  const rawDescriptionMd = readArenaTextField(block.description);
  const rawSourceUrl =
    block.source?.url ?? embed?.source_url ?? embed?.url ?? null;

  let rawContentMd: string | null = null;
  let previewImageUrl: string | null = img.preview;
  let thumbnailUrl: string | null = img.thumb;
  let attachmentUrl: string | null = null;
  let attachmentFilename: string | null = null;
  let attachmentContentType: string | null = null;
  let attachmentFileSize: number | null = null;
  let rawEmbedHtml: string | null = embed?.html
    ? sanitizeEmbedHtml(embed.html, title ?? "Embedded media")
    : null;

  const contentField = (
    block as unknown as {
      content?: { markdown?: string | null; plain?: string | null } | null;
    }
  ).content;

  if (
    rawTypeLower === "text" ||
    rawTypeLower === "link" ||
    rawTypeLower === "embed" ||
    rawTypeLower === "media"
  ) {
    rawContentMd = readArenaTextField(contentField);
  }

  if (block.type === "Attachment") {
    attachmentUrl =
      block.attachment?.url && isSafeHttpUrl(block.attachment.url)
        ? block.attachment.url
        : null;
    attachmentFilename = block.attachment?.filename ?? null;
    attachmentContentType = block.attachment?.content_type ?? null;
    attachmentFileSize = block.attachment?.file_size ?? null;
  }

  if (rawTypeLower === "embed" || rawTypeLower === "media") {
    previewImageUrl = previewImageUrl ?? embed?.thumbnail_url ?? null;
    thumbnailUrl = thumbnailUrl ?? embed?.thumbnail_url ?? previewImageUrl;
  }

  const effectiveMime =
    attachmentContentType ?? (block.type === "Image" ? img.contentType : null);
  const effectiveFileHint =
    block.type === "Attachment"
      ? (attachmentUrl ?? previewImageUrl)
      : (img.original ?? previewImageUrl);

  const classified = inferCanonicalBlockClassification({
    type: mappedType,
    rawArenaType: String(block.type ?? ""),
    title,
    sourceUrl: rawSourceUrl,
    embedHtml: rawEmbedHtml,
    mimeType: effectiveMime,
    localFilePath: effectiveFileHint,
    thumbFilePath: thumbnailUrl,
    contentMd: rawContentMd,
    descriptionMd: rawDescriptionMd,
  });

  const finalType: Exclude<BridgeRemoteBlockPreview["type"], never> =
    classified.type === "Channel" ? mappedType : classified.type;
  rawEmbedHtml = classified.embedHtml;

  return {
    arenaBlockId: block.id,
    type: finalType,
    rawArenaType: block.type,
    title,
    descriptionMd: classified.descriptionMd,
    contentMd: classified.contentMd,
    sourceUrl: classified.sourceUrl,
    previewImageUrl,
    thumbnailUrl,
    smallImageUrl: img.small,
    squareImageUrl: img.square,
    imageContentType: img.contentType,
    attachmentUrl,
    attachmentFilename,
    attachmentContentType,
    attachmentFileSize,
    embedHtml: rawEmbedHtml,
    authorName: block.user?.name || block.user?.slug || "Are.na",
    authorSlug: block.user?.slug || "arena",
    arenaAuthorId: typeof block.user?.id === "number" ? block.user.id : null,
    arenaUrl: buildArenaBlockUrl(block.id),
    state: block.state,
    position: block.connection?.position ?? null,
    pinned: Boolean(block.connection?.pinned),
    createdAt: block.created_at ?? null,
    connectedAt: block.connection?.connected_at ?? null,
    updatedAt: block.updated_at,
  };
}

export async function fetchRemoteBlockConnectionsSafe(
  client: ArenaV3Client,
  blockId: number,
  options?: { maxPages?: number; per?: number }
): Promise<RemoteArenaChannelRef[]> {
  const maxPages = Math.min(5, Math.max(1, options?.maxPages ?? 3));
  const per = Math.min(100, Math.max(1, options?.per ?? 50));
  const collected: RemoteArenaChannelRef[] = [];
  const seen = new Set<number>();

  try {
    for (let page = 1; page <= maxPages; page += 1) {
      const response = await client.blocks.connections(blockId, {
        page,
        per,
      });
      const items = response.data ?? [];
      for (const ch of items) {
        const ref = normalizeRemoteChannelRef(ch);
        if (!seen.has(ref.id)) {
          seen.add(ref.id);
          collected.push(ref);
        }
      }
      if (!response.meta?.has_more_pages || items.length === 0) {
        break;
      }
    }
    return collected;
  } catch {
    return collected;
  }
}

export function remotePreviewToBlockSummary(
  preview: BridgeRemoteBlockPreview
): BlockSummary {
  const nowIso = new Date().toISOString();
  const createdIso = preview.createdAt || preview.updatedAt || nowIso;
  const updatedIso = preview.updatedAt || createdIso;
  const authorSlug = (preview.authorSlug || preview.authorName || "arena")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "arena";

  const fallbackMediaUrls = Array.from(
    new Set(
      [preview.previewImageUrl, preview.thumbnailUrl].filter(
        (u): u is string => typeof u === "string" && isSafeHttpUrl(u)
      )
    )
  );

  const localFilePath =
    preview.type === "Attachment" && preview.attachmentUrl
      ? preview.attachmentUrl
      : preview.previewImageUrl || preview.thumbnailUrl || null;
  const thumbFilePath = preview.thumbnailUrl || preview.previewImageUrl || null;
  const mimeType =
    preview.type === "Attachment"
      ? preview.attachmentContentType || preview.imageContentType || null
      : preview.imageContentType || preview.attachmentContentType || null;

  return {
    id: `arena-${preview.arenaBlockId}`,
    authorId: `arena-remote-${authorSlug}`,
    authorUsername: authorSlug,
    authorFullName: preview.authorName || authorSlug,
    type: preview.type,
    origin: "arena_bridged",
    title: preview.title,
    descriptionMd: preview.descriptionMd,
    contentMd: preview.contentMd,
    sourceUrl: preview.sourceUrl,
    embedHtml: preview.embedHtml,
    altText: null,
    localFilePath,
    thumbFilePath,
    smallImageUrl: preview.smallImageUrl ?? null,
    squareImageUrl: preview.squareImageUrl ?? null,
    fallbackMediaUrls,
    mimeType,
    fileSizeBytes: preview.attachmentFileSize ?? null,
    width: null,
    height: null,
    linkedChannelId: null,
    linkedChannel: null,
    arenaBlockId: preview.arenaBlockId,
    arenaSourceUrl: preview.arenaUrl || buildArenaBlockUrl(preview.arenaBlockId),
    syncState: "synced",
    localVerifiedSha256: null,
    onlinePrunedAt: null,
    protectFromPrune: false,
    createdAt: createdIso,
    updatedAt: updatedIso,
    ownership: "external_arena",
    canEdit: false,
    canDelete: false,
    canShield: false,
    canPushToArena: false,
  };
}

export async function hydrateRemoteChannelPreviews(
  channelsList: ChannelSummary[],
  options?: {
    actorUserId?: string | null;
    maxChannels?: number;
    perChannel?: number;
    concurrency?: number;
  }
): Promise<Map<string, BlockSummary[]>> {
  const result = new Map<string, BlockSummary[]>();
  const maxChannels = Math.min(24, Math.max(1, options?.maxChannels ?? 12));
  const perChannel = Math.min(6, Math.max(1, options?.perChannel ?? 3));
  const concurrency = Math.min(6, Math.max(1, options?.concurrency ?? 4));

  const targets = channelsList
    .filter(
      (ch) =>
        (ch.previewBlocks?.length ?? 0) === 0 &&
        ch.blockCount > 0 &&
        Boolean(ch.arenaSlug || ch.slug)
    )
    .slice(0, maxChannels);

  if (targets.length === 0) return result;

  const client = await createArenaV3ClientForUser(options?.actorUserId ?? null, {
    mode: "interactive",
  });

  let cursor = 0;
  const workerCount = Math.min(concurrency, targets.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < targets.length) {
        const ch = targets[cursor++];
        const targetSlug = ch.arenaSlug || ch.slug;
        try {
          const contents = await client.channels.contents(targetSlug, {
            page: 1,
            per: perChannel + 2,
            sort: "position_desc",
          });
          const previews: BlockSummary[] = [];
          for (const item of contents.data ?? []) {
            if (item.type === "Channel") continue;
            previews.push(remotePreviewToBlockSummary(normalizeRemoteBlock(item)));
            if (previews.length >= perChannel) break;
          }
          if (previews.length > 0) {
            result.set(ch.id, previews);
          }
        } catch {
          // Soft-fail individual channel preview fetches so profile stays responsive
        }
      }
    })
  );

  return result;
}

export async function inspectRemoteUserBlocks(
  slug: string,
  options?: {
    page?: number;
    per?: number;
    actorUserId?: string | null;
  }
): Promise<{
  blocks: BlockSummary[];
  totalCount: number;
  hasMorePages: boolean;
}> {
  const page = Math.max(1, options?.page ?? 1);
  const per = Math.min(100, Math.max(1, options?.per ?? 48));
  const client = await createArenaV3ClientForUser(options?.actorUserId ?? null, {
    mode: "interactive",
  });

  const contents = await client.users.contents(slug, {
    type: "Block",
    page,
    per,
  });

  const mapped: BlockSummary[] = [];
  for (const item of contents.data ?? []) {
    if (item.type === "Channel") continue;
    mapped.push(remotePreviewToBlockSummary(normalizeRemoteBlock(item)));
  }

  return {
    blocks: mapped,
    totalCount: contents.meta?.total_count ?? mapped.length,
    hasMorePages: Boolean(contents.meta?.has_more_pages),
  };
}

const REMOTE_CONNECTIONS_HYDRATE_TIMEOUT_MS = 4_500;

export async function hydrateAndPersistRemoteBlockConnections(params: {
  arenaBlockId: number;
  localBlockId?: string | null;
  existingSnapshot?: Record<string, unknown> | null;
  actorUserId?: string | null;
}): Promise<RemoteArenaChannelRef[]> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const client = await createArenaV3ClientForUser(params.actorUserId ?? null, {
      mode: "interactive",
    });

    const remoteConnections = await Promise.race([
      fetchRemoteBlockConnectionsSafe(client, params.arenaBlockId, {
        maxPages: 3,
        per: 50,
      }),
      new Promise<RemoteArenaChannelRef[]>((resolve) => {
        timer = setTimeout(() => resolve([]), REMOTE_CONNECTIONS_HYDRATE_TIMEOUT_MS);
      }),
    ]);

    if (params.localBlockId && !isDemoModeEnabled()) {
      const nextSnapshot: Record<string, unknown> = {
        ...(params.existingSnapshot && typeof params.existingSnapshot === "object"
          ? params.existingSnapshot
          : {}),
        remoteConnections,
        remoteConnectionsHydratedAt: new Date().toISOString(),
      };
      await db
        .update(blocks)
        .set({ arenaSnapshotJson: nextSnapshot })
        .where(eq(blocks.id, params.localBlockId))
        .catch(() => undefined);
    }

    return remoteConnections;
  } catch {
    return [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function inspectChannelBySlugOrId(
  client: ArenaV3Client,
  slugOrId: string | number,
  rawQuery: string,
  page: number,
  per: number,
  writeEnabled: boolean
): Promise<BridgeInspectResponse> {
  let channel: ArenaChannel;
  let contents: Awaited<ReturnType<ArenaV3Client["channels"]["contents"]>>;
  if (typeof slugOrId === "string") {
    [channel, contents] = await Promise.all([
      client.channels.get(slugOrId),
      client.channels.contents(slugOrId, {
        page,
        per,
        sort: "position_desc",
      }),
    ]);
  } else {
    channel = await client.channels.get(slugOrId);
    contents = await client.channels.contents(channel.slug, {
      page,
      per,
      sort: "position_desc",
    });
  }

  const blocksList: BridgeRemoteBlockPreview[] = [];
  const nestedChannels: BridgeRemoteChannelPreview[] = [];

  for (const item of contents.data ?? []) {
    if (item.type === "Channel") {
      nestedChannels.push(normalizeRemoteChannel(item));
    } else {
      blocksList.push(normalizeRemoteBlock(item));
    }
  }

  return {
    kind: "channel",
    query: rawQuery,
    writeEnabled,
    channel: normalizeRemoteChannel(channel),
    blocks: blocksList,
    channels: nestedChannels,
    meta: {
      page: contents.meta?.current_page ?? page,
      per: contents.meta?.per_page ?? per,
      totalCount: contents.meta?.total_count ?? blocksList.length,
      hasMorePages: Boolean(contents.meta?.has_more_pages),
    },
  };
}

async function inspectBlockById(
  client: ArenaV3Client,
  blockId: number,
  rawQuery: string,
  writeEnabled: boolean
): Promise<BridgeInspectResponse> {
  const block = await client.blocks.get(blockId);
  const remoteConnections = await fetchRemoteBlockConnectionsSafe(client, block.id);

  return {
    kind: "block",
    query: rawQuery,
    writeEnabled,
    channel: null,
    blocks: [normalizeRemoteBlock(block)],
    channels: [],
    remoteConnections,
    meta: {
      page: 1,
      per: 1,
      totalCount: 1,
      hasMorePages: false,
    },
  };
}

function normalizeBridgeUser(user: ArenaUser): ArenaRemoteUserProfile {
  const slug = user.slug || String(user.id);
  const avatarUrl =
    typeof user.avatar === "string" && /^https?:\/\//i.test(user.avatar)
      ? user.avatar
      : null;
  return {
    arenaUserId: user.id,
    slug,
    name: user.name || slug,
    initials: user.initials || (user.name || slug).slice(0, 2).toUpperCase(),
    avatarUrl,
    bioMd: user.bio?.markdown?.trim() || user.bio?.plain?.trim() || null,
    bioPlain: user.bio?.plain?.trim() || user.bio?.markdown?.trim() || null,
    badge: user.badge ?? null,
    tier: user.tier ?? null,
    channelCount: user.counts?.channels ?? 0,
    followerCount: user.counts?.followers ?? 0,
    followingCount: user.counts?.following ?? 0,
    arenaUrl: `https://www.are.na/${encodeURIComponent(slug)}`,
  };
}

async function inspectUserBySlug(
  client: ArenaV3Client,
  slug: string,
  rawQuery: string,
  page: number,
  per: number,
  writeEnabled: boolean
): Promise<BridgeInspectResponse> {
  const [user, contents] = await Promise.all([
    client.users.get(slug),
    client.users.contents(slug, {
      page,
      per,
      type: "Channel",
    }),
  ]);

  const blocksList: BridgeRemoteBlockPreview[] = [];
  const channelsList: BridgeRemoteChannelPreview[] = [];

  for (const item of contents.data ?? []) {
    if (item.type === "Channel") {
      channelsList.push(normalizeRemoteChannel(item));
    } else {
      blocksList.push(normalizeRemoteBlock(item));
    }
  }

  return {
    kind: "user",
    query: rawQuery,
    writeEnabled,
    channel: null,
    user: normalizeBridgeUser(user),
    blocks: blocksList,
    channels: channelsList,
    meta: {
      page: contents.meta?.current_page ?? page,
      per: contents.meta?.per_page ?? per,
      totalCount: contents.meta?.total_count ?? channelsList.length,
      hasMorePages: Boolean(contents.meta?.has_more_pages),
    },
  };
}

async function inspectLocalVaultTarget(params: {
  parsed: ReturnType<typeof parseArenaInput>;
  page: number;
  per: number;
  actorUserId: string | null;
  writeEnabled: boolean;
}): Promise<BridgeInspectResponse | null> {
  const { parsed, page, per, actorUserId, writeEnabled } = params;
  if (
    parsed.kind !== "block" &&
    parsed.kind !== "channel" &&
    parsed.kind !== "numeric"
  ) {
    return null;
  }

  if (isDemoModeEnabled()) {
    const { inspectDemoLocalArenaTarget } = await import("@/lib/demo-store");
    return inspectDemoLocalArenaTarget({
      kind: parsed.kind,
      slug: parsed.kind === "channel" ? parsed.slug : undefined,
      id:
        parsed.kind === "block"
          ? parsed.blockId
          : parsed.kind === "numeric"
            ? parsed.id
            : undefined,
      query: parsed.raw,
      page,
      per,
      writeEnabled,
    });
  }

  const canSeeChannel = (ch: {
    visibility: string;
    ownerId: string;
  }): boolean =>
    ch.visibility !== "private" ||
    (actorUserId !== null && ch.ownerId === actorUserId);

  const toPreviewFromRow = (row: {
    block: typeof blocks.$inferSelect;
    authorUsername: string;
    authorFullName: string | null;
    authorArenaUserId: number | null;
    position?: number | null;
    isPinned?: boolean;
    connectedAt?: Date | null;
  }): BridgeRemoteBlockPreview => {
    const b = row.block;
    const arenaId = b.arenaBlockId ?? 0;
    const blockType = b.type === "Channel" ? "Link" : b.type;
    return {
      arenaBlockId: arenaId,
      type: blockType,
      rawArenaType: blockType,
      title: b.title,
      descriptionMd: b.descriptionMd,
      contentMd: b.contentMd,
      sourceUrl: b.sourceUrl,
      thumbnailUrl: toMediaUrl(b.thumbFilePath || b.localFilePath),
      previewImageUrl: toMediaUrl(b.localFilePath || b.thumbFilePath),
      imageContentType: b.mimeType?.startsWith("image/") ? b.mimeType : null,
      attachmentUrl:
        b.type === "Attachment" ? toMediaUrl(b.localFilePath) : null,
      attachmentFilename:
        b.type === "Attachment" ? b.title || b.localFilePath : null,
      attachmentContentType: b.mimeType,
      attachmentFileSize: b.fileSizeBytes,
      embedHtml: b.embedHtml,
      authorName: row.authorFullName || row.authorUsername,
      authorSlug: row.authorUsername,
      arenaAuthorId: row.authorArenaUserId,
      arenaUrl: b.arenaSourceUrl || buildArenaBlockUrl(arenaId),
      state: "Available",
      position: row.position ?? null,
      pinned: Boolean(row.isPinned),
      createdAt: b.createdAt.toISOString(),
      connectedAt: row.connectedAt ? row.connectedAt.toISOString() : null,
      updatedAt: b.updatedAt.toISOString(),
    };
  };

  const matchBlock = async (
    arenaId: number
  ): Promise<BridgeInspectResponse | null> => {
    const [row] = await db
      .select({
        block: blocks,
        authorUsername: users.username,
        authorFullName: users.fullName,
        authorArenaUserId: users.arenaUserId,
      })
      .from(blocks)
      .innerJoin(users, eq(blocks.authorId, users.id))
      .where(eq(blocks.arenaBlockId, arenaId))
      .limit(1);

    if (!row) return null;

    const connRows = await db
      .select({
        channelId: channels.id,
        ownerId: channels.ownerId,
        visibility: channels.visibility,
        arenaChannelId: channels.arenaChannelId,
        arenaSlug: channels.arenaSlug,
        slug: channels.slug,
        title: channels.title,
        ownerUsername: users.username,
        ownerFullName: users.fullName,
      })
      .from(connections)
      .innerJoin(channels, eq(connections.channelId, channels.id))
      .innerJoin(users, eq(channels.ownerId, users.id))
      .where(eq(connections.blockId, row.block.id));

    const visibleConns = connRows.filter((c) => canSeeChannel(c));
    // Never leak a block that only exists inside another user's private channel
    if (
      connRows.length > 0 &&
      visibleConns.length === 0 &&
      row.block.authorId !== actorUserId
    ) {
      return null;
    }

    const remoteConnections: RemoteArenaChannelRef[] = visibleConns
      .filter((c) => typeof c.arenaChannelId === "number")
      .map((c) => ({
        id: c.arenaChannelId!,
        slug: c.arenaSlug || c.slug,
        title: c.title,
        visibility: c.visibility,
        ownerUsername: c.ownerUsername,
        url: buildArenaChannelUrl(c.ownerUsername, c.arenaSlug || c.slug),
      }));

    return {
      kind: "block",
      query: parsed.raw,
      writeEnabled,
      servedFromLocalCache: true,
      localLastSyncedAt: row.block.updatedAt.toISOString(),
      channel: null,
      blocks: [toPreviewFromRow(row)],
      channels: [],
      remoteConnections,
    };
  };

  const matchChannel = async (
    slugOrId: string | number,
    ownerSlug?: string | null
  ): Promise<BridgeInspectResponse | null> => {
    const normalizedSlug =
      typeof slugOrId === "string" ? slugOrId.trim().toLowerCase() : null;
    const condition =
      typeof slugOrId === "number"
        ? eq(channels.arenaChannelId, slugOrId)
        : or(
            sql`lower(${channels.arenaSlug}) = ${normalizedSlug}`,
            sql`lower(${channels.slug}) = ${normalizedSlug}`
          );

    const chRows = await db
      .select({
        channel: channels,
        ownerUsername: users.username,
        ownerFullName: users.fullName,
        ownerArenaUserId: users.arenaUserId,
      })
      .from(channels)
      .innerJoin(users, eq(channels.ownerId, users.id))
      .where(condition)
      .limit(10);

    const visibleMatches = chRows.filter(
      (row) =>
        typeof row.channel.arenaChannelId === "number" &&
        Boolean(row.channel.lastSyncedAt) &&
        canSeeChannel(row.channel)
    );

    const normalizedOwner = ownerSlug?.trim().toLowerCase() || null;
    const chRow =
      (normalizedOwner
        ? visibleMatches.find(
            (row) => row.ownerUsername.toLowerCase() === normalizedOwner
          )
        : undefined) ?? visibleMatches[0];

    if (!chRow || typeof chRow.channel.arenaChannelId !== "number" || !chRow.channel.lastSyncedAt) {
      return null;
    }

    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(connections)
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .where(eq(connections.channelId, chRow.channel.id));

    const totalCount = Number(countRow?.count ?? 0);
    const offset = (page - 1) * per;

    const itemRows = await db
      .select({
        block: blocks,
        authorUsername: users.username,
        authorFullName: users.fullName,
        authorArenaUserId: users.arenaUserId,
        position: connections.position,
        isPinned: connections.isPinned,
        connectedAt: connections.connectedAt,
      })
      .from(connections)
      .innerJoin(blocks, eq(connections.blockId, blocks.id))
      .innerJoin(users, eq(blocks.authorId, users.id))
      .where(eq(connections.channelId, chRow.channel.id))
      .orderBy(asc(connections.position))
      .limit(per)
      .offset(offset);

    const slug = chRow.channel.arenaSlug || chRow.channel.slug;
    const preview: BridgeRemoteChannelPreview = {
      arenaChannelId: chRow.channel.arenaChannelId,
      slug,
      title: chRow.channel.title,
      descriptionMd: chRow.channel.descriptionMd,
      visibility: chRow.channel.visibility,
      ownerName: chRow.ownerFullName || chRow.ownerUsername,
      ownerSlug: chRow.ownerUsername,
      ownerArenaUserId: chRow.ownerArenaUserId,
      blockCount: totalCount,
      totalContents: totalCount,
      arenaUrl: buildArenaChannelUrl(chRow.ownerUsername, slug),
      createdAt: chRow.channel.createdAt.toISOString(),
      updatedAt: chRow.channel.updatedAt.toISOString(),
    };

    return {
      kind: "channel",
      query: parsed.raw,
      writeEnabled,
      servedFromLocalCache: true,
      localLastSyncedAt: chRow.channel.lastSyncedAt.toISOString(),
      channel: preview,
      blocks: itemRows
        .filter((r) => typeof r.block.arenaBlockId === "number")
        .map((r) => toPreviewFromRow(r)),
      channels: [],
      meta: {
        page,
        per,
        totalCount,
        hasMorePages: offset + per < totalCount,
      },
    };
  };

  if (parsed.kind === "block") {
    return matchBlock(parsed.blockId);
  }
  if (parsed.kind === "channel") {
    return matchChannel(parsed.slug, parsed.ownerSlug);
  }
  if (parsed.kind === "numeric") {
    return (await matchBlock(parsed.id)) ?? (await matchChannel(parsed.id));
  }
  return null;
}

/**
 * Inspects any Are.na channel URL, block URL, user URL/@handle, slug, bare numeric ID, or search query
 * via Pass 9's `ArenaV3Client` (dual-bucket limiter + ETag/Cache-Control cache + User-Agent).
 * Serves already-synced channels and blocks directly from the local vault with zero Are.na API calls
 * unless `refresh: true` is explicitly requested.
 */
export async function inspectArenaTarget(
  rawInput: string,
  options?: {
    page?: number;
    per?: number;
    actorUserId?: string | null;
    refresh?: boolean;
    clientOverride?: ArenaV3Client;
  }
): Promise<BridgeInspectResponse> {
  const page = Math.max(1, Math.min(options?.page ?? 1, 100));
  const per = Math.max(1, Math.min(options?.per ?? DEFAULT_INTERACTIVE_PER, 50));
  const parsed = parseArenaInput(rawInput);

  if (!options?.refresh) {
    const resolvedToken = options?.clientOverride
      ? { token: "override", scope: options.clientOverride.writeEnabled ? "write" : "read" }
      : await resolveArenaTokenForUser(options?.actorUserId ?? null);
    const localWriteEnabled = Boolean(
      resolvedToken.token && resolvedToken.scope === "write"
    );
    const localHit = await inspectLocalVaultTarget({
      parsed,
      page,
      per,
      actorUserId: options?.actorUserId ?? null,
      writeEnabled: localWriteEnabled,
    }).catch(() => null);
    if (localHit) {
      return localHit;
    }
  }

  const client =
    options?.clientOverride ??
    (await createArenaV3ClientForUser(options?.actorUserId ?? null, {
      mode: "interactive",
      bypassCache: Boolean(options?.refresh),
    }));
  const writeEnabled = client.writeEnabled;

  if (parsed.kind === "block") {
    return inspectBlockById(client, parsed.blockId, parsed.raw, writeEnabled);
  }

  if (parsed.kind === "user") {
    return inspectUserBySlug(
      client,
      parsed.slug,
      parsed.raw,
      page,
      per,
      writeEnabled
    );
  }

  if (parsed.kind === "channel") {
    try {
      return await inspectChannelBySlugOrId(
        client,
        parsed.slug,
        parsed.raw,
        page,
        per,
        writeEnabled
      );
    } catch (error) {
      // Single-segment URLs like are.na/charles-broskoski may be user profiles rather than channels
      if (error instanceof ArenaNotFoundError && !parsed.ownerSlug) {
        return inspectUserBySlug(
          client,
          parsed.slug,
          parsed.raw,
          page,
          per,
          writeEnabled
        );
      }
      throw error;
    }
  }

  if (parsed.kind === "numeric") {
    try {
      return await inspectBlockById(client, parsed.id, parsed.raw, writeEnabled);
    } catch (error) {
      if (error instanceof ArenaNotFoundError) {
        return inspectChannelBySlugOrId(
          client,
          parsed.id,
          parsed.raw,
          page,
          per,
          writeEnabled
        );
      }
      throw error;
    }
  }

  // Search query path with graceful HTTP 403 fallback to direct slug lookup
  if (!parsed.query) {
    return {
      kind: "search",
      query: "",
      writeEnabled,
      channel: null,
      blocks: [],
      channels: [],
      users: [],
    };
  }

  const searchRes = await client.search.querySafe({
    query: parsed.query,
    page,
    per,
  });

  if (!searchRes.restricted) {
    const blocksList: BridgeRemoteBlockPreview[] = [];
    const channelsList: BridgeRemoteChannelPreview[] = [];
    const usersList: ArenaRemoteUserProfile[] = [];

    for (const item of searchRes.data) {
      if (item.type === "Channel") {
        channelsList.push(normalizeRemoteChannel(item));
      } else if (item.type === "User") {
        usersList.push(normalizeBridgeUser(item));
      } else if (
        item.type === "Image" ||
        item.type === "Text" ||
        item.type === "Link" ||
        item.type === "Attachment" ||
        item.type === "Embed"
      ) {
        blocksList.push(normalizeRemoteBlock(item));
      }
    }

    return {
      kind: "search",
      query: parsed.raw,
      writeEnabled,
      channel: null,
      blocks: blocksList,
      channels: channelsList,
      users: usersList,
      meta: {
        page: searchRes.meta.current_page,
        per: searchRes.meta.per_page,
        totalCount: searchRes.meta.total_count,
        hasMorePages: searchRes.meta.has_more_pages,
      },
    };
  }

  // Graceful fallback: try direct slug lookup for the entered query before returning restricted notice
  const candidateSlug = slugifyTitle(parsed.query);
  if (candidateSlug && candidateSlug !== "channel") {
    try {
      const directChannel = await inspectChannelBySlugOrId(
        client,
        candidateSlug,
        parsed.raw,
        page,
        per,
        writeEnabled
      );
      return {
        ...directChannel,
        searchRestricted: true,
        notice:
          "Are.na v3 search requires a Premium token. Matched channel directly by slug instead.",
      };
    } catch {
      // Not a direct channel slug; return calm guidance below.
    }
  }

  return {
    kind: "search",
    query: parsed.raw,
    writeEnabled,
    searchRestricted: true,
    notice:
      searchRes.notice ??
      "Are.na v3 full-text search requires an Are.na Premium token (HTTP 403). Paste a direct Are.na channel URL (are.na/user/slug), block URL (are.na/block/12345), channel slug, or numeric ID instead.",
    channel: null,
    blocks: [],
    channels: [],
    meta: {
      page: 1,
      per,
      totalCount: 0,
      hasMorePages: false,
    },
  };
}

/**
 * Downloads a remote asset through the SSRF-safe fetcher and mirrors it into
 * `/data/media` via SHA-256 deduplicated storage.
 */
async function mirrorRemoteAsset(
  url: string,
  options?: { originalFilename?: string; maxBytes?: number; accept?: string }
) {
  const fetched = await ssrfSafeFetch(url, {
    accept: options?.accept ?? "*/*",
    maxBytes: options?.maxBytes ?? MAX_IMAGE_MIRROR_BYTES,
    timeoutMs: 25_000,
  });

  return storeMediaBuffer(fetched.body, {
    originalFilename: options?.originalFilename,
  });
}

export interface RemoteIdentityCandidate {
  id?: number | null;
  name?: string | null;
  slug?: string | null;
  username?: string | null;
}

/**
 * Pure, fail-closed ownership predicate for remote Are.na channels and blocks.
 * Returns `true` ONLY when the remote entity positively matches the local user's
 * connected Are.na identity (`myArenaUserId` or, if no numeric ID is present,
 * `myArenaSlug`). Missing/partial remote metadata or unlinked credentials ALWAYS
 * return `false` so pulled mirrors are NEVER misattributed to the local user.
 */
export function isRemoteIdentityLocalOwner(
  embeddedUser: RemoteIdentityCandidate | null | undefined,
  ownerContext?: {
    myArenaUserId?: number | null;
    myArenaSlug?: string | null;
  }
): boolean {
  if (!embeddedUser) return false;

  const remoteId =
    typeof embeddedUser.id === "number" && Number.isFinite(embeddedUser.id)
      ? embeddedUser.id
      : null;
  const myArenaUserId =
    typeof ownerContext?.myArenaUserId === "number" &&
    Number.isFinite(ownerContext.myArenaUserId)
      ? ownerContext.myArenaUserId
      : null;

  if (remoteId !== null && myArenaUserId !== null) {
    return remoteId === myArenaUserId;
  }

  const remoteSlug = (embeddedUser.slug || embeddedUser.username || "")
    .trim()
    .toLowerCase();
  const myArenaSlug = ownerContext?.myArenaSlug?.trim().toLowerCase() || "";

  if (remoteSlug && myArenaSlug) {
    return remoteSlug === myArenaSlug;
  }

  return false;
}

const EXTERNAL_ARENA_PLACEHOLDER_USERNAME = "arena-external";

/**
 * Ensures a dedicated non-owner remote contributor row (`isLocalOwner = false`)
 * exists in PostgreSQL so pulled Are.na blocks/channels with missing embedded
 * user metadata NEVER fall back to `localOwner.id`.
 */
export async function ensureExternalArenaPlaceholderUser(): Promise<string> {
  const [existing] = await db
    .select({ id: users.id, isLocalOwner: users.isLocalOwner })
    .from(users)
    .where(eq(users.username, EXTERNAL_ARENA_PLACEHOLDER_USERNAME))
    .limit(1);

  if (existing && !existing.isLocalOwner) {
    return existing.id;
  }

  const username = existing
    ? `${EXTERNAL_ARENA_PLACEHOLDER_USERNAME}-remote`
    : EXTERNAL_ARENA_PLACEHOLDER_USERNAME;

  const [created] = await db
    .insert(users)
    .values({
      username,
      fullName: "Are.na Contributor",
      isLocalOwner: false,
      role: "member",
      arenaUserId: null,
    })
    .onConflictDoNothing({ target: users.username })
    .returning({ id: users.id });

  if (created) {
    return created.id;
  }

  const [reloaded] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, username))
    .limit(1);

  if (!reloaded) {
    throw new Error("Unable to provision external Are.na contributor record.");
  }
  return reloaded.id;
}

async function upsertArenaUser(
  embeddedUser?: RemoteIdentityCandidate | null,
  options?: {
    fallbackUserId?: string;
    localOwnerId?: string;
    myArenaUserId?: number | null;
    myArenaSlug?: string | null;
    fallbackExternalUserId?: string | null;
    forceExternal?: boolean;
  }
): Promise<string> {
  const localOwnerId =
    options?.localOwnerId ??
    options?.fallbackUserId ??
    (await ensureDefaultLocalOwner()).id;

  if (
    !options?.forceExternal &&
    isRemoteIdentityLocalOwner(embeddedUser, {
      myArenaUserId: options?.myArenaUserId,
      myArenaSlug: options?.myArenaSlug,
    })
  ) {
    return localOwnerId;
  }

  const remoteId =
    typeof embeddedUser?.id === "number" && Number.isFinite(embeddedUser.id)
      ? embeddedUser.id
      : null;

  if (remoteId !== null) {
    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.arenaUserId, remoteId))
      .limit(1);

    if (existing[0]) {
      return existing[0].id;
    }
  }

  const rawHandle =
    embeddedUser?.username?.trim() ||
    embeddedUser?.slug?.trim() ||
    embeddedUser?.name?.trim() ||
    (remoteId !== null ? `arena-${remoteId}` : "");

  if (!rawHandle) {
    if (
      options?.fallbackExternalUserId &&
      options.fallbackExternalUserId !== localOwnerId
    ) {
      return options.fallbackExternalUserId;
    }
    return ensureExternalArenaPlaceholderUser();
  }

  const baseUsername = slugifyTitle(rawHandle);

  // Reuse an existing non-owner remote user with the same slug, or avoid colliding with a local owner
  const usernameTaken = await db
    .select({
      id: users.id,
      isLocalOwner: users.isLocalOwner,
      arenaUserId: users.arenaUserId,
    })
    .from(users)
    .where(eq(users.username, baseUsername))
    .limit(1);

  if (
    usernameTaken[0] &&
    !usernameTaken[0].isLocalOwner &&
    usernameTaken[0].id !== localOwnerId &&
    (remoteId === null ||
      usernameTaken[0].arenaUserId === null ||
      usernameTaken[0].arenaUserId === remoteId)
  ) {
    return usernameTaken[0].id;
  }

  const safeUsername = usernameTaken[0]
    ? `${baseUsername}-arena-${remoteId ?? Date.now().toString(36)}`
    : baseUsername;

  const [created] = await db
    .insert(users)
    .values({
      username: safeUsername,
      fullName: embeddedUser?.name || embeddedUser?.slug || null,
      isLocalOwner: false,
      role: "member",
      arenaUserId: remoteId,
    })
    .onConflictDoNothing()
    .returning({ id: users.id });

  if (created) {
    return created.id;
  }

  if (remoteId !== null) {
    const reloaded = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.arenaUserId, remoteId))
      .limit(1);
    if (reloaded[0]) {
      return reloaded[0].id;
    }
  }

  const reloadedByName = await db
    .select({ id: users.id, isLocalOwner: users.isLocalOwner })
    .from(users)
    .where(eq(users.username, safeUsername))
    .limit(1);

  if (
    reloadedByName[0] &&
    !reloadedByName[0].isLocalOwner &&
    reloadedByName[0].id !== localOwnerId
  ) {
    return reloadedByName[0].id;
  }

  if (
    options?.fallbackExternalUserId &&
    options.fallbackExternalUserId !== localOwnerId
  ) {
    return options.fallbackExternalUserId;
  }
  return ensureExternalArenaPlaceholderUser();
}

async function ensureUniqueChannelSlug(baseSlug: string): Promise<string> {
  const clean = slugifyTitle(baseSlug);
  const existing = await db
    .select({ id: channels.id })
    .from(channels)
    .where(eq(channels.slug, clean))
    .limit(1);

  if (!existing[0]) return clean;

  for (let i = 2; i <= 50; i++) {
    const candidate = `${clean}-${i}`;
    const taken = await db
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.slug, candidate))
      .limit(1);
    if (!taken[0]) return candidate;
  }

  return `${clean}-${Date.now().toString(36)}`;
}

export interface MirrorBlockOptions {
  localChannelIds?: string[];
  position?: number;
  isPinned?: boolean;
  arenaConnectionId?: number | null;
  connectedAt?: string | Date | null;
  bumpChannelUpdatedAt?: boolean;
  includeRemoteConnections?: boolean;
  prefetchedBlock?: ArenaBlock;
  actorUserId?: string | null;
  fallbackExternalAuthorId?: string | null;
  myArenaSlug?: string | null;
  forceRefresh?: boolean;
}

export interface MirrorBlockResult {
  localBlockId: string;
  arenaBlockId: number;
  type: string;
  mirroredMedia: boolean;
  connectedChannelIds: string[];
  alreadyMirrored?: boolean;
}

/**
 * Fetches a remote Are.na block via `@aredotna/sdk`, mirrors its image/attachment
 * from `images.are.na` into `/data/media`, upserts into `blocks`, and connects it
 * to the chosen local channel(s). Idempotent by `arena_block_id`: if the block is
 * already mirrored with verified local media and unchanged timestamp, reuses the
 * local vault row with ZERO Are.na API or CDN calls.
 */
export async function mirrorAndUpsertArenaBlock(
  arenaBlockId: number,
  options: MirrorBlockOptions = {}
): Promise<MirrorBlockResult> {
  const localOwner = await ensureDefaultLocalOwner();
  const connectedById = options.actorUserId ?? localOwner.id;

  // Short-circuit BEFORE making any Are.na API or CDN calls if this block is
  // already mirrored and verified locally.
  const [preExisting] = await db
    .select()
    .from(blocks)
    .where(eq(blocks.arenaBlockId, arenaBlockId))
    .limit(1);

  if (preExisting && !options.forceRefresh) {
    let hasVerifiedLocalMedia = Boolean(
      preExisting.localFilePath && preExisting.localVerifiedSha256
    );
    if (preExisting.localFilePath) {
      const diskHash = await verifyMediaFileSha256(preExisting.localFilePath);
      hasVerifiedLocalMedia = Boolean(diskHash);
      if (diskHash && diskHash !== preExisting.localVerifiedSha256) {
        await db
          .update(blocks)
          .set({ localVerifiedSha256: diskHash })
          .where(eq(blocks.id, preExisting.id));
      }
    }

    const snap =
      preExisting.arenaSnapshotJson &&
      typeof preExisting.arenaSnapshotJson === "object"
        ? (preExisting.arenaSnapshotJson as Record<string, unknown>)
        : null;
    const snapUpdatedAt =
      typeof snap?.updated_at === "string" ? snap.updated_at : null;

    const resolvedActorCredForFastPath =
      preExisting.authorId === connectedById
        ? await resolveArenaTokenForUser(options.actorUserId ?? null)
        : null;
    const prefetchedUser = options.prefetchedBlock?.user ?? null;
    const fastPathNeedsOwnerRepair =
      preExisting.authorId === connectedById &&
      !isRemoteIdentityLocalOwner(prefetchedUser, {
        myArenaUserId: resolvedActorCredForFastPath?.arenaUserId ?? null,
        myArenaSlug:
          options.myArenaSlug ??
          resolvedActorCredForFastPath?.arenaUsername ??
          null,
      }) &&
      Boolean(prefetchedUser || options.fallbackExternalAuthorId);

    if (
      isBlockSyncUpToDate({
        remoteUpdatedAt: options.prefetchedBlock?.updated_at ?? null,
        localSnapshotUpdatedAt: snapUpdatedAt,
        blockType: preExisting.type,
        hasVerifiedLocalMedia,
        forceRefresh: options.forceRefresh,
        needsOwnerRepair: fastPathNeedsOwnerRepair,
      })
    ) {
      const now = new Date();
      const rawConnectedAt =
        options.connectedAt ??
        options.prefetchedBlock?.connection?.connected_at ??
        null;
      const parsedRemoteConnectedAt = parseArenaTimestamp(rawConnectedAt);
      const canonicalConnectedAt = resolveCanonicalConnectionTime({
        remoteConnectedAt: parsedRemoteConnectedAt,
        remoteBlockCreatedAt:
          options.prefetchedBlock?.created_at ?? preExisting.createdAt,
        remoteBlockUpdatedAt:
          options.prefetchedBlock?.updated_at ?? preExisting.updatedAt,
        fallbackNow: now,
      });

      // Quietly align stored block timestamps if a prefetched remote block carries canonical dates
      if (options.prefetchedBlock) {
        const canonicalBlockTimes = resolveCanonicalBlockTimestamps({
          remoteCreatedAt: options.prefetchedBlock.created_at,
          remoteUpdatedAt: options.prefetchedBlock.updated_at,
          existingCreatedAt: preExisting.createdAt,
          existingUpdatedAt: preExisting.updatedAt,
          fallbackNow: now,
        });
        const createdDiff = Math.abs(
          preExisting.createdAt.getTime() - canonicalBlockTimes.createdAt.getTime()
        );
        const updatedDiff = Math.abs(
          preExisting.updatedAt.getTime() - canonicalBlockTimes.updatedAt.getTime()
        );
        if (createdDiff > 1000 || updatedDiff > 1000) {
          await db
            .update(blocks)
            .set({
              createdAt: canonicalBlockTimes.createdAt,
              updatedAt: canonicalBlockTimes.updatedAt,
            })
            .where(eq(blocks.id, preExisting.id));
        }
      }

      const fastRemoteConnector =
        options.prefetchedBlock?.connection?.connected_by ?? null;
      const isMirroredFastConn = Boolean(
        fastRemoteConnector || options.fallbackExternalAuthorId
      );
      const fastCreds =
        isMirroredFastConn && !resolvedActorCredForFastPath
          ? await resolveArenaTokenForUser(options.actorUserId ?? null)
          : resolvedActorCredForFastPath;
      const fastConnectionActorId = isMirroredFastConn
        ? await upsertArenaUser(fastRemoteConnector, {
            localOwnerId: connectedById,
            myArenaUserId: fastCreds?.arenaUserId ?? null,
            myArenaSlug:
              options.myArenaSlug ?? fastCreds?.arenaUsername ?? null,
            fallbackExternalUserId: options.fallbackExternalAuthorId ?? null,
          })
        : connectedById;

      const connectedChannelIds: string[] = [];
      const channelIds = Array.from(new Set(options.localChannelIds ?? []));

      for (const channelId of channelIds) {
        let targetPosition = options.position;
        if (targetPosition === undefined) {
          const [minRow] = await db
            .select({
              minPos: sql<number | null>`min(${connections.position})`,
            })
            .from(connections)
            .where(eq(connections.channelId, channelId));
          targetPosition =
            minRow?.minPos !== null && minRow?.minPos !== undefined
              ? minRow.minPos - 1
              : 0;
        }

        await db
          .insert(connections)
          .values({
            channelId,
            blockId: preExisting.id,
            connectedById: fastConnectionActorId,
            position: targetPosition,
            isPinned: Boolean(options.isPinned),
            arenaConnectionId: options.arenaConnectionId ?? null,
            localVerifiedSha256: preExisting.localVerifiedSha256,
            connectedAt: canonicalConnectedAt,
            localAddedAt: now,
          })
          .onConflictDoUpdate({
            target: [connections.channelId, connections.blockId],
            set: {
              ...(isMirroredFastConn
                ? { connectedById: fastConnectionActorId }
                : {}),
              ...(options.position !== undefined
                ? { position: options.position }
                : {}),
              ...(options.isPinned !== undefined
                ? { isPinned: options.isPinned }
                : {}),
              ...(options.arenaConnectionId !== undefined
                ? { arenaConnectionId: options.arenaConnectionId }
                : {}),
              ...(parsedRemoteConnectedAt
                ? { connectedAt: parsedRemoteConnectedAt }
                : {}),
            },
          });

        if (options.bumpChannelUpdatedAt === true) {
          await db
            .update(channels)
            .set({ updatedAt: now })
            .where(eq(channels.id, channelId));
        }

        connectedChannelIds.push(channelId);
      }

      return {
        localBlockId: preExisting.id,
        arenaBlockId,
        type: preExisting.type,
        mirroredMedia: Boolean(
          preExisting.localFilePath || preExisting.thumbFilePath
        ),
        connectedChannelIds,
        alreadyMirrored: true,
      };
    }
  }

  const client = await createArenaV3ClientForUser(options.actorUserId ?? null);

  const remoteBlock =
    options.prefetchedBlock ?? (await client.blocks.get(arenaBlockId));

  const mappedType = mapArenaBlockType(remoteBlock.type);
  const resolvedActorCred = await resolveArenaTokenForUser(
    options.actorUserId ?? null
  );
  const authorId = await upsertArenaUser(remoteBlock.user, {
    localOwnerId: connectedById,
    myArenaUserId: resolvedActorCred.arenaUserId ?? null,
    myArenaSlug: options.myArenaSlug ?? resolvedActorCred.arenaUsername ?? null,
    fallbackExternalUserId: options.fallbackExternalAuthorId ?? null,
  });
  const remoteConnections =
    options.includeRemoteConnections !== false
      ? await fetchRemoteBlockConnectionsSafe(client, remoteBlock.id)
      : [];

  const rawTypeLower = String(remoteBlock.type ?? "").toLowerCase();
  const embedPayload = readArenaEmbedPayload(remoteBlock);
  const remoteImg = readArenaImageUrls(remoteBlock);
  const contentField = (
    remoteBlock as unknown as {
      content?: { markdown?: string | null; plain?: string | null } | null;
    }
  ).content;

  let localFilePath: string | null = null;
  let thumbFilePath: string | null = null;
  let blurDataUrl: string | null = null;
  let mimeType: string | null = null;
  let fileSizeBytes: number | null = null;
  let width: number | null = null;
  let height: number | null = null;
  let altText: string | null = remoteImg.alt;
  let contentMd: string | null = readArenaTextField(contentField);
  let embedHtml: string | null = embedPayload?.html
    ? sanitizeEmbedHtml(embedPayload.html, remoteBlock.title ?? "Embedded media")
    : null;
  let sourceUrl: string | null =
    remoteBlock.source?.url ??
    embedPayload?.source_url ??
    embedPayload?.url ??
    null;

  if (remoteBlock.type === "Image") {
    altText = remoteBlock.image?.alt_text ?? altText;
    for (const candidateUrl of remoteImg.orderedCandidates) {
      try {
        const stored = await mirrorRemoteAsset(candidateUrl, {
          originalFilename: remoteBlock.image?.filename ?? undefined,
          maxBytes: MAX_IMAGE_MIRROR_BYTES,
          accept: "image/*,*/*;q=0.8",
        });
        localFilePath = stored.localFilePath;
        thumbFilePath = stored.thumbFilePath;
        blurDataUrl = stored.blurDataUrl;
        mimeType = stored.mimeType;
        fileSizeBytes = stored.fileSizeBytes;
        width = stored.width ?? remoteBlock.image?.width ?? null;
        height = stored.height ?? remoteBlock.image?.height ?? null;
        break;
      } catch {
        // Try next image resolution candidate
      }
    }
    if (!localFilePath && remoteImg.orderedCandidates[0]) {
      // Preserve safe remote CDN URL fallback so the block never degrades to plaintext
      localFilePath = remoteImg.orderedCandidates[0];
      thumbFilePath = remoteImg.isAnimatedGif ? null : (remoteImg.thumb ?? null);
      mimeType = remoteImg.contentType ?? mimeType;
      width = remoteBlock.image?.width ?? width;
      height = remoteBlock.image?.height ?? height;
    }
  } else if (remoteBlock.type === "Attachment") {
    altText = remoteBlock.image?.alt_text ?? altText;
    const attachmentUrl = remoteBlock.attachment?.url;
    if (attachmentUrl) {
      try {
        const stored = await mirrorRemoteAsset(attachmentUrl, {
          originalFilename: remoteBlock.attachment?.filename ?? undefined,
          maxBytes: MAX_ATTACHMENT_MIRROR_BYTES,
        });
        localFilePath = stored.localFilePath;
        thumbFilePath = stored.thumbFilePath;
        blurDataUrl = stored.blurDataUrl ?? blurDataUrl;
        mimeType = stored.mimeType;
        fileSizeBytes = stored.fileSizeBytes;
        width = stored.width;
        height = stored.height;
      } catch {
        // Preserve safe remote attachment URL + metadata without overwriting with a thumbnail JPEG
        if (isSafeHttpUrl(attachmentUrl)) {
          localFilePath = attachmentUrl;
        }
        mimeType = remoteBlock.attachment?.content_type ?? null;
        fileSizeBytes = remoteBlock.attachment?.file_size ?? null;
      }
    }

    if (!thumbFilePath) {
      const previewCandidates = Array.from(
        new Set(
          [
            remoteBlock.image?.large?.src,
            remoteBlock.image?.medium?.src,
            remoteBlock.image?.small?.src,
            remoteBlock.image?.src,
          ].filter((u): u is string => typeof u === "string" && isSafeHttpUrl(u))
        )
      );
      for (const previewUrl of previewCandidates) {
        try {
          const previewStored = await mirrorRemoteAsset(previewUrl, {
            maxBytes: MAX_IMAGE_MIRROR_BYTES,
            accept: "image/*,*/*;q=0.8",
          });
          thumbFilePath = previewStored.thumbFilePath ?? previewStored.localFilePath;
          blurDataUrl = previewStored.blurDataUrl ?? blurDataUrl;
          width = width ?? previewStored.width;
          height = height ?? previewStored.height;
          break;
        } catch {
          // Try next preview candidate
        }
      }
      if (!thumbFilePath && previewCandidates[0]) {
        thumbFilePath = previewCandidates[0];
      }
    }
  } else if (
    rawTypeLower === "link" ||
    rawTypeLower === "embed" ||
    rawTypeLower === "media"
  ) {
    const previewCandidates = Array.from(
      new Set(
        [...remoteImg.orderedCandidates, embedPayload?.thumbnail_url].filter(
          (u): u is string => typeof u === "string" && isSafeHttpUrl(u)
        )
      )
    );
    for (const previewUrl of previewCandidates) {
      try {
        const stored = await mirrorRemoteAsset(previewUrl, {
          maxBytes: MAX_IMAGE_MIRROR_BYTES,
          accept: "image/*,*/*;q=0.8",
        });
        localFilePath = stored.localFilePath;
        thumbFilePath = stored.thumbFilePath;
        blurDataUrl = stored.blurDataUrl ?? blurDataUrl;
        mimeType = stored.mimeType;
        fileSizeBytes = stored.fileSizeBytes;
        width = stored.width;
        height = stored.height;
        break;
      } catch {
        // Try next preview candidate
      }
    }
    if (!localFilePath && !thumbFilePath && previewCandidates[0]) {
      thumbFilePath = previewCandidates[0];
    }
  }

  let title =
    remoteBlock.title ??
    remoteBlock.source?.title ??
    (remoteBlock.type === "Attachment" ? remoteBlock.attachment?.filename ?? null : null);
  let descriptionMd = readArenaTextField(remoteBlock.description);

  const classified = inferCanonicalBlockClassification({
    type: mappedType,
    rawArenaType: String(remoteBlock.type ?? ""),
    title,
    sourceUrl,
    embedHtml,
    mimeType,
    localFilePath,
    thumbFilePath,
    contentMd,
    descriptionMd,
  });

  let finalType = classified.type;
  sourceUrl = classified.sourceUrl;
  embedHtml = classified.embedHtml;
  descriptionMd = classified.descriptionMd;
  contentMd = classified.contentMd;

  let webEnrichAttemptedAt: string | null = null;
  if (classified.needsWebEnrichment && sourceUrl) {
    webEnrichAttemptedAt = new Date().toISOString();
    try {
      const scraped = await scrapeUrl(sourceUrl);
      if (scraped.blockType === "Media" || scraped.embedHtml) {
        finalType = "Media";
      } else if (scraped.blockType === "Image" && !embedHtml) {
        finalType = "Image";
      } else if (scraped.blockType === "Attachment" && !embedHtml) {
        finalType = "Attachment";
      }
      title = title || scraped.title;
      descriptionMd = descriptionMd || scraped.description;
      contentMd = contentMd || scraped.excerptMd;
      embedHtml = embedHtml || scraped.embedHtml;
      localFilePath = localFilePath || scraped.localFilePath;
      thumbFilePath = thumbFilePath || scraped.thumbFilePath;
      blurDataUrl = blurDataUrl || scraped.blurDataUrl;
      mimeType = mimeType || scraped.mimeType;
      fileSizeBytes = fileSizeBytes ?? scraped.fileSizeBytes;
      width = width ?? scraped.width;
      height = height ?? scraped.height;
    } catch {
      // Non-fatal: keep Are.na metadata when target site blocks or times out
    }
  }

  const arenaSourceUrl = buildArenaBlockUrl(remoteBlock.id);
  const snapshotImage =
    remoteBlock.type !== "Text" && "image" in remoteBlock && remoteBlock.image
      ? {
          src: remoteBlock.image.src ?? null,
          content_type:
            (remoteBlock.image as { content_type?: string | null }).content_type ??
            null,
          filename: remoteBlock.image.filename ?? null,
          width: remoteBlock.image.width ?? null,
          height: remoteBlock.image.height ?? null,
          large: remoteBlock.image.large?.src
            ? { src: remoteBlock.image.large.src }
            : null,
          medium: remoteBlock.image.medium?.src
            ? { src: remoteBlock.image.medium.src }
            : null,
          small: remoteBlock.image.small?.src
            ? { src: remoteBlock.image.small.src }
            : null,
          square: remoteBlock.image.square?.src
            ? { src: remoteBlock.image.square.src }
            : null,
        }
      : null;
  const snapshotAttachment =
    remoteBlock.type === "Attachment" && remoteBlock.attachment
      ? {
          url: remoteBlock.attachment.url ?? null,
          filename: remoteBlock.attachment.filename ?? null,
          content_type: remoteBlock.attachment.content_type ?? null,
          file_size: remoteBlock.attachment.file_size ?? null,
        }
      : null;
  const snapshot: Record<string, unknown> = {
    id: remoteBlock.id,
    type: remoteBlock.type,
    state: remoteBlock.state,
    visibility: remoteBlock.visibility,
    created_at: remoteBlock.created_at ?? null,
    updated_at: remoteBlock.updated_at ?? null,
    user: remoteBlock.user
      ? {
          id: remoteBlock.user.id,
          name: remoteBlock.user.name,
          slug: remoteBlock.user.slug,
        }
      : null,
    source: remoteBlock.source ?? null,
    image: snapshotImage,
    attachment: snapshotAttachment,
    embed: embedPayload,
    remoteConnections,
    blockRepairVersion: BLOCK_REPAIR_VERSION,
    ...(webEnrichAttemptedAt ? { webEnrichAttemptedAt } : {}),
    mirroredAt: new Date().toISOString(),
  };

  // Preserve existing local media paths if a re-sync could not re-download
  const existing = await db
    .select()
    .from(blocks)
    .where(eq(blocks.arenaBlockId, remoteBlock.id))
    .limit(1);

  const now = new Date();
  const canonicalBlockTimes = resolveCanonicalBlockTimestamps({
    remoteCreatedAt: remoteBlock.created_at,
    remoteUpdatedAt: remoteBlock.updated_at,
    existingCreatedAt: existing[0]?.createdAt ?? null,
    existingUpdatedAt: existing[0]?.updatedAt ?? null,
    fallbackNow: now,
  });
  const parsedRemoteCreatedAt = parseArenaTimestamp(remoteBlock.created_at);
  let localBlockId: string;

  if (existing[0]) {
    const mergedSnapshot: Record<string, unknown> = {
      ...(existing[0].arenaSnapshotJson ?? {}),
      ...snapshot,
      remoteConnections:
        remoteConnections.length > 0
          ? remoteConnections
          : ((existing[0].arenaSnapshotJson?.remoteConnections as unknown[]) ?? []),
    };

    const [updated] = await db
      .update(blocks)
      .set({
        ...(existing[0].authorId === connectedById && authorId !== connectedById
          ? { authorId }
          : {}),
        type: finalType,
        title: title ?? existing[0].title,
        descriptionMd: descriptionMd ?? existing[0].descriptionMd,
        contentMd: contentMd ?? existing[0].contentMd,
        sourceUrl: sourceUrl ?? existing[0].sourceUrl,
        embedHtml: embedHtml ?? existing[0].embedHtml,
        altText: altText ?? existing[0].altText,
        localFilePath: localFilePath ?? existing[0].localFilePath,
        thumbFilePath: thumbFilePath ?? existing[0].thumbFilePath,
        blurDataUrl: blurDataUrl ?? existing[0].blurDataUrl,
        mimeType: mimeType ?? existing[0].mimeType,
        fileSizeBytes: fileSizeBytes ?? existing[0].fileSizeBytes,
        width: width ?? existing[0].width,
        height: height ?? existing[0].height,
        arenaSourceUrl,
        arenaSnapshotJson: mergedSnapshot,
        ...(parsedRemoteCreatedAt
          ? { createdAt: canonicalBlockTimes.createdAt }
          : {}),
        updatedAt: canonicalBlockTimes.updatedAt,
      })
      .where(eq(blocks.id, existing[0].id))
      .returning({ id: blocks.id });

    localBlockId = updated.id;
  } else {
    const [inserted] = await db
      .insert(blocks)
      .values({
        authorId,
        type: finalType,
        origin: "arena_bridged",
        title,
        descriptionMd,
        contentMd,
        sourceUrl,
        embedHtml,
        altText,
        localFilePath,
        thumbFilePath,
        blurDataUrl,
        mimeType,
        fileSizeBytes,
        width,
        height,
        arenaBlockId: remoteBlock.id,
        arenaSourceUrl,
        arenaSnapshotJson: snapshot,
        localAddedAt: now,
        createdAt: canonicalBlockTimes.createdAt,
        updatedAt: canonicalBlockTimes.updatedAt,
      })
      .returning({ id: blocks.id });

    localBlockId = inserted.id;
  }

  const rawConnectedAt =
    options.connectedAt ??
    options.prefetchedBlock?.connection?.connected_at ??
    remoteBlock.connection?.connected_at ??
    null;
  const parsedRemoteConnectedAt = parseArenaTimestamp(rawConnectedAt);
  const canonicalConnectedAt = resolveCanonicalConnectionTime({
    remoteConnectedAt: parsedRemoteConnectedAt,
    remoteBlockCreatedAt: remoteBlock.created_at,
    remoteBlockUpdatedAt: remoteBlock.updated_at,
    fallbackNow: now,
  });

  const fullRemoteConnector =
    options.prefetchedBlock?.connection?.connected_by ??
    remoteBlock.connection?.connected_by ??
    null;
  const isMirroredFullConn = Boolean(
    fullRemoteConnector || options.fallbackExternalAuthorId
  );
  const fullConnectionActorId = isMirroredFullConn
    ? await upsertArenaUser(fullRemoteConnector, {
        localOwnerId: connectedById,
        myArenaUserId: resolvedActorCred.arenaUserId ?? null,
        myArenaSlug:
          options.myArenaSlug ?? resolvedActorCred.arenaUsername ?? null,
        fallbackExternalUserId: options.fallbackExternalAuthorId ?? null,
      })
    : connectedById;

  const connectedChannelIds: string[] = [];
  const channelIds = Array.from(new Set(options.localChannelIds ?? []));

  for (const channelId of channelIds) {
    let targetPosition = options.position;
    if (targetPosition === undefined) {
      const [minRow] = await db
        .select({
          minPos: sql<number | null>`min(${connections.position})`,
        })
        .from(connections)
        .where(eq(connections.channelId, channelId));
      targetPosition = minRow?.minPos !== null && minRow?.minPos !== undefined ? minRow.minPos - 1 : 0;
    }

    await db
      .insert(connections)
      .values({
        channelId,
        blockId: localBlockId,
        connectedById: fullConnectionActorId,
        position: targetPosition,
        isPinned: Boolean(options.isPinned),
        arenaConnectionId: options.arenaConnectionId ?? null,
        connectedAt: canonicalConnectedAt,
        localAddedAt: now,
      })
      .onConflictDoUpdate({
        target: [connections.channelId, connections.blockId],
        set: {
          ...(isMirroredFullConn
            ? { connectedById: fullConnectionActorId }
            : {}),
          ...(options.position !== undefined ? { position: options.position } : {}),
          ...(options.isPinned !== undefined ? { isPinned: options.isPinned } : {}),
          ...(options.arenaConnectionId !== undefined
            ? { arenaConnectionId: options.arenaConnectionId }
            : {}),
          ...(parsedRemoteConnectedAt
            ? { connectedAt: parsedRemoteConnectedAt }
            : {}),
        },
      });

    if (options.bumpChannelUpdatedAt === true) {
      await db
        .update(channels)
        .set({ updatedAt: now })
        .where(eq(channels.id, channelId));
    }

    connectedChannelIds.push(channelId);
  }

  return {
    localBlockId,
    arenaBlockId: remoteBlock.id,
    type: mappedType,
    mirroredMedia: Boolean(localFilePath || thumbFilePath),
    connectedChannelIds,
  };
}

export interface SyncArenaChannelParams {
  channelInput: string;
  targetLocalChannelId?: string | null;
  syncMode?: Exclude<BridgeSyncMode, "none">;
  actorUserId?: string | null;
  forceFull?: boolean;
  /** Always fetch channel contents from Are.na (bypassing channel updated_at skip) without re-downloading unchanged block media. */
  forceChannelRefresh?: boolean;
  bypassCache?: boolean;
  /** Optional page limit for fast interactive top-of-board refreshes on huge channels. */
  maxPages?: number;
  mode?: "interactive" | "background";
  onProgress?: (progress: BridgeJobProgress) => Promise<void> | void;
}

export interface SyncArenaChannelResult {
  localChannelId: string;
  localChannelSlug: string;
  ownerUsername: string;
  arenaChannelId: number;
  arenaSlug: string;
  syncMode: Exclude<BridgeSyncMode, "none">;
  syncedBlocks: number;
  skippedItems: number;
  skippedUnchanged?: boolean;
  partialSync?: boolean;
  lastSyncedAt: string;
}

/**
 * Paginates through a watched Are.na channel's contents via `@aredotna/sdk`,
 * mirrors every block and asset into `/data/media`, upserts the local channel
 * preserving remote order, and updates `last_synced_at`.
 */
export async function syncArenaChannel(
  params: SyncArenaChannelParams
): Promise<SyncArenaChannelResult> {
  const client = await createArenaV3ClientForUser(params.actorUserId ?? null, {
    mode: params.mode ?? "background",
    bypassCache: params.bypassCache ?? true,
  });
  const fallbackOwner = await ensureDefaultLocalOwner();
  const actorRow = params.actorUserId
    ? (
        await db
          .select()
          .from(users)
          .where(eq(users.id, params.actorUserId))
          .limit(1)
      )[0]
    : undefined;
  const localOwner = actorRow ?? fallbackOwner;
  const syncMode: Exclude<BridgeSyncMode, "none"> =
    params.syncMode === "bidirectional" ? "bidirectional" : "pull_mirror";

  const parsed = parseArenaInput(params.channelInput);
  const channelIdentifier: string | number =
    parsed.kind === "channel"
      ? parsed.slug
      : parsed.kind === "numeric"
        ? parsed.id
        : params.channelInput.trim();

  await params.onProgress?.({
    phase: "fetching-channel",
    processed: 0,
    total: 0,
    percent: 5,
    message: `Fetching remote channel "${String(channelIdentifier)}"…`,
  });

  const remoteChannel = await client.channels.get(channelIdentifier);

  // Upsert local channel linked to this remote Are.na channel
  let localChannel = params.targetLocalChannelId
    ? (
        await db
          .select()
          .from(channels)
          .where(eq(channels.id, params.targetLocalChannelId))
          .limit(1)
      )[0]
    : undefined;

  if (!localChannel) {
    localChannel = (
      await db
        .select()
        .from(channels)
        .where(eq(channels.arenaChannelId, remoteChannel.id))
        .limit(1)
    )[0];
  }

  const mappedVisibility = mapArenaVisibility(remoteChannel.visibility);
  const now = new Date();

  const resolvedActorCred = await resolveArenaTokenForUser(
    params.actorUserId ?? null
  );
  const remoteChannelRec = remoteChannel as unknown as {
    owner?: RemoteIdentityCandidate | null;
    user?: RemoteIdentityCandidate | null;
  };
  const embeddedChannelOwner =
    remoteChannelRec.owner ?? remoteChannelRec.user ?? null;
  const channelOwnerId = await upsertArenaUser(embeddedChannelOwner, {
    localOwnerId: localOwner.id,
    myArenaUserId: resolvedActorCred.arenaUserId ?? null,
    myArenaSlug: resolvedActorCred.arenaUsername ?? null,
  });
  const isExternalChannel = channelOwnerId !== localOwner.id;
  const effectiveSyncMode: Exclude<BridgeSyncMode, "none"> = isExternalChannel
    ? "pull_mirror"
    : syncMode;

  // Manual re-mirror clears any prior Autopilot dismissal for this external channel
  if (isExternalChannel && typeof remoteChannel.id === "number") {
    await db
      .delete(dismissedFollowedChannels)
      .where(
        and(
          eq(dismissedFollowedChannels.userId, localOwner.id),
          eq(dismissedFollowedChannels.arenaChannelId, remoteChannel.id)
        )
      );
  }

  // Never hijack an existing local user-owned channel when mirroring an external user's board
  if (
    isExternalChannel &&
    params.targetLocalChannelId &&
    localChannel &&
    localChannel.ownerId === localOwner.id &&
    localChannel.arenaChannelId !== remoteChannel.id
  ) {
    localChannel = (
      await db
        .select()
        .from(channels)
        .where(eq(channels.arenaChannelId, remoteChannel.id))
        .limit(1)
    )[0];
  }

  // Channel-level freshness gate: if this channel is already synced and remote
  // updated_at <= local lastSyncedAt (and not forceFull / owner or timestamp repair),
  // skip paginating contents and re-fetching blocks completely.
  const needsOwnerRepair =
    Boolean(localChannel) &&
    localChannel!.ownerId === localOwner.id &&
    isExternalChannel;
  const needsTimestampRepair =
    Boolean(localChannel) &&
    (await channelHasSyncStampedConnections(
      localChannel!.id,
      localChannel!.lastSyncedAt
    ));
  const needsPositionRepair =
    Boolean(localChannel) &&
    (localChannel!.positionOrderVersion ?? 1) < CANONICAL_POSITION_ORDER_VERSION;
  const remoteBlockCount =
    typeof remoteChannel.counts?.blocks === "number"
      ? remoteChannel.counts.blocks
      : typeof remoteChannel.counts?.contents === "number"
        ? remoteChannel.counts.contents
        : null;
  let localActiveBlockCount: number | null = null;
  if (localChannel && remoteBlockCount !== null) {
    const [countRow] = await db
      .select({
        count: sql<number>`count(*) filter (where ${connections.syncState} <> 'archived_local_only')::int`,
      })
      .from(connections)
      .where(eq(connections.channelId, localChannel.id));
    localActiveBlockCount = Number(countRow?.count ?? 0);
  }

  if (
    localChannel &&
    isChannelSyncUpToDate({
      remoteUpdatedAt: remoteChannel.updated_at,
      localLastSyncedAt: localChannel.lastSyncedAt,
      forceFull: Boolean(params.forceFull || params.forceChannelRefresh),
      needsOwnerRepair,
      needsTimestampRepair,
      needsPositionRepair,
      remoteBlockCount,
      localBlockCount: localActiveBlockCount,
    })
  ) {
    if (localChannel.bridgeSyncMode !== effectiveSyncMode) {
      await db
        .update(channels)
        .set({ bridgeSyncMode: effectiveSyncMode })
        .where(eq(channels.id, localChannel.id));
    }

    if (
      isExternalChannel &&
      params.actorUserId &&
      (mappedVisibility === "private" ||
        detectArenaRemoteCollaboratorCanAdd(
          remoteChannel as unknown as Parameters<
            typeof detectArenaRemoteCollaboratorCanAdd
          >[0]
        ))
    ) {
      await upsertChannelCollaborator({
        channelId: localChannel.id,
        userId: params.actorUserId,
        canAddBlocks: detectArenaRemoteCollaboratorCanAdd(
          remoteChannel as unknown as Parameters<
            typeof detectArenaRemoteCollaboratorCanAdd
          >[0],
          { fromUserProfileContents: mappedVisibility === "private" }
        ),
        source: "arena_channel_sync",
      });
    }

    const [channelOwnerRow] = await db
      .select({ username: users.username })
      .from(users)
      .where(eq(users.id, localChannel.ownerId))
      .limit(1);

    await params.onProgress?.({
      phase: "completed",
      processed: 0,
      total: 0,
      percent: 100,
      message: `Channel “${localChannel.title}” is already up to date (0 duplicate API draws).`,
    });

    return {
      localChannelId: localChannel.id,
      localChannelSlug: localChannel.slug,
      ownerUsername: channelOwnerRow?.username ?? localOwner.username,
      arenaChannelId: remoteChannel.id,
      arenaSlug: remoteChannel.slug,
      syncMode: effectiveSyncMode,
      syncedBlocks: 0,
      skippedItems: 0,
      skippedUnchanged: true,
      lastSyncedAt: (localChannel.lastSyncedAt ?? now).toISOString(),
    };
  }

  const canonicalChannelTimes = resolveCanonicalChannelTimestamps({
    remoteCreatedAt: remoteChannel.created_at,
    remoteUpdatedAt: remoteChannel.updated_at,
    existingCreatedAt: localChannel?.createdAt ?? null,
    existingUpdatedAt: localChannel?.updatedAt ?? null,
    fallbackNow: now,
  });

  if (localChannel) {
    const [updated] = await db
      .update(channels)
      .set({
        ownerId: channelOwnerId,
        title: remoteChannel.title,
        descriptionMd: remoteChannel.description?.markdown ?? localChannel.descriptionMd,
        visibility: mappedVisibility,
        arenaChannelId: remoteChannel.id,
        arenaSlug: remoteChannel.slug,
        bridgeSyncMode: effectiveSyncMode,
        positionOrderVersion: CANONICAL_POSITION_ORDER_VERSION,
        createdAt: canonicalChannelTimes.createdAt,
        updatedAt: canonicalChannelTimes.updatedAt,
      })
      .where(eq(channels.id, localChannel.id))
      .returning();
    localChannel = updated;
  } else {
    const uniqueSlug = await ensureUniqueChannelSlug(remoteChannel.slug);
    const [created] = await db
      .insert(channels)
      .values({
        ownerId: channelOwnerId,
        slug: uniqueSlug,
        title: remoteChannel.title,
        descriptionMd: remoteChannel.description?.markdown ?? null,
        visibility: mappedVisibility,
        arenaChannelId: remoteChannel.id,
        arenaSlug: remoteChannel.slug,
        bridgeSyncMode: effectiveSyncMode,
        positionOrderVersion: CANONICAL_POSITION_ORDER_VERSION,
        localAddedAt: now,
        createdAt: canonicalChannelTimes.createdAt,
        updatedAt: canonicalChannelTimes.updatedAt,
      })
      .returning();
    localChannel = created;
  }

  if (
    isExternalChannel &&
    params.actorUserId &&
    (mappedVisibility === "private" ||
      detectArenaRemoteCollaboratorCanAdd(
        remoteChannel as unknown as Parameters<
          typeof detectArenaRemoteCollaboratorCanAdd
        >[0]
      ))
  ) {
    await upsertChannelCollaborator({
      channelId: localChannel.id,
      userId: params.actorUserId,
      canAddBlocks: detectArenaRemoteCollaboratorCanAdd(
        remoteChannel as unknown as Parameters<
          typeof detectArenaRemoteCollaboratorCanAdd
        >[0],
        { fromUserProfileContents: mappedVisibility === "private" }
      ),
      source: "arena_channel_sync",
    });
  }

  const totalExpected = remoteChannel.counts?.contents ?? 0;
  let processed = 0;
  let syncedBlocks = 0;
  let skippedItems = 0;
  let page = 1;
  const per = 50;
  let hasMore = true;

  let channelDeletedMidSync = false;
  let partialSync = false;
  const maxPageLimit =
    typeof params.maxPages === "number" && params.maxPages > 0
      ? Math.min(Math.floor(params.maxPages), 200)
      : 200;

  while (hasMore) {
    if (page > 1) {
      const [stillExists] = await db
        .select({ id: channels.id })
        .from(channels)
        .where(eq(channels.id, localChannel.id))
        .limit(1);
      if (!stillExists) {
        channelDeletedMidSync = true;
        break;
      }
    }

    const pageData = await client.channels.contents(remoteChannel.slug, {
      page,
      per,
      sort: "position_desc",
    });

    const items = pageData.data ?? [];
    for (const item of items) {
      processed += 1;
      if (item.type === "Channel") {
        skippedItems += 1;
        continue;
      }

      const remotePosition = mapArenaPositionToLocalPosition(
        item.connection?.position,
        processed
      );
      const remotePinned = Boolean(item.connection?.pinned);
      const remoteConnId = item.connection?.id ?? null;

      const mirrorRes = await mirrorAndUpsertArenaBlock(item.id, {
        prefetchedBlock: item,
        localChannelIds: [localChannel.id],
        position: remotePosition,
        isPinned: remotePinned,
        arenaConnectionId: remoteConnId,
        connectedAt: item.connection?.connected_at ?? null,
        bumpChannelUpdatedAt: false,
        actorUserId: params.actorUserId ?? localOwner.id,
        fallbackExternalAuthorId: isExternalChannel ? channelOwnerId : null,
        myArenaSlug: resolvedActorCred.arenaUsername ?? null,
        forceRefresh: params.forceFull,
        // Always mirror remote channel connections so mirrored blocks browse like Are.na
        includeRemoteConnections: true,
      });

      if (mirrorRes.alreadyMirrored) {
        skippedItems += 1;
      } else {
        syncedBlocks += 1;
      }

      const denominator = Math.max(totalExpected, processed, 1);
      await params.onProgress?.({
        phase: "mirroring-blocks",
        processed,
        total: denominator,
        percent: Math.min(95, Math.round((processed / denominator) * 90) + 5),
        message: `Mirrored ${syncedBlocks} new (${skippedItems} already synced) of ${denominator} items…`,
      });
    }

    hasMore = Boolean(pageData.meta?.has_more_pages && items.length > 0);
    page = pageData.meta?.next_page ?? page + 1;
    if (hasMore && page > maxPageLimit) {
      partialSync = true;
      break;
    }
  }

  const remoteUpdatedMs = parseIsoTimestampMs(remoteChannel.updated_at);
  const syncedAt = new Date(Math.max(Date.now(), remoteUpdatedMs));
  if (!channelDeletedMidSync) {
    await db
      .update(channels)
      .set({
        lastSyncedAt: syncedAt,
      })
      .where(eq(channels.id, localChannel.id));
  }

  await params.onProgress?.({
    phase: "completed",
    processed,
    total: processed,
    percent: 100,
    message: `Synced ${syncedBlocks} new blocks into ${localChannel.title}${skippedItems > 0 ? ` (${skippedItems} already synced skipped)` : ""}.`,
  });

  const [channelOwnerRow] = await db
    .select({ username: users.username })
    .from(users)
    .where(eq(users.id, localChannel.ownerId))
    .limit(1);

  return {
    localChannelId: localChannel.id,
    localChannelSlug: localChannel.slug,
    ownerUsername: channelOwnerRow?.username ?? localOwner.username,
    arenaChannelId: remoteChannel.id,
    arenaSlug: remoteChannel.slug,
    syncMode: effectiveSyncMode,
    syncedBlocks,
    skippedItems,
    ...(partialSync ? { partialSync: true } : {}),
    lastSyncedAt: syncedAt.toISOString(),
  };
}

/**
 * Checks whether a synced channel contains any synced connections whose
 * `connectedAt` matches `lastSyncedAt` within ±2 minutes (indicating legacy
 * sync-clock stamping that should be refreshed from Are.na metadata on pull).
 */
export async function channelHasSyncStampedConnections(
  channelId: string,
  lastSyncedAt: Date | null
): Promise<boolean> {
  if (!lastSyncedAt) return false;
  const syncMs = lastSyncedAt.getTime();
  if (!Number.isFinite(syncMs) || syncMs <= 0) return false;

  const minWindow = new Date(syncMs - SYNC_STAMP_REPAIR_WINDOW_MS);
  const maxWindow = new Date(syncMs + SYNC_STAMP_REPAIR_WINDOW_MS);

  const [hit] = await db
    .select({ id: connections.id })
    .from(connections)
    .where(
      and(
        eq(connections.channelId, channelId),
        eq(connections.syncState, "synced"),
        gte(connections.connectedAt, minWindow),
        lte(connections.connectedAt, maxWindow)
      )
    )
    .limit(1);

  return Boolean(hit);
}

/**
 * Idempotently backfills `blocks.createdAt` and `blocks.updatedAt` from
 * `arenaSnapshotJson.created_at` / `arenaSnapshotJson.updated_at` for any
 * synced Are.na blocks whose stored timestamps diverge from their snapshot,
 * without touching `localAddedAt`.
 */
export async function repairSyncedTimestamps(): Promise<{
  blocksRepaired: number;
}> {
  const rows = await db
    .select({
      id: blocks.id,
      createdAt: blocks.createdAt,
      updatedAt: blocks.updatedAt,
      arenaSnapshotJson: blocks.arenaSnapshotJson,
    })
    .from(blocks)
    .where(
      and(
        eq(blocks.syncState, "synced"),
        isNotNull(blocks.arenaSnapshotJson)
      )
    );

  let blocksRepaired = 0;
  for (const row of rows) {
    const snap =
      row.arenaSnapshotJson && typeof row.arenaSnapshotJson === "object"
        ? (row.arenaSnapshotJson as Record<string, unknown>)
        : null;
    if (!snap) continue;

    const snapCreated = parseArenaTimestamp(
      typeof snap.created_at === "string" ? snap.created_at : null
    );
    const snapUpdated = parseArenaTimestamp(
      typeof snap.updated_at === "string" ? snap.updated_at : null
    );
    if (!snapCreated && !snapUpdated) continue;

    const nextCreated = snapCreated ?? row.createdAt;
    const nextUpdated = snapUpdated ?? row.updatedAt;

    const createdDiff = Math.abs(row.createdAt.getTime() - nextCreated.getTime());
    const updatedDiff = Math.abs(row.updatedAt.getTime() - nextUpdated.getTime());
    if (createdDiff <= 1000 && updatedDiff <= 1000) continue;

    await db
      .update(blocks)
      .set({
        createdAt: nextCreated,
        updatedAt: nextUpdated,
      })
      .where(eq(blocks.id, row.id));
    blocksRepaired += 1;
  }

  return { blocksRepaired };
}

export interface PushBlockToArenaParams {
  localBlockId: string;
  targetArenaChannel: string;
  actorUserId?: string | null;
  onProgress?: (progress: BridgeJobProgress) => Promise<void> | void;
}

export interface PushBlockToArenaResult {
  localBlockId: string;
  arenaBlockId: number;
  arenaSourceUrl: string;
  remoteState: string;
  targetArenaChannel: string;
}

/**
 * Pushes a local block (URL, Markdown text, or local file via `@aredotna/sdk`
 * presigned upload flow) to a target Are.na channel, polling async URL
 * processing until ready and persisting the returned `arena_block_id`.
 */
export async function pushLocalBlockToArena(
  params: PushBlockToArenaParams
): Promise<PushBlockToArenaResult> {
  const resolved = await resolveArenaTokenForUser(params.actorUserId ?? null);
  if (!resolved.token || resolved.scope !== "write") {
    throw new Error(
      resolved.token && resolved.scope === "read"
        ? "Your connected Are.na token is read-only. Reconnect with a write-scoped token in /setup to push blocks to Are.na."
        : "No write-scoped Are.na token is available. Connect your Are.na account in /setup or configure ARENA_ACCESS_TOKEN on the server."
    );
  }

  const [localBlock] = await db
    .select()
    .from(blocks)
    .where(eq(blocks.id, params.localBlockId))
    .limit(1);

  if (!localBlock) {
    throw new Error("Local block not found.");
  }

  if (localBlock.type === "Channel") {
    throw new Error("Nested local channel blocks cannot be pushed as Are.na blocks.");
  }

  const parsedTarget = parseArenaInput(params.targetArenaChannel);
  const channelIdOrSlug: string | number =
    parsedTarget.kind === "channel"
      ? parsedTarget.slug
      : parsedTarget.kind === "numeric"
        ? parsedTarget.id
        : params.targetArenaChannel.trim();

  if (!channelIdOrSlug) {
    throw new Error("Target Are.na channel slug, ID, or URL is required.");
  }

  const client = createArenaV3Client({ resolved });

  await params.onProgress?.({
    phase: "pushing",
    processed: 0,
    total: 3,
    percent: 15,
    message: `Sending "${localBlock.title || localBlock.type}" to Are.na…`,
  });

  let created: ArenaBlock;

  if (
    localBlock.localFilePath &&
    (localBlock.type === "Image" || localBlock.type === "Attachment")
  ) {
    const fileBuffer = await readMediaFile(localBlock.localFilePath);
    const filename =
      (localBlock.title && /\.[a-z0-9]{1,8}$/i.test(localBlock.title)
        ? localBlock.title
        : path.basename(localBlock.localFilePath)) || "upload.bin";
    const contentType = localBlock.mimeType || "application/octet-stream";

    created = await client.uploadFileToArena({
      filename,
      contentType,
      data: new Uint8Array(fileBuffer),
      channels: [{ id: channelIdOrSlug }],
      ...(localBlock.title ? { title: localBlock.title } : {}),
      ...(localBlock.descriptionMd ? { description: localBlock.descriptionMd } : {}),
      ...(localBlock.altText ? { altText: localBlock.altText } : {}),
    });
  } else if (
    localBlock.sourceUrl &&
    (localBlock.type === "Link" || localBlock.type === "Media")
  ) {
    const sourceUrlValue = localBlock.sourceUrl;
    created = await client.blocks.create({
      value: sourceUrlValue,
      ...(localBlock.title ? { title: localBlock.title } : {}),
      ...(localBlock.descriptionMd ? { description: localBlock.descriptionMd } : {}),
      original_source_url: sourceUrlValue,
      channels: [{ id: channelIdOrSlug }],
    });
  } else {
    const textValue = (
      localBlock.contentMd ||
      localBlock.descriptionMd ||
      localBlock.title ||
      ""
    ).trim();

    if (!textValue) {
      throw new Error("Local block has no text, URL, or file content to push.");
    }

    created = await client.blocks.create({
      value: textValue,
      ...(localBlock.title ? { title: localBlock.title } : {}),
      ...(localBlock.descriptionMd ? { description: localBlock.descriptionMd } : {}),
      channels: [{ id: channelIdOrSlug }],
    });
  }

  await params.onProgress?.({
    phase: "polling",
    processed: 1,
    total: 3,
    percent: 55,
    message: `Waiting for Are.na block #${created.id} to finish processing…`,
  });

  let finalRemote: ArenaBlock = created;
  const pollDelaysMs = [1500, 2000, 3000, 4000, 5000, 6000];
  for (const delayMs of pollDelaysMs) {
    if (
      finalRemote.state !== "processing" &&
      finalRemote.type !== "PendingBlock"
    ) {
      break;
    }
    await sleep(delayMs);
    finalRemote = await client.blocks.get(created.id);
  }

  const remoteConnections = await fetchRemoteBlockConnectionsSafe(
    client,
    finalRemote.id
  );
  const arenaSourceUrl = buildArenaBlockUrl(finalRemote.id);

  await db
    .update(blocks)
    .set({
      arenaBlockId: finalRemote.id,
      arenaSourceUrl,
      arenaSnapshotJson: {
        ...(localBlock.arenaSnapshotJson ?? {}),
        id: finalRemote.id,
        type: finalRemote.type,
        state: finalRemote.state,
        remoteConnections,
        pushedAt: new Date().toISOString(),
      },
      updatedAt: new Date(),
    })
    .where(eq(blocks.id, localBlock.id));

  await params.onProgress?.({
    phase: "completed",
    processed: 3,
    total: 3,
    percent: 100,
    message: `Published to Are.na as block #${finalRemote.id}.`,
  });

  return {
    localBlockId: localBlock.id,
    arenaBlockId: finalRemote.id,
    arenaSourceUrl,
    remoteState: finalRemote.state,
    targetArenaChannel: String(channelIdOrSlug),
  };
}

export function formatArenaBridgeError(error: unknown): {
  status: number;
  message: string;
  retryAfterSeconds?: number;
} {
  if (error instanceof ArenaRateLimitError) {
    const retryAfterSeconds =
      error.retryAfter instanceof Date
        ? Math.max(1, Math.ceil((error.retryAfter.getTime() - Date.now()) / 1000))
        : 60;
    return {
      status: 429,
      message: `Are.na rate limit reached. Retry in ${retryAfterSeconds}s.`,
      retryAfterSeconds,
    };
  }

  if (error instanceof ArenaNotFoundError) {
    return {
      status: 404,
      message: "Are.na resource not found. Check the URL, slug, or block ID.",
    };
  }

  if (error instanceof ArenaAuthError) {
    return {
      status: 401,
      message:
        "Are.na authentication failed. Verify your server ARENA_ACCESS_TOKEN.",
    };
  }

  if (error instanceof ArenaForbiddenError) {
    return {
      status: 403,
      message:
        "Are.na denied access to this resource (private channel or Premium-only endpoint).",
    };
  }

  if (error instanceof ArenaApiError) {
    return {
      status: error.status || 502,
      message: error.message || "Are.na API returned an unexpected error.",
    };
  }

  if (error instanceof Error) {
    return {
      status: 500,
      message: error.message,
    };
  }

  return {
    status: 500,
    message: "Unexpected error communicating with Are.na.",
  };
}
