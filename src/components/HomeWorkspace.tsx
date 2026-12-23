"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowRight,
  ExternalLink,
  FileText,
  Globe,
  Play,
  Plus,
  RefreshCw,
} from "lucide-react";
import {
  useAppChrome,
  useChromeChannelCreated,
} from "@/components/AppChrome";
import { ArenaChannelTile } from "@/components/ArenaChannelTile";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { BlockHoverOverlay } from "@/components/BlockHoverOverlay";
import { BridgeConnectPopover } from "@/components/BridgeConnectPopover";
import { ConnectPopover } from "@/components/ConnectPopover";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { MarkdownProse } from "@/components/MarkdownProse";
import { ProgressiveBlockImage } from "@/components/ProgressiveBlockImage";
import {
  SmoothBanner,
  SmoothViewStage,
  syncUrlInPlace,
} from "@/components/SmoothTransitions";
import { formatRelativeTime } from "@/components/settings/settings-types";
import { seedBlockPreviews } from "@/lib/block-cache";
import { resolveBlockPresentation } from "@/lib/block-media";
import { subscribeBlockCreatedEvent } from "@/lib/create-flow";
import { isSafeHttpUrl } from "@/lib/media-url";
import {
  buildCanonicalBlockId,
  buildLightboxHashUrl,
  buildUrlWithParams,
} from "@/lib/pagination";
import {
  channelRouteKey,
  createRoutePrefetchHandlers,
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  profileRouteKey,
  RouteFetchError,
  safeReadJson,
} from "@/lib/route-cache";
import { mergeUnifiedFeedItems, type ArenaActivityGroup } from "@/lib/unified-feed";
import { subscribeVaultMutation } from "@/lib/vault-events";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaFeedActivityItem,
  ArenaFeedResponse,
  BlockSummary,
  BridgeJobStatus,
  BridgeRemoteBlockPreview,
  ChannelSummary,
  DiscoveryFeedItem,
  FeedGroupItem,
  FeedResponse,
  UserSummary,
} from "@/lib/types";
import { resolveHomeNavigationFromQuery } from "@/lib/vault-navigation";
import { cn } from "@/lib/utils";

type HomeView = "feed" | "explore";
type FeedSourceFilter = "all" | "arena" | "local";

const BlockLightbox = dynamic(
  () => import("@/components/BlockLightbox").then((m) => m.BlockLightbox),
  { ssr: false, loading: () => null }
);

const DiscoveryFeedPanel = dynamic(
  () =>
    import("@/components/DiscoveryFeedPanel").then((m) => m.DiscoveryFeedPanel),
  { ssr: false, loading: () => null }
);

const HOME_FEED_KEY = "/api/feed?limit=24";
const HOME_CHANNELS_KEY = "/api/channels";
const HOME_ARENA_FEED_KEY = "/api/arena/feed?limit=20";

interface HomeFeedFetchPayload {
  groups?: FeedGroupItem[];
  owner?: UserSummary | null;
  error?: string;
  dbUnavailable?: boolean;
}

interface HomeChannelsFetchPayload {
  channels?: ChannelSummary[];
  error?: string;
  dbUnavailable?: boolean;
}

const VISIBILITY_ICON: Record<ChannelVisibility, ArenaIconName> = {
  open: "Open",
  closed: "Closed",
  private: "Private",
};

const VISIBILITY_TEXT: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg",
  closed: "text-arena-closed-fg",
  private: "text-arena-private-fg",
};

function formatFeedTimestamp(iso: string): string {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return diffMin === 1 ? "1 minute ago" : `${diffMin} minutes ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function getHostname(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

function formatFileSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function remoteBlockToDiscoveryItem(
  block: BridgeRemoteBlockPreview,
  group: ArenaActivityGroup
): DiscoveryFeedItem {
  const remoteThumb =
    (isSafeHttpUrl(block.previewImageUrl) ? block.previewImageUrl : null) ??
    (isSafeHttpUrl(block.thumbnailUrl) ? block.thumbnailUrl : null);

  return {
    id: `arena-feed:${group.id}:${block.arenaBlockId}`,
    source: "arena_view_cache",
    localBlockId: null,
    discoveryItemId: null,
    arenaBlockId: block.arenaBlockId,
    type: block.type,
    title: block.title,
    descriptionMd: block.descriptionMd,
    contentMd: block.contentMd,
    sourceUrl: isSafeHttpUrl(block.sourceUrl) ? block.sourceUrl : null,
    authorName: block.authorName || group.actor.name || null,
    authorSlug: block.authorSlug || group.actor.slug || null,
    thumbPath: null,
    remoteThumbUrl: remoteThumb,
    connectionsCount: 0,
    publishedAt: block.updatedAt || group.latestCreatedAt,
    lastShownAt: null,
    seenCount: 0,
    score: 1,
  };
}

interface FeedLocalBlockCardProps {
  block: BlockSummary;
  groupKey: string;
  priority?: boolean;
  onOpen: (groupKey: string, block: BlockSummary) => void;
  onNavigateChannel: (href: string) => void;
  onConnectionsChanged: () => void;
}

const FeedLocalBlockCard = React.memo(function FeedLocalBlockCard({
  block,
  groupKey,
  priority = false,
  onOpen,
  onNavigateChannel,
  onConnectionsChanged,
}: FeedLocalBlockCardProps) {
  const [connectOpen, setConnectOpen] = useState(false);
  const [popoverMounted, setPopoverMounted] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const connectTriggerRef = useRef<HTMLButtonElement | null>(null);

  const presentation = resolveBlockPresentation(block);
  const effectiveType = presentation.effectiveType;
  const previewImageUrl = presentation.previewImageUrl;
  const imgFailed = Boolean(previewImageUrl && failedUrl === previewImageUrl);
  const hasThumb = Boolean(previewImageUrl && !imgFailed);
  const safeSourceUrl = presentation.safeSourceUrl;
  const host = presentation.hostname;
  const displayTitle = presentation.displayTitle;
  const attachmentChip = presentation.attachmentChip;
  const authorLabel =
    effectiveType === "Channel" && block.linkedChannel
      ? `@${block.linkedChannel.ownerUsername}`
      : block.authorFullName || block.authorUsername || "loc.al";
  const relativeAddedLabel = formatRelativeTime(block.createdAt);
  const intrinsicWidth =
    block.width && block.height ? block.width : undefined;
  const intrinsicHeight =
    block.width && block.height ? block.height : undefined;
  const useBorderedFrame =
    effectiveType === "Channel" ||
    effectiveType === "Text" ||
    ((effectiveType === "Attachment" ||
      effectiveType === "Link" ||
      effectiveType === "Media") &&
      !hasThumb);

  const handleActivate = () => {
    if (connectOpen) return;
    if (effectiveType === "Channel" && block.linkedChannel) {
      onNavigateChannel(
        `/${encodeURIComponent(block.linkedChannel.ownerUsername)}/${encodeURIComponent(block.linkedChannel.slug)}`
      );
      return;
    }
    onOpen(groupKey, block);
  };

  return (
    <article
      className={cn(
        "group relative flex w-[var(--arena-grid-min-col,315px)] max-w-full min-w-0 flex-col max-[520px]:w-full",
        connectOpen && "z-30"
      )}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={handleActivate}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleActivate();
          }
        }}
        className={cn(
          "arena-block-cell relative w-full cursor-pointer overflow-hidden text-left focus-visible:outline-2 focus-visible:outline-arena-focus",
          effectiveType === "Channel"
            ? undefined
            : useBorderedFrame
              ? "arena-block-frame"
              : "arena-block-stage"
        )}
      >
        {effectiveType === "Image" && (
          <div className="flex h-full w-full items-center justify-center bg-transparent">
            {hasThumb && previewImageUrl ? (
              <ProgressiveBlockImage
                src={previewImageUrl}
                blurSrc={presentation.lowResPreviewUrl}
                alt={block.altText || displayTitle}
                width={intrinsicWidth}
                height={intrinsicHeight}
                priority={priority}
                onError={() => setFailedUrl(previewImageUrl)}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 p-4 text-center text-xs text-arena-fg-muted">
                <ArenaIcon name="Asterisk" size={16} />
                <span className="max-w-[200px] truncate">{displayTitle}</span>
              </div>
            )}
          </div>
        )}

        {effectiveType === "Text" && (
          <div className="relative flex h-full w-full flex-col justify-between overflow-hidden bg-arena-bg p-6">
            <div className="overflow-hidden">
              <MarkdownProse
                content={block.contentMd || block.descriptionMd || ""}
                compact
                className="line-clamp-[9]"
              />
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-arena-bg to-transparent"
            />
          </div>
        )}

        {effectiveType === "Link" &&
          (hasThumb && previewImageUrl ? (
            <div className="relative flex h-full w-full items-center justify-center bg-transparent">
              <ProgressiveBlockImage
                src={previewImageUrl}
                blurSrc={presentation.lowResPreviewUrl}
                alt={block.altText || displayTitle}
                width={intrinsicWidth}
                height={intrinsicHeight}
                priority={priority}
                onError={() => setFailedUrl(previewImageUrl)}
                className="max-h-full max-w-full object-contain"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center justify-center rounded-[2px] bg-black/75 px-1.5 text-white"
              >
                <ExternalLink className="h-3 w-3" />
              </span>
            </div>
          ) : (
            <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-6">
              <div className="flex items-center justify-between gap-2 text-arena-fg-muted">
                <Globe className="h-4 w-4 shrink-0" aria-hidden="true" />
                <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden="true" />
              </div>
              <div className="space-y-1.5 overflow-hidden">
                {displayTitle && displayTitle !== host && (
                  <p className="line-clamp-3 text-sm font-medium leading-snug text-arena-fg">
                    {displayTitle}
                  </p>
                )}
                <p className="line-clamp-4 text-[13px] leading-relaxed text-arena-fg-secondary">
                  {presentation.webSnippet || safeSourceUrl}
                </p>
              </div>
              <span className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                {host || "Link"}
              </span>
            </div>
          ))}

        {effectiveType === "Attachment" &&
          (hasThumb && previewImageUrl ? (
            <div className="relative flex h-full w-full items-center justify-center bg-transparent">
              <ProgressiveBlockImage
                src={previewImageUrl}
                blurSrc={presentation.lowResPreviewUrl}
                alt={block.altText || displayTitle}
                width={intrinsicWidth}
                height={intrinsicHeight}
                priority={priority}
                onError={() => setFailedUrl(previewImageUrl)}
                className="max-h-full max-w-full object-contain"
              />
              <span
                aria-hidden="true"
                className="arena-mono-axis pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center rounded-[2px] bg-black/75 px-1.5 text-[11px] font-medium tracking-wide text-white uppercase"
              >
                {attachmentChip}
              </span>
            </div>
          ) : (
            <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-6">
              <div className="flex items-center justify-between text-xs text-arena-fg-muted">
                <FileText className="h-4 w-4" aria-hidden="true" />
                <span className="arena-mono-axis uppercase">
                  {attachmentChip}
                </span>
              </div>
              <div className="space-y-1.5">
                <p className="line-clamp-3 text-sm font-medium leading-snug text-arena-fg">
                  {displayTitle}
                </p>
                {block.fileSizeBytes ? (
                  <p className="arena-mono-axis text-xs text-arena-fg-muted">
                    {formatFileSize(block.fileSizeBytes)}
                  </p>
                ) : null}
              </div>
              <p className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                {block.mimeType || "Attachment"}
              </p>
            </div>
          ))}

        {effectiveType === "Media" && (
          <div className="relative flex h-full w-full items-center justify-center bg-transparent">
            {hasThumb && previewImageUrl ? (
              <ProgressiveBlockImage
                src={previewImageUrl}
                blurSrc={presentation.lowResPreviewUrl}
                alt={block.altText || displayTitle}
                width={intrinsicWidth}
                height={intrinsicHeight}
                priority={priority}
                onError={() => setFailedUrl(previewImageUrl)}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-6">
                <Play className="h-4 w-4 text-arena-fg-muted" aria-hidden="true" />
                <div className="space-y-1.5 overflow-hidden">
                  <p className="line-clamp-3 text-sm font-medium leading-snug text-arena-fg">
                    {displayTitle}
                  </p>
                  {presentation.webSnippet && (
                    <p className="line-clamp-4 text-[13px] leading-relaxed text-arena-fg-secondary">
                      {presentation.webSnippet}
                    </p>
                  )}
                </div>
                <span className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                  {host || "Media"}
                </span>
              </div>
            )}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center justify-center rounded-[2px] bg-black/75 px-1.5 text-white"
            >
              <Play className="h-3 w-3 fill-current" />
            </span>
          </div>
        )}

        {effectiveType === "Channel" && (
          <ArenaChannelTile
            title={block.linkedChannel?.title || displayTitle}
            ownerLabel={
              block.linkedChannel?.ownerUsername || block.authorUsername
            }
            blockCount={block.linkedChannel?.blockCount}
            visibility={block.linkedChannel?.visibility ?? "closed"}
          />
        )}

        {/* Minimal Are.na Hover Overlay */}
        <BlockHoverOverlay
          active={connectOpen}
          connectTriggerRef={connectTriggerRef}
          onConnectToggle={(e) => {
            e.stopPropagation();
            connectTriggerRef.current = e.currentTarget;
            setPopoverMounted(true);
            setConnectOpen((prev) => !prev);
          }}
          authorLabel={authorLabel}
          timestampLabel={relativeAddedLabel}
          externalHref={safeSourceUrl}
          externalTitle={`Open ${host || "source"}`}
          externalAriaLabel={`Open external source ${host || ""}`}
        />
      </div>

      {(connectOpen || popoverMounted) && (
        <ConnectPopover
          blockId={
            effectiveType === "Channel" && block.linkedChannel
              ? undefined
              : block.id
          }
          linkedChannelId={
            effectiveType === "Channel" && block.linkedChannel
              ? block.linkedChannel.id
              : undefined
          }
          blockTitle={displayTitle}
          open={connectOpen}
          triggerRef={connectTriggerRef}
          onClose={() => setConnectOpen(false)}
          onConnectionsChanged={onConnectionsChanged}
        />
      )}

      {/* Unified Are.na caption footer */}
      <div className="mt-[10px] min-h-[36px] px-[10px] text-center">
        <button
          type="button"
          onClick={handleActivate}
          className="block w-full cursor-pointer truncate text-[13px] font-normal text-arena-fg-secondary transition-colors group-hover:text-arena-fg hover:underline"
        >
          {displayTitle}
        </button>
        <p className="mt-0.5 truncate text-xs text-arena-fg-muted">
          {authorLabel} · {effectiveType}
        </p>
      </div>
    </article>
  );
});
FeedLocalBlockCard.displayName = "FeedLocalBlockCard";

interface FeedArenaBlockCardProps {
  block: BridgeRemoteBlockPreview;
  groupKey: string;
  blockIndex: number;
  connectKey: string;
  priority?: boolean;
  fallbackAuthor: string;
  isConnectOpen: boolean;
  onToggleConnect: (connectKey: string) => void;
  onCloseConnect: () => void;
  onOpenLightbox: (groupKey: string, blockIndex: number) => void;
  onJobQueued: (job: BridgeJobStatus) => void;
}

const FeedArenaBlockCard = React.memo(function FeedArenaBlockCard({
  block,
  groupKey,
  blockIndex,
  connectKey,
  priority = false,
  fallbackAuthor,
  isConnectOpen,
  onToggleConnect,
  onCloseConnect,
  onOpenLightbox,
  onJobQueued,
}: FeedArenaBlockCardProps) {
  const [popoverMounted, setPopoverMounted] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const connectTriggerRef = useRef<HTMLButtonElement | null>(null);

  const resolvedMime =
    block.attachmentContentType || block.imageContentType || null;
  const isGif = Boolean(
    resolvedMime?.toLowerCase().includes("image/gif") ||
      /\.gif(?:$|\?|#)/i.test(block.previewImageUrl ?? "")
  );
  const presentation = resolveBlockPresentation({
    type: block.type,
    title: block.title || block.attachmentFilename,
    descriptionMd: block.descriptionMd,
    contentMd: block.contentMd,
    sourceUrl: block.sourceUrl,
    embedHtml: block.embedHtml,
    localFilePath:
      block.type === "Attachment"
        ? block.attachmentUrl || block.previewImageUrl || block.thumbnailUrl
        : block.previewImageUrl || block.thumbnailUrl,
    thumbFilePath: isGif
      ? null
      : block.thumbnailUrl || block.previewImageUrl,
    smallImageUrl: block.smallImageUrl ?? null,
    squareImageUrl: block.squareImageUrl ?? null,
    mimeType: resolvedMime,
    linkedChannelId: null,
    linkedChannel: null,
  });
  const effectiveType = presentation.effectiveType;
  const previewUrl = presentation.previewImageUrl;
  const imgFailed = Boolean(previewUrl && failedUrl === previewUrl);
  const hasThumb = Boolean(previewUrl && !imgFailed);
  const safeSourceUrl = presentation.safeSourceUrl;
  const host = presentation.hostname;
  const displayTitle = presentation.displayTitle;
  const attachmentChip = presentation.attachmentChip;
  const authorLabel = block.authorName || block.authorSlug || fallbackAuthor;
  const relativeAddedLabel = block.updatedAt
    ? formatRelativeTime(block.updatedAt)
    : null;
  const useBorderedFrame =
    effectiveType === "Text" ||
    ((effectiveType === "Attachment" ||
      effectiveType === "Link" ||
      effectiveType === "Media") &&
      !hasThumb);

  return (
    <article
      className={cn(
        "group relative flex w-[var(--arena-grid-min-col,315px)] max-w-full min-w-0 flex-col max-[520px]:w-full",
        isConnectOpen && "z-30"
      )}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          if (isConnectOpen) return;
          onOpenLightbox(groupKey, blockIndex);
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (!isConnectOpen) onOpenLightbox(groupKey, blockIndex);
          }
        }}
        className={cn(
          "arena-block-cell relative w-full cursor-pointer overflow-hidden text-left focus-visible:outline-2 focus-visible:outline-arena-focus",
          useBorderedFrame ? "arena-block-frame" : "arena-block-stage"
        )}
      >
        {effectiveType === "Image" && (
          <div className="flex h-full w-full items-center justify-center bg-transparent">
            {hasThumb && previewUrl ? (
              <ProgressiveBlockImage
                src={previewUrl}
                blurSrc={presentation.lowResPreviewUrl}
                alt={displayTitle}
                priority={priority}
                onError={() => setFailedUrl(previewUrl)}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 p-4 text-center text-xs text-arena-fg-muted">
                <ArenaIcon name="Asterisk" size={16} />
                <span className="max-w-[200px] truncate">{displayTitle}</span>
              </div>
            )}
          </div>
        )}

        {effectiveType === "Text" && (
          <div className="relative flex h-full w-full flex-col justify-between overflow-hidden bg-arena-bg p-6">
            <div className="overflow-hidden">
              <MarkdownProse
                content={block.contentMd || block.descriptionMd || displayTitle}
                compact
                className="line-clamp-[9]"
              />
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-arena-bg to-transparent"
            />
          </div>
        )}

        {effectiveType === "Link" &&
          (hasThumb && previewUrl ? (
            <div className="relative flex h-full w-full items-center justify-center bg-transparent">
              <ProgressiveBlockImage
                src={previewUrl}
                blurSrc={presentation.lowResPreviewUrl}
                alt={displayTitle}
                priority={priority}
                onError={() => setFailedUrl(previewUrl)}
                className="max-h-full max-w-full object-contain"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center justify-center rounded-[2px] bg-black/75 px-1.5 text-white"
              >
                <ExternalLink className="h-3 w-3" />
              </span>
            </div>
          ) : (
            <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-6">
              <div className="flex items-center justify-between gap-2 text-arena-fg-muted">
                <Globe className="h-4 w-4 shrink-0" aria-hidden="true" />
                <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden="true" />
              </div>
              <div className="space-y-1.5 overflow-hidden">
                {displayTitle && displayTitle !== host && (
                  <p className="line-clamp-3 text-sm font-medium leading-snug text-arena-fg">
                    {displayTitle}
                  </p>
                )}
                <p className="line-clamp-4 text-[13px] leading-relaxed text-arena-fg-secondary">
                  {presentation.webSnippet || safeSourceUrl}
                </p>
              </div>
              <span className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                {host || "Link"}
              </span>
            </div>
          ))}

        {effectiveType === "Attachment" &&
          (hasThumb && previewUrl ? (
            <div className="relative flex h-full w-full items-center justify-center bg-transparent">
              <ProgressiveBlockImage
                src={previewUrl}
                blurSrc={presentation.lowResPreviewUrl}
                alt={displayTitle}
                priority={priority}
                onError={() => setFailedUrl(previewUrl)}
                className="max-h-full max-w-full object-contain"
              />
              <span
                aria-hidden="true"
                className="arena-mono-axis pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center rounded-[2px] bg-black/75 px-1.5 text-[11px] font-medium tracking-wide text-white uppercase"
              >
                {attachmentChip}
              </span>
            </div>
          ) : (
            <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-6">
              <div className="flex items-center justify-between text-xs text-arena-fg-muted">
                <FileText className="h-4 w-4" aria-hidden="true" />
                <span className="arena-mono-axis uppercase">
                  {attachmentChip}
                </span>
              </div>
              <div className="space-y-1.5">
                <p className="line-clamp-3 text-sm font-medium leading-snug text-arena-fg">
                  {block.attachmentFilename || displayTitle}
                </p>
                {block.attachmentFileSize ? (
                  <p className="arena-mono-axis text-xs text-arena-fg-muted">
                    {formatFileSize(block.attachmentFileSize)}
                  </p>
                ) : null}
              </div>
              <p className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                {block.attachmentContentType || "Attachment"}
              </p>
            </div>
          ))}

        {effectiveType === "Media" && (
          <div className="relative flex h-full w-full items-center justify-center bg-transparent">
            {hasThumb && previewUrl ? (
              <ProgressiveBlockImage
                src={previewUrl}
                blurSrc={presentation.lowResPreviewUrl}
                alt={displayTitle}
                priority={priority}
                onError={() => setFailedUrl(previewUrl)}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-6">
                <Play className="h-4 w-4 text-arena-fg-muted" aria-hidden="true" />
                <div className="space-y-1.5 overflow-hidden">
                  <p className="line-clamp-3 text-sm font-medium leading-snug text-arena-fg">
                    {displayTitle}
                  </p>
                  {presentation.webSnippet && (
                    <p className="line-clamp-4 text-[13px] leading-relaxed text-arena-fg-secondary">
                      {presentation.webSnippet}
                    </p>
                  )}
                </div>
                <span className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                  {host || "Media"}
                </span>
              </div>
            )}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center justify-center rounded-[2px] bg-black/75 px-1.5 text-white"
            >
              <Play className="h-3 w-3 fill-current" />
            </span>
          </div>
        )}

        {/* Minimal Are.na Hover Overlay */}
        <BlockHoverOverlay
          active={isConnectOpen}
          connectTriggerRef={connectTriggerRef}
          onConnectToggle={(e) => {
            e.stopPropagation();
            connectTriggerRef.current = e.currentTarget;
            setPopoverMounted(true);
            onToggleConnect(connectKey);
          }}
          authorLabel={authorLabel}
          timestampLabel={relativeAddedLabel}
          externalHref={safeSourceUrl}
          externalTitle={`Open ${host || "source"}`}
          externalAriaLabel={`Open external source ${host || ""}`}
        />
      </div>

      {(isConnectOpen || popoverMounted) && (
        <BridgeConnectPopover
          arenaBlockId={block.arenaBlockId}
          blockTitle={block.title}
          open={isConnectOpen}
          triggerRef={connectTriggerRef}
          onClose={onCloseConnect}
          onJobQueued={onJobQueued}
        />
      )}

      {/* Unified Are.na caption footer */}
      <div className="mt-[10px] min-h-[36px] px-[10px] text-center">
        <button
          type="button"
          onClick={() => onOpenLightbox(groupKey, blockIndex)}
          className="block w-full cursor-pointer truncate text-[13px] font-normal text-arena-fg-secondary transition-colors group-hover:text-arena-fg hover:underline"
        >
          {displayTitle}
        </button>
        <p className="mt-0.5 truncate text-xs text-arena-fg-muted">
          {authorLabel} · {block.type}
        </p>
      </div>
    </article>
  );
});
FeedArenaBlockCard.displayName = "FeedArenaBlockCard";

export function HomeWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const { openNewChannel } = useAppChrome();
  const { authenticated, user: authUser, arenaConnection } = useAuth();

  const paramTab = searchParams.get("tab");
  const paramMode = searchParams.get("mode");
  const paramView = searchParams.get("view");
  const paramExplore = searchParams.get("explore");
  const paramSource = searchParams.get("source");

  const resolvedNav = resolveHomeNavigationFromQuery({
    view: paramView ?? (paramMode === "discovery" ? "explore" : paramMode),
    tab: paramTab,
    explore: paramExplore,
  });
  const urlView: HomeView = resolvedNav.view;
  const urlExploreView: "all" | "channels" | "blocks" =
    resolvedNav.exploreKind ?? "all";
  const urlFeedSource: FeedSourceFilter =
    paramSource === "arena" || paramSource === "local" ? paramSource : "all";
  const urlNavSignature = `${urlView}|${urlExploreView}|${urlFeedSource}`;

  const [activeView, setActiveView] = useState<HomeView>(urlView);
  const [exploreInitialView, setExploreInitialView] = useState<
    "all" | "channels" | "blocks"
  >(urlExploreView);
  const [feedSource, setFeedSource] = useState<FeedSourceFilter>(urlFeedSource);
  const [prevUrlNavSignature, setPrevUrlNavSignature] =
    useState(urlNavSignature);

  if (prevUrlNavSignature !== urlNavSignature) {
    setPrevUrlNavSignature(urlNavSignature);
    setActiveView(urlView);
    setExploreInitialView(urlExploreView);
    setFeedSource(urlFeedSource);
  }

  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      const nextNav = resolveHomeNavigationFromQuery({
        view:
          params.get("view") ??
          (params.get("mode") === "discovery" ? "explore" : params.get("mode")),
        tab: params.get("tab"),
        explore: params.get("explore"),
      });
      setActiveView(nextNav.view);
      setExploreInitialView(nextNav.exploreKind ?? "all");
      const rawSrc = params.get("source");
      setFeedSource(rawSrc === "arena" || rawSrc === "local" ? rawSrc : "all");
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const navigateHome = useCallback(
    (next: {
      view?: HomeView;
      explore?: "all" | "channels" | "blocks";
      source?: FeedSourceFilter;
    }) => {
      const targetView = next.view ?? activeView;
      const targetSource = next.source ?? feedSource;
      const targetExplore = next.explore ?? exploreInitialView;

      setActiveView(targetView);
      if (next.source !== undefined) {
        setFeedSource(targetSource);
      }
      if (next.explore !== undefined) {
        setExploreInitialView(targetExplore);
      }

      const href = buildUrlWithParams("/", {
        mode: targetView === "explore" ? "discovery" : undefined,
        explore:
          targetView === "explore" && next.explore && next.explore !== "all"
            ? next.explore
            : undefined,
        source:
          targetView === "feed" && targetSource !== "all"
            ? targetSource
            : undefined,
      });
      syncUrlInPlace(href, "replace");
    },
    [activeView, exploreInitialView, feedSource]
  );

  const cachedFeed = getCachedRoute<HomeFeedFetchPayload>(HOME_FEED_KEY)?.data;
  const cachedChannels =
    getCachedRoute<HomeChannelsFetchPayload>(HOME_CHANNELS_KEY)?.data;
  const cachedArenaFeed =
    getCachedRoute<ArenaFeedResponse>(HOME_ARENA_FEED_KEY)?.data;
  const hasWarmLocalCache = Boolean(cachedFeed && !cachedFeed.dbUnavailable);

  const [feedGroups, setFeedGroups] = useState<FeedGroupItem[]>(
    cachedFeed?.groups ?? []
  );
  const [owner, setOwner] = useState<UserSummary | null>(
    cachedFeed?.owner ?? null
  );
  const [channels, setChannels] = useState<ChannelSummary[]>(
    cachedChannels?.channels ?? []
  );

  // Live Are.na feed state
  const [arenaFeedItems, setArenaFeedItems] = useState<ArenaFeedActivityItem[]>(
    cachedArenaFeed?.items ?? []
  );
  const [arenaNextCursor, setArenaNextCursor] = useState<string | null>(
    cachedArenaFeed?.meta?.nextCursor ?? null
  );
  const [arenaHasMore, setArenaHasMore] = useState(
    Boolean(cachedArenaFeed?.meta?.hasMore)
  );
  const [arenaFeedLoadedKey, setArenaFeedLoadedKey] = useState<string | null>(
    cachedArenaFeed ? "true|0" : null
  );
  const [arenaFeedLoadingMore, setArenaFeedLoadingMore] = useState(false);
  const [arenaFeedNotice, setArenaFeedNotice] = useState<string | null>(
    cachedArenaFeed?.notice ?? null
  );
  const [openConnectBlockKey, setOpenConnectBlockKey] = useState<string | null>(
    null
  );
  const [connectBanner, setConnectBanner] = useState<string | null>(null);

  // Active modal lightbox state for live Are.na network blocks
  const [activeArenaLightbox, setActiveArenaLightbox] = useState<{
    items: DiscoveryFeedItem[];
    index: number;
  } | null>(null);

  const [loadedKey, setLoadedKey] = useState<string | null>(
    hasWarmLocalCache ? "0" : null
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const arenaConnected = Boolean(authenticated && arenaConnection?.connected);
  const requestKey = `${reloadTick}`;
  const loading = loadedKey !== requestKey;

  const loadWorkspace = useCallback(() => {
    invalidateRouteCache("/api/feed");
    invalidateRouteCache("/api/channels");
    invalidateRouteCache("/api/arena/feed");
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    const unsubCreated = subscribeBlockCreatedEvent(() => {
      loadWorkspace();
    });
    const unsubVault = subscribeVaultMutation((event) => {
      if (event.kind === "block-created") return;
      loadWorkspace();
    });
    return () => {
      unsubCreated();
      unsubVault();
    };
  }, [loadWorkspace]);

  // Load local feed & channels via SWR route cache without blocking Feed paint on /api/channels
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const currentKey = `${reloadTick}`;
    const force = reloadTick > 0;

    const applyFeed = (feedData: HomeFeedFetchPayload) => {
      if (cancelled) return;
      setDbUnavailable(false);
      setErrorMessage(null);
      const nextFeedGroups = feedData.groups ?? [];
      setFeedGroups(nextFeedGroups);
      seedBlockPreviews(nextFeedGroups.flatMap((g) => g.blocks));
      setOwner(feedData.owner ?? null);
      setLoadedKey(currentKey);
    };

    const applyChannels = (channelsData: HomeChannelsFetchPayload) => {
      if (cancelled) return;
      setChannels(channelsData.channels ?? []);
    };

    const fetchFeed = () =>
      fetchJsonRoute<HomeFeedFetchPayload>(HOME_FEED_KEY, {
        signal: controller.signal,
      });

    const fetchChannels = () =>
      fetchJsonRoute<HomeChannelsFetchPayload>(HOME_CHANNELS_KEY, {
        signal: controller.signal,
      });

    fetchRouteSWR<HomeFeedFetchPayload>(HOME_FEED_KEY, fetchFeed, {
      force,
      signal: controller.signal,
      onUpdate: applyFeed,
    })
      .then((feedData) => {
        applyFeed(feedData);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof RouteFetchError) {
          setDbUnavailable(err.dbUnavailable);
          setErrorMessage(err.message);
          if (err.dbUnavailable) {
            setFeedGroups([]);
            setChannels([]);
          }
        } else {
          setDbUnavailable(false);
          setErrorMessage("Unable to reach loc.al server routes.");
        }
        setLoadedKey(currentKey);
      });

    fetchRouteSWR<HomeChannelsFetchPayload>(HOME_CHANNELS_KEY, fetchChannels, {
      force,
      signal: controller.signal,
      onUpdate: applyChannels,
    })
      .then((channelsData) => {
        applyChannels(channelsData);
      })
      .catch(() => {
        // Non-blocking background metadata fetch for Feed channel link resolution and Explore.
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [reloadTick]);

  const arenaFeedRequestKey = `${arenaConnected}|${reloadTick}`;
  const arenaFeedLoading =
    arenaConnected && arenaFeedLoadedKey !== arenaFeedRequestKey;
  const activeArenaFeedItems = useMemo(
    () => (arenaConnected ? arenaFeedItems : []),
    [arenaConnected, arenaFeedItems]
  );
  const activeArenaFeedNotice = arenaConnected ? arenaFeedNotice : null;

  // Load live Are.na feed when signed in & connected (SWR cached)
  useEffect(() => {
    if (!arenaConnected) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const currentArenaKey = `${arenaConnected}|${reloadTick}`;
    const force = reloadTick > 0;

    const applyArena = (data: ArenaFeedResponse) => {
      if (cancelled) return;
      setArenaFeedItems(data.items ?? []);
      setArenaNextCursor(data.meta?.nextCursor ?? null);
      setArenaHasMore(Boolean(data.meta?.hasMore));
      setArenaFeedNotice(data.notice ?? null);
      setArenaFeedLoadedKey(currentArenaKey);
    };

    fetchRouteSWR<ArenaFeedResponse>(
      HOME_ARENA_FEED_KEY,
      () =>
        fetchJsonRoute<ArenaFeedResponse>(HOME_ARENA_FEED_KEY, {
          signal: controller.signal,
        }),
      { force, signal: controller.signal, onUpdate: applyArena }
    )
      .then((data) => {
        applyArena(data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setArenaFeedNotice(
          err instanceof Error
            ? err.message
            : "Could not reach Are.na live feed right now."
        );
        setArenaFeedLoadedKey(currentArenaKey);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [arenaConnected, reloadTick]);

  const handleLoadMoreArenaFeed = async () => {
    if (!arenaNextCursor || arenaFeedLoadingMore) return;
    setArenaFeedLoadingMore(true);
    try {
      const res = await fetch(
        `/api/arena/feed?limit=20&next=${encodeURIComponent(arenaNextCursor)}`,
        { cache: "no-store" }
      );
      const data = await safeReadJson<ArenaFeedResponse & { error?: string }>(res);
      if (!res.ok) {
        setArenaFeedNotice(data.error ?? "Unable to load older Are.na activity.");
        return;
      }
      setArenaFeedItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const merged = [...prev];
        for (const item of data.items ?? []) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
      setArenaNextCursor(data.meta?.nextCursor ?? null);
      setArenaHasMore(Boolean(data.meta?.hasMore));
    } catch {
      setArenaFeedNotice("Network error while loading older Are.na activity.");
    } finally {
      setArenaFeedLoadingMore(false);
    }
  };

  const effectiveSourceFilter: FeedSourceFilter = arenaConnected
    ? feedSource
    : "local";

  const filteredLocalFeedGroups = useMemo(() => {
    if (effectiveSourceFilter === "local") {
      return feedGroups.filter((g) => g.channel.isOwnChannel !== false);
    }
    return feedGroups;
  }, [effectiveSourceFilter, feedGroups]);

  const filteredArenaFeedItems = useMemo(() => {
    if (effectiveSourceFilter !== "arena") {
      return activeArenaFeedItems;
    }
    const myArenaUserId = arenaConnection?.arenaUserId ?? null;
    const myArenaSlug = arenaConnection?.arenaUsername?.toLowerCase() ?? null;
    return activeArenaFeedItems.filter((item) => {
      if (myArenaUserId !== null && item.actor.id === myArenaUserId) {
        return false;
      }
      if (myArenaSlug && item.actor.slug?.toLowerCase() === myArenaSlug) {
        return false;
      }
      return true;
    });
  }, [
    activeArenaFeedItems,
    arenaConnection?.arenaUserId,
    arenaConnection?.arenaUsername,
    effectiveSourceFilter,
  ]);

  const unifiedEntries = useMemo(
    () =>
      mergeUnifiedFeedItems(
        filteredLocalFeedGroups,
        filteredArenaFeedItems,
        effectiveSourceFilter
      ),
    [filteredLocalFeedGroups, filteredArenaFeedItems, effectiveSourceFilter]
  );

  const feedBatch = useInfiniteScrollBatch(
    unifiedEntries.length,
    10,
    `${effectiveSourceFilter}|${reloadTick}`,
    activeView === "feed" && !loading
  );

  const visibleFeedEntries = useMemo(
    () => unifiedEntries.slice(0, feedBatch.visibleCount),
    [feedBatch.visibleCount, unifiedEntries]
  );

  const openArenaFeedLightbox = useCallback(
    (items: DiscoveryFeedItem[], index: number) => {
      setActiveArenaLightbox({ items, index });
      const target = items[index];
      const canonicalId = target
        ? buildCanonicalBlockId({
            localBlockId: target.localBlockId,
            arenaBlockId: target.arenaBlockId,
          })
        : null;
      if (canonicalId && typeof window !== "undefined") {
        window.history.pushState(
          { locAlRemoteLightbox: true, blockId: canonicalId },
          "",
          buildLightboxHashUrl(
            window.location.pathname,
            window.location.search,
            canonicalId
          )
        );
      }
    },
    []
  );

  const stepArenaFeedLightbox = useCallback((nextIndex: number) => {
    setActiveArenaLightbox((prev) => {
      if (!prev || nextIndex < 0 || nextIndex >= prev.items.length) return prev;
      const target = prev.items[nextIndex];
      const canonicalId = target
        ? buildCanonicalBlockId({
            localBlockId: target.localBlockId,
            arenaBlockId: target.arenaBlockId,
          })
        : null;
      if (canonicalId && typeof window !== "undefined") {
        window.history.replaceState(
          { locAlRemoteLightbox: true, blockId: canonicalId },
          "",
          buildLightboxHashUrl(
            window.location.pathname,
            window.location.search,
            canonicalId
          )
        );
      }
      return { ...prev, index: nextIndex };
    });
  }, []);

  const closeArenaFeedLightbox = useCallback(() => {
    setActiveArenaLightbox(null);
    if (typeof window === "undefined") return;
    if (
      (window.history.state as { locAlRemoteLightbox?: boolean } | null)
        ?.locAlRemoteLightbox
    ) {
      window.history.back();
    } else if (window.location.hash.startsWith("#block=")) {
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}`
      );
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = (event: PopStateEvent) => {
      const state = event.state as { locAlRemoteLightbox?: boolean } | null;
      if (!state?.locAlRemoteLightbox) {
        setActiveArenaLightbox(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Lookup maps so external Are.na users/channels are NEVER attributed under your own username
  const ownerUsername = owner?.username ?? null;
  const authUsername = authUser?.username ?? null;
  const localUsernameByLower = useMemo(() => {
    const map = new Map<string, string>();
    if (ownerUsername) {
      map.set(ownerUsername.toLowerCase(), ownerUsername);
    }
    if (authUsername) {
      map.set(authUsername.toLowerCase(), authUsername);
    }
    for (const ch of channels) {
      if (ch.ownerUsername) {
        map.set(ch.ownerUsername.toLowerCase(), ch.ownerUsername);
      }
    }
    return map;
  }, [authUsername, channels, ownerUsername]);

  const localChannelByOwnerSlug = useMemo(() => {
    const map = new Map<string, ChannelSummary>();
    for (const ch of channels) {
      const key = `${ch.ownerUsername.toLowerCase()}/${ch.slug.toLowerCase()}`;
      map.set(key, ch);
    }
    return map;
  }, [channels]);

  const handleChannelCreated = useCallback(
    (channel: ChannelSummary) => {
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      setChannels((prev) => [channel, ...prev]);
      router.push(`/${channel.ownerUsername}/${channel.slug}`);
    },
    [router]
  );

  useChromeChannelCreated(handleChannelCreated);

  const connectBannerTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (connectBannerTimerRef.current !== null) {
        window.clearTimeout(connectBannerTimerRef.current);
        connectBannerTimerRef.current = null;
      }
    };
  }, []);

  const handleJobQueued = useCallback((job: BridgeJobStatus) => {
    setConnectBanner(
      `Queued “${job.name}” to mirror locally and connect to your channel.`
    );
    if (connectBannerTimerRef.current !== null) {
      window.clearTimeout(connectBannerTimerRef.current);
    }
    connectBannerTimerRef.current = window.setTimeout(() => {
      connectBannerTimerRef.current = null;
      setConnectBanner(null);
    }, 6000);
  }, []);

  const feedEntryDerived = useMemo(() => {
    const localBlockIdsByKey = new Map<string, string[]>();
    const arenaLightboxItemsByKey = new Map<string, DiscoveryFeedItem[]>();
    for (const entry of visibleFeedEntries) {
      if (entry.source === "local") {
        localBlockIdsByKey.set(
          entry.key,
          entry.localGroup.blocks.map((b) => b.id)
        );
      } else {
        const group = entry.arenaGroup;
        arenaLightboxItemsByKey.set(
          entry.key,
          group.blocks.map((b) => remoteBlockToDiscoveryItem(b, group))
        );
      }
    }
    return { localBlockIdsByKey, arenaLightboxItemsByKey };
  }, [visibleFeedEntries]);

  const feedEntryDerivedRef = useRef(feedEntryDerived);
  useEffect(() => {
    feedEntryDerivedRef.current = feedEntryDerived;
  }, [feedEntryDerived]);

  const handleOpenLocalFeedBlock = useCallback(
    (groupKey: string, block: BlockSummary) => {
      const siblingIds =
        feedEntryDerivedRef.current.localBlockIdsByKey.get(groupKey) ?? [
          block.id,
        ];
      openBlockModal(block.id, siblingIds, loadWorkspace, block);
    },
    [loadWorkspace, openBlockModal]
  );

  const handleNavigateFeedChannel = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router]
  );

  const handleToggleArenaConnect = useCallback((connectKey: string) => {
    setOpenConnectBlockKey((prev) => (prev === connectKey ? null : connectKey));
  }, []);

  const handleCloseArenaConnect = useCallback(() => {
    setOpenConnectBlockKey(null);
  }, []);

  const handleOpenArenaFeedBlock = useCallback(
    (groupKey: string, blockIndex: number) => {
      const items =
        feedEntryDerivedRef.current.arenaLightboxItemsByKey.get(groupKey);
      if (items && items.length > 0) {
        openArenaFeedLightbox(items, blockIndex);
      }
    },
    [openArenaFeedLightbox]
  );

  const profileUsername = authUser?.username ?? owner?.username ?? "local";
  const activeArenaLightboxItem =
    activeArenaLightbox &&
    activeArenaLightbox.index >= 0 &&
    activeArenaLightbox.index < activeArenaLightbox.items.length
      ? activeArenaLightbox.items[activeArenaLightbox.index]
      : null;

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-page-shell">
        {/* Exact Are.na Breadcrumb-Switcher Page Header */}
        <section className="pb-6 min-[521px]:pb-8">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <nav
              aria-label="Home views"
              className="flex flex-wrap items-center gap-x-[0.5em] gap-y-1 text-[1.75rem] leading-[1.25] font-semibold tracking-[-0.015em] md:text-[2rem] max-[520px]:text-[1.25rem] max-[520px]:leading-[1.45]"
            >
              <Link
                href="/"
                onClick={(e) => {
                  e.preventDefault();
                  navigateHome({ view: "feed" });
                }}
                className="text-arena-fg-muted transition-colors hover:text-arena-fg"
              >
                loc.al
              </Link>

              <span aria-hidden="true" className="text-arena-fg-subtle">
                /
              </span>

              <button
                type="button"
                aria-current={activeView === "feed" ? "page" : undefined}
                onClick={() => navigateHome({ view: "feed" })}
                className={cn(
                  "cursor-pointer transition-colors",
                  activeView === "feed"
                    ? "text-arena-fg"
                    : "text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                <span>Feed</span>
              </button>

              <span
                aria-hidden="true"
                className="inline-block h-[4px] w-[4px] shrink-0 rounded-full bg-arena-fg-subtle"
              />

              <button
                type="button"
                aria-current={activeView === "explore" ? "page" : undefined}
                onClick={() => navigateHome({ view: "explore" })}
                className={cn(
                  "cursor-pointer transition-colors",
                  activeView === "explore"
                    ? "text-arena-fg"
                    : "text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                <span>Explore</span>
              </button>

              <span
                aria-hidden="true"
                className="inline-block h-[4px] w-[4px] shrink-0 rounded-full bg-arena-fg-subtle"
              />

              <Link
                href={`/${encodeURIComponent(profileUsername)}`}
                {...createRoutePrefetchHandlers(
                  profileRouteKey(
                    profileUsername,
                    "sort=updated&visibility=all&origin=all"
                  )
                )}
                className="text-arena-fg-muted transition-colors hover:text-arena-fg"
              >
                Profile
              </Link>
            </nav>

            {/* Quiet inline utility controls with smooth enter/exit */}
            <SmoothBanner
              show={activeView === "feed" && arenaConnected}
              bannerKey="home-feed-source"
            >
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                <div
                  role="group"
                  aria-label="Filter feed source"
                  className="flex items-center gap-2 text-arena-fg-muted"
                >
                  {(
                    [
                      { id: "all", label: "All" },
                      { id: "arena", label: "Network" },
                      { id: "local", label: "My Activity" },
                    ] as const
                  ).map((source, idx) => (
                    <React.Fragment key={source.id}>
                      {idx > 0 && (
                        <span aria-hidden="true" className="text-arena-fg-subtle">
                          ·
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          navigateHome({
                            view: "feed",
                            source: source.id,
                          })
                        }
                        className={cn(
                          "cursor-pointer whitespace-nowrap transition-colors duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
                          feedSource === source.id
                            ? "font-medium text-arena-fg"
                            : "text-arena-fg-muted hover:text-arena-fg"
                        )}
                      >
                        {source.label}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
              </div>
            </SmoothBanner>
          </div>
        </section>

        <SmoothBanner show={Boolean(connectBanner)} bannerKey="home-connect-banner">
          {connectBanner && (
            <div className="pt-5">
              <div className="flex items-center justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-open-border bg-arena-open-bg px-4 py-2.5 text-xs text-arena-open-fg">
                <span className="arena-wrap-anywhere">{connectBanner}</span>
                <Link
                  href="/bridge"
                  className="shrink-0 font-medium underline underline-offset-2"
                >
                  View Bridge
                </Link>
              </div>
            </div>
          )}
        </SmoothBanner>

        {/* PostgreSQL Offline / Error / Loading / Active View */}
        {dbUnavailable ? (
          <div className="py-16">
            <section className="mx-auto max-w-xl rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-6 sm:p-8">
              <div className="flex items-center gap-2 text-xs text-arena-fg-muted">
                <ArenaIcon name="ArenaLogo" size={13} />
                <span>PostgreSQL 17 connection required</span>
              </div>
              <h2 className="mt-3 text-lg font-medium text-arena-fg">
                Database not attached in this environment
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-arena-fg-secondary">
                {errorMessage}
              </p>
              <p className="mt-3 text-xs leading-relaxed text-arena-fg-muted">
                Configure{" "}
                <span className="arena-mono-axis">DATABASE_URL</span> (or{" "}
                <span className="arena-mono-axis">PGHOST</span> /{" "}
                <span className="arena-mono-axis">PGUSER</span> /{" "}
                <span className="arena-mono-axis">PGDATABASE</span>) to enable
                live channels, blocks, connections, and search.
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={loadWorkspace}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Retry connection</span>
                </button>
                <Link
                  href="/settings"
                  className="inline-flex items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
                >
                  <span>Open Settings &amp; Themes</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </section>
          </div>
        ) : errorMessage ? (
          <div className="py-10">
            <section className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg p-5 text-sm text-arena-private-fg">
              {errorMessage}
            </section>
          </div>
        ) : loading ? (
          <section className="py-16 text-center text-sm text-arena-fg-muted">
            Loading archive...
          </section>
        ) : (
          <SmoothViewStage
            viewKey={activeView === "explore" ? "explore" : `feed:${feedSource}`}
          >
            {activeView === "explore" ? (
              /* VIEW 2: ARE.NA EXPLORE (ALL / CHANNELS / BLOCKS) — mounted continuously without destructive key remounts */
              <DiscoveryFeedPanel
                channels={channels}
                initialView={exploreInitialView}
                onVaultUpdated={loadWorkspace}
                onChannelCreated={(channel) =>
                  setChannels((prev) => [channel, ...prev])
                }
              />
            ) : (
              /* VIEW 1: EXACT ARE.NA CENTERED CHRONOLOGICAL FEED */
              <div>
                <SmoothBanner
                  show={Boolean(
                    activeArenaFeedNotice && arenaConnected && feedSource !== "local"
                  )}
                  bannerKey="home-arena-feed-notice"
                >
                  {activeArenaFeedNotice && arenaConnected && feedSource !== "local" && (
                    <div className="pt-6">
                      <div className="mx-auto max-w-3xl rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-4 py-2.5 text-center text-xs text-arena-fg-muted">
                        {activeArenaFeedNotice}
                      </div>
                    </div>
                  )}
                </SmoothBanner>

                {unifiedEntries.length === 0 ? (
              <div className="py-16">
                <div className="mx-auto max-w-xl rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-6 py-12 text-center">
                  <p className="text-sm font-medium text-arena-fg">
                    {arenaFeedLoading
                      ? "Loading live Are.na feed..."
                      : "No feed activity yet."}
                  </p>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={openNewChannel}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>New Channel</span>
                    </button>
                    {channels.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          navigateHome({
                            view: "explore",
                            explore: "channels",
                          })
                        }
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
                      >
                        <span>
                          Explore Channels (
                          <span className="arena-mono-axis">
                            {channels.length}
                          </span>
                          )
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-arena-border">
                {(() => {
                  const entryOffsets: number[] = [];
                  let cardCursor = 0;
                  for (const e of visibleFeedEntries) {
                    entryOffsets.push(cardCursor);
                    cardCursor +=
                      e.source === "local"
                        ? e.localGroup.blocks.length
                        : e.arenaGroup.blocks.length;
                  }
                  return visibleFeedEntries.map((entry, entryIdx) => {
                  const groupStartIndex = entryOffsets[entryIdx] ?? 0;
                  if (entry.source === "local") {
                    const group = entry.localGroup;

                    return (
                      <section
                        key={entry.key}
                        aria-label={`Activity in ${group.channel.title}`}
                        className="py-[var(--arena-section-gap)]"
                      >
                        {/* Centered Are.na Activity Header */}
                        <div className="mx-auto flex max-w-3xl flex-col items-center gap-[5px] text-center">
                          <p className="arena-wrap-anywhere text-[1.5rem] leading-[1.25] text-arena-fg-secondary max-[520px]:text-[1.15rem]">
                            <Link
                              href={`/${encodeURIComponent(group.actorUsername)}`}
                              {...createRoutePrefetchHandlers(
                                profileRouteKey(
                                  group.actorUsername,
                                  "sort=updated&visibility=all&origin=all"
                                )
                              )}
                              className="font-bold text-arena-fg hover:underline"
                            >
                              {group.actorFullName || group.actorUsername}
                            </Link>{" "}
                            connected{" "}
                            <span className="tabular-nums">
                              {group.connectedCount}
                            </span>{" "}
                            {group.connectedCount === 1 ? "block" : "blocks"} to{" "}
                            <Link
                              href={`/${encodeURIComponent(
                                group.channel.ownerUsername
                              )}/${encodeURIComponent(group.channel.slug)}`}
                              {...createRoutePrefetchHandlers(
                                channelRouteKey(group.channel.slug)
                              )}
                              className={cn(
                                "inline-flex items-baseline gap-1.5 font-bold hover:underline",
                                VISIBILITY_TEXT[group.channel.visibility]
                              )}
                            >
                              <span>{group.channel.title}</span>
                              {group.channel.visibility === "private" && (
                                <ArenaIcon
                                  name={VISIBILITY_ICON[group.channel.visibility]}
                                  size={13}
                                />
                              )}
                            </Link>
                          </p>

                          <p className="text-[0.78125rem] leading-[1.35] text-arena-fg-muted">
                            {formatFeedTimestamp(group.latestConnectedAt)}
                          </p>
                        </div>

                        {group.blocks.length > 0 && (
                          <>
                            <div
                              aria-hidden="true"
                              className="h-[var(--arena-section-gap)]"
                            />

                            {/* Centered 315px Flex-Wrap Square Card Grid */}
                            <div className="flex flex-wrap justify-center gap-x-[var(--arena-grid-gap-x)] gap-y-[var(--arena-grid-gap-y)]">
                              {group.blocks.map((block, blockIdx) => (
                                <FeedLocalBlockCard
                                  key={`${group.id}-${block.id}`}
                                  block={block}
                                  groupKey={entry.key}
                                  priority={groupStartIndex + blockIdx < 12}
                                  onOpen={handleOpenLocalFeedBlock}
                                  onNavigateChannel={handleNavigateFeedChannel}
                                  onConnectionsChanged={loadWorkspace}
                                />
                              ))}
                            </div>
                          </>
                        )}
                      </section>
                    );
                  }

                  // Grouped Live Are.na Network Activity Section
                  const group = entry.arenaGroup;
                  const targetChannel = group.targetChannel;
                  const actorSlugLower = group.actor.slug.toLowerCase();
                  const mirroredActorUsername =
                    localUsernameByLower.get(actorSlugLower) ?? null;
                  const actorHref = mirroredActorUsername
                    ? `/${encodeURIComponent(mirroredActorUsername)}`
                    : `/${encodeURIComponent(group.actor.slug)}`;

                  let targetChannelHref: string | null = null;
                  if (targetChannel) {
                    const ownerKey = (targetChannel.ownerSlug || "").toLowerCase();
                    const slugKey = targetChannel.slug.toLowerCase();
                    const mirroredChannel = ownerKey
                      ? localChannelByOwnerSlug.get(`${ownerKey}/${slugKey}`) ??
                        null
                      : null;

                    targetChannelHref = mirroredChannel
                      ? `/${encodeURIComponent(
                          mirroredChannel.ownerUsername
                        )}/${encodeURIComponent(mirroredChannel.slug)}`
                      : `/${encodeURIComponent(
                          targetChannel.ownerSlug || group.actor.slug || "are.na"
                        )}/${encodeURIComponent(targetChannel.slug)}`;
                  }

                  const isConnectionAction =
                    Boolean(targetChannel) &&
                    (group.blocks.length > 0 ||
                      group.actionLabel === "connected" ||
                      group.actionLabel === "added");

                  return (
                    <section
                      key={entry.key}
                      aria-label={`Are.na activity by ${group.actor.name}`}
                      className="py-[var(--arena-section-gap)]"
                    >
                      {/* Centered Are.na Activity Header */}
                      <div className="mx-auto flex max-w-3xl flex-col items-center gap-[5px] text-center">
                        <p className="arena-wrap-anywhere text-[1.5rem] leading-[1.25] text-arena-fg-secondary max-[520px]:text-[1.15rem]">
                          <Link
                            href={actorHref}
                            className="font-bold text-arena-fg hover:underline"
                          >
                            {group.actor.name}
                          </Link>{" "}
                          {isConnectionAction && targetChannel && targetChannelHref ? (
                            <>
                              {group.actionLabel === "added"
                                ? "added"
                                : "connected"}{" "}
                              <span className="tabular-nums">
                                {group.connectedCount}
                              </span>{" "}
                              {group.connectedCount === 1 ? "block" : "blocks"}{" "}
                              to{" "}
                              <Link
                                href={targetChannelHref}
                                className={cn(
                                  "font-bold hover:underline",
                                  VISIBILITY_TEXT[targetChannel.visibility]
                                )}
                              >
                                {targetChannel.title}
                              </Link>
                            </>
                          ) : (
                            <>
                              {group.actionLabel}{" "}
                              {targetChannel && targetChannelHref ? (
                                <Link
                                  href={targetChannelHref}
                                  className={cn(
                                    "font-bold hover:underline",
                                    VISIBILITY_TEXT[targetChannel.visibility]
                                  )}
                                >
                                  {targetChannel.title}
                                </Link>
                              ) : group.subjectLabel ? (
                                <span className="font-bold text-arena-fg">
                                  {group.subjectLabel}
                                </span>
                              ) : null}
                            </>
                          )}
                        </p>

                        <p className="flex flex-wrap items-center justify-center gap-x-2 text-[0.78125rem] leading-[1.35] text-arena-fg-muted">
                          <span>{formatFeedTimestamp(group.latestCreatedAt)}</span>
                          <span aria-hidden="true" className="text-arena-fg-subtle">
                            ·
                          </span>
                          <span>Are.na</span>
                        </p>
                      </div>

                      {group.commentBody && (
                        <p className="arena-wrap-anywhere mx-auto mt-4 max-w-xl whitespace-pre-wrap text-center text-sm leading-relaxed text-arena-fg-secondary">
                          &ldquo;{group.commentBody}&rdquo;
                        </p>
                      )}

                      {group.blocks.length > 0 && (
                        <>
                          <div
                            aria-hidden="true"
                            className="h-[var(--arena-section-gap)]"
                          />

                          {/* Centered 315px Flex-Wrap Square Card Grid */}
                          <div className="flex flex-wrap justify-center gap-x-[var(--arena-grid-gap-x)] gap-y-[var(--arena-grid-gap-y)]">
                            {group.blocks.map((block, blockIndex) => {
                              const connectKey = `${group.id}:${block.arenaBlockId}`;
                              return (
                                <FeedArenaBlockCard
                                  key={connectKey}
                                  block={block}
                                  groupKey={entry.key}
                                  blockIndex={blockIndex}
                                  connectKey={connectKey}
                                  priority={groupStartIndex + blockIndex < 12}
                                  fallbackAuthor={group.actor.name}
                                  isConnectOpen={openConnectBlockKey === connectKey}
                                  onToggleConnect={handleToggleArenaConnect}
                                  onCloseConnect={handleCloseArenaConnect}
                                  onOpenLightbox={handleOpenArenaFeedBlock}
                                  onJobQueued={handleJobQueued}
                                />
                              );
                            })}
                          </div>
                        </>
                      )}
                    </section>
                  );
                });
                })()}
              </div>
            )}

            {(feedBatch.hasMore ||
              (arenaConnected &&
                effectiveSourceFilter !== "local" &&
                arenaHasMore &&
                arenaNextCursor)) && (
              <InfiniteScrollSentinel
                onIntersect={() => {
                  if (feedBatch.hasMore) {
                    feedBatch.loadMore();
                    return;
                  }
                  if (
                    arenaConnected &&
                    effectiveSourceFilter !== "local" &&
                    arenaHasMore &&
                    arenaNextCursor &&
                    !arenaFeedLoadingMore
                  ) {
                    void handleLoadMoreArenaFeed();
                  }
                }}
                disabled={loading || arenaFeedLoadingMore}
                triggerKey={`${feedBatch.visibleCount}|${unifiedEntries.length}`}
              />
            )}

            {/* Cursor continuation fallback for Live Are.na Feed */}
            {arenaConnected &&
              effectiveSourceFilter !== "local" &&
              arenaHasMore &&
              arenaNextCursor && (
                <div className="border-t border-arena-surface py-8 text-center">
                  <button
                    type="button"
                    disabled={arenaFeedLoadingMore}
                    onClick={() => void handleLoadMoreArenaFeed()}
                    className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                  >
                    {arenaFeedLoadingMore
                      ? "Loading older Are.na activity..."
                      : "Load more Are.na activity"}
                  </button>
                </div>
              )}
          </div>
            )}
          </SmoothViewStage>
        )}
      </main>

      {/* Modal BlockLightbox for Are.na network feed blocks */}
      {activeArenaLightboxItem && activeArenaLightbox && (
        <BlockLightbox
          blockId={null}
          discoveryItem={activeArenaLightboxItem}
          mode="modal"
          onClose={closeArenaFeedLightbox}
          onNavigate={() => setActiveArenaLightbox(null)}
          onPrev={
            activeArenaLightbox.index > 0
              ? () => stepArenaFeedLightbox(activeArenaLightbox.index - 1)
              : undefined
          }
          onNext={
            activeArenaLightbox.index < activeArenaLightbox.items.length - 1
              ? () => stepArenaFeedLightbox(activeArenaLightbox.index + 1)
              : undefined
          }
          onBlockChanged={loadWorkspace}
          onDiscoveryPromoted={() => {
            loadWorkspace();
          }}
        />
      )}
    </div>
  );
}
