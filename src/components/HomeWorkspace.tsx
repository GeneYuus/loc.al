"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { motion } from "motion/react";
import {
  ArrowRight,
  ExternalLink,
  FileText,
  Globe,
  Play,
  Plus,
  RefreshCw,
} from "lucide-react";
import { useChromeChannelCreated } from "@/components/AppChrome";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { BlockLightbox } from "@/components/BlockLightbox";
import { BridgeConnectPopover } from "@/components/BridgeConnectPopover";
import { ConnectPopover } from "@/components/ConnectPopover";
import { DiscoveryFeedPanel } from "@/components/DiscoveryFeedPanel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { MarkdownProse } from "@/components/MarkdownProse";
import { PaginationBar } from "@/components/PaginationBar";
import { seedBlockPreviews } from "@/lib/block-cache";
import { subscribeBlockCreatedEvent } from "@/lib/create-flow";
import { isSafeHttpUrl, toMediaUrl } from "@/lib/media-url";
import {
  buildCanonicalBlockId,
  buildUrlWithParams,
  paginateItems,
  parsePageParam,
} from "@/lib/pagination";
import {
  channelRouteKey,
  createRoutePrefetchHandlers,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  profileRouteKey,
} from "@/lib/route-cache";
import { mergeUnifiedFeedItems, type ArenaActivityGroup } from "@/lib/unified-feed";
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
import { IOS_SPRING_TAB } from "@/lib/motion";
import { resolveHomeNavigationFromQuery } from "@/lib/vault-navigation";
import { cn } from "@/lib/utils";

type HomeView = "feed" | "explore";
type FeedSourceFilter = "all" | "arena" | "local";

const NewChannelModal = dynamic(
  () => import("@/components/NewChannelModal").then((m) => m.NewChannelModal),
  { ssr: false }
);

const ArenaConnectModal = dynamic(
  () =>
    import("@/components/ArenaConnectModal").then((m) => m.ArenaConnectModal),
  { ssr: false }
);

const HOME_FEED_KEY = "/api/feed?limit=24";
const HOME_CHANNELS_KEY = "/api/channels?includePreviews=true";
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

const VISIBILITY_SURFACE: Record<ChannelVisibility, string> = {
  open: "arena-channel-open border-arena-open-border",
  closed: "arena-channel-closed border-arena-closed-border",
  private: "arena-channel-private border-arena-private-border",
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
  priority?: boolean;
  onOpen: (block: BlockSummary) => void;
  onConnectionsChanged: () => void;
}

function FeedLocalBlockCard({
  block,
  priority = false,
  onOpen,
  onConnectionsChanged,
}: FeedLocalBlockCardProps) {
  const router = useRouter();
  const [connectOpen, setConnectOpen] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  const previewImageUrl = toMediaUrl(block.thumbFilePath || block.localFilePath);
  const safeSourceUrl = isSafeHttpUrl(block.sourceUrl) ? block.sourceUrl : null;
  const host = getHostname(safeSourceUrl);
  const displayTitle =
    block.title ||
    (block.type === "Channel" && block.linkedChannel?.title) ||
    host ||
    `Untitled ${block.type}`;
  const authorLabel =
    block.type === "Channel" && block.linkedChannel
      ? `@${block.linkedChannel.ownerUsername}`
      : block.authorFullName || block.authorUsername || "loc.al";

  const handleActivate = () => {
    if (connectOpen) return;
    if (block.type === "Channel" && block.linkedChannel) {
      router.push(
        `/${encodeURIComponent(block.linkedChannel.ownerUsername)}/${encodeURIComponent(block.linkedChannel.slug)}`
      );
      return;
    }
    onOpen(block);
  };

  return (
    <article className="group relative flex w-[315px] max-w-full min-w-0 flex-col max-[520px]:w-full">
      <div
        role="button"
        tabIndex={0}
        onClick={handleActivate}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleActivate();
          }
        }}
        className={cn(
          "relative aspect-square w-full cursor-pointer overflow-hidden border border-arena-surface-subtle bg-arena-bg text-left transition-colors group-hover:border-arena-border focus-visible:outline-2 focus-visible:outline-arena-focus",
          block.type === "Channel" &&
            block.linkedChannel &&
            VISIBILITY_SURFACE[block.linkedChannel.visibility]
        )}
      >
        {block.type === "Image" && (
          <div className="flex h-full w-full items-center justify-center bg-arena-bg p-2">
            {previewImageUrl && !imgFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewImageUrl}
                alt={block.altText || displayTitle}
                loading={priority ? "eager" : "lazy"}
                decoding="async"
                fetchPriority={priority ? "high" : undefined}
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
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

        {block.type === "Text" && (
          <div className="relative flex h-full w-full flex-col justify-between overflow-hidden bg-arena-bg p-5">
            <div className="overflow-hidden">
              <MarkdownProse
                content={block.contentMd || block.descriptionMd || ""}
                compact
                className="line-clamp-[11]"
              />
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-arena-bg to-transparent"
            />
          </div>
        )}

        {block.type === "Link" && (
          <div className="flex h-full w-full flex-col bg-arena-bg">
            {previewImageUrl && !imgFailed ? (
              <div className="relative flex-1 overflow-hidden bg-arena-surface">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewImageUrl}
                  alt={block.altText || displayTitle}
                  loading={priority ? "eager" : "lazy"}
                  decoding="async"
                  fetchPriority={priority ? "high" : undefined}
                  referrerPolicy="no-referrer"
                  onError={() => setImgFailed(true)}
                  className="h-full w-full object-cover"
                />
              </div>
            ) : (
              <div className="flex flex-1 flex-col justify-between p-5">
                <Globe className="h-4 w-4 text-arena-fg-muted" aria-hidden="true" />
                <p className="line-clamp-6 text-xs leading-relaxed text-arena-fg-secondary">
                  {block.descriptionMd || block.contentMd || safeSourceUrl}
                </p>
              </div>
            )}
            <div className="flex items-center justify-between gap-2 border-t border-arena-surface-subtle bg-arena-bg px-3 py-2 text-[11px] text-arena-fg-muted">
              <span className="arena-mono-axis truncate">{host || "Link"}</span>
              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
            </div>
          </div>
        )}

        {block.type === "Attachment" && (
          <div className="flex h-full w-full flex-col justify-between bg-arena-surface/50 p-5">
            <div className="flex items-center justify-between text-xs text-arena-fg-muted">
              <FileText className="h-4 w-4" aria-hidden="true" />
              <span className="arena-mono-axis uppercase">
                {block.mimeType?.split("/").pop()?.slice(0, 8) || "FILE"}
              </span>
            </div>
            <div className="space-y-1">
              <p className="line-clamp-3 text-sm font-medium text-arena-fg">
                {displayTitle}
              </p>
              {block.fileSizeBytes ? (
                <p className="arena-mono-axis text-xs text-arena-fg-muted">
                  {formatFileSize(block.fileSizeBytes)}
                </p>
              ) : null}
            </div>
            <p className="arena-mono-axis truncate text-[11px] text-arena-fg-subtle">
              {block.mimeType || "Attachment"}
            </p>
          </div>
        )}

        {block.type === "Media" && (
          <div className="relative flex h-full w-full items-center justify-center bg-arena-surface/60">
            {previewImageUrl && !imgFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewImageUrl}
                alt={block.altText || displayTitle}
                loading={priority ? "eager" : "lazy"}
                decoding="async"
                fetchPriority={priority ? "high" : undefined}
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="p-5 text-center text-xs text-arena-fg-muted">
                {displayTitle}
              </div>
            )}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-arena-fg/20">
              <span className="flex h-10 w-10 items-center justify-center rounded-full border border-arena-bg/80 bg-arena-bg/90 text-arena-fg">
                <Play className="ml-0.5 h-4 w-4" aria-hidden="true" />
              </span>
            </div>
          </div>
        )}

        {block.type === "Channel" && (
          <div className="flex h-full w-full flex-col items-center justify-center p-6 text-center">
            <p className="arena-wrap-anywhere line-clamp-3 text-lg font-medium leading-snug">
              {block.linkedChannel?.title || displayTitle}
            </p>
            <p className="mt-2 truncate text-xs opacity-80">
              by {block.linkedChannel?.ownerUsername || block.authorUsername}
            </p>
            {block.linkedChannel && (
              <p className="mt-0.5 text-xs opacity-70">
                {block.linkedChannel.blockCount}{" "}
                {block.linkedChannel.blockCount === 1 ? "block" : "blocks"}
              </p>
            )}
          </div>
        )}

        {/* Quiet hover Connect action */}
        <div
          className={cn(
            "absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-1.5 p-2.5 transition-opacity duration-150",
            connectOpen
              ? "opacity-100"
              : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
          )}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setConnectOpen((prev) => !prev);
            }}
            className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg/95 px-2.5 py-1 text-xs font-medium text-arena-fg transition-colors hover:bg-arena-surface"
          >
            <span>Connect</span>
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </button>

          {safeSourceUrl && (
            <a
              href={safeSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              title={`Open ${host || "source"}`}
              aria-label={`Open external source ${host || ""}`}
              className="inline-flex items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg/95 p-1.5 text-arena-fg transition-colors hover:bg-arena-surface"
            >
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>

      {connectOpen && (
        <div className="absolute top-11 left-2.5 z-50">
          <ConnectPopover
            blockId={
              block.type === "Channel" && block.linkedChannel
                ? undefined
                : block.id
            }
            linkedChannelId={
              block.type === "Channel" && block.linkedChannel
                ? block.linkedChannel.id
                : undefined
            }
            blockTitle={displayTitle}
            open={connectOpen}
            onClose={() => setConnectOpen(false)}
            onConnectionsChanged={onConnectionsChanged}
          />
        </div>
      )}

      {/* Centered 35px caption footer */}
      <div className="mt-[10px] min-h-[35px] px-[10px] text-center">
        <button
          type="button"
          onClick={handleActivate}
          className="block w-full cursor-pointer truncate text-xs font-medium text-arena-fg hover:underline"
        >
          {displayTitle}
        </button>
        <p className="mt-0.5 truncate text-[11px] text-arena-fg-muted">
          {authorLabel} · {block.type}
        </p>
      </div>
    </article>
  );
}

interface FeedArenaBlockCardProps {
  block: BridgeRemoteBlockPreview;
  priority?: boolean;
  fallbackAuthor: string;
  isConnectOpen: boolean;
  onToggleConnect: () => void;
  onCloseConnect: () => void;
  onOpenLightbox: () => void;
  onJobQueued: (job: BridgeJobStatus) => void;
}

function FeedArenaBlockCard({
  block,
  priority = false,
  fallbackAuthor,
  isConnectOpen,
  onToggleConnect,
  onCloseConnect,
  onOpenLightbox,
  onJobQueued,
}: FeedArenaBlockCardProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const previewUrl =
    (isSafeHttpUrl(block.thumbnailUrl) ? block.thumbnailUrl : null) ??
    (isSafeHttpUrl(block.previewImageUrl) ? block.previewImageUrl : null);
  const safeSourceUrl = isSafeHttpUrl(block.sourceUrl) ? block.sourceUrl : null;
  const host = getHostname(safeSourceUrl);
  const displayTitle = block.title || host || `Untitled ${block.type}`;
  const authorLabel = block.authorName || block.authorSlug || fallbackAuthor;

  return (
    <article className="group relative flex w-[315px] max-w-full min-w-0 flex-col max-[520px]:w-full">
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          if (isConnectOpen) return;
          onOpenLightbox();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (!isConnectOpen) onOpenLightbox();
          }
        }}
        className="relative aspect-square w-full cursor-pointer overflow-hidden border border-arena-surface-subtle bg-arena-bg text-left transition-colors group-hover:border-arena-border focus-visible:outline-2 focus-visible:outline-arena-focus"
      >
        {block.type === "Image" && (
          <div className="flex h-full w-full items-center justify-center bg-arena-bg p-2">
            {previewUrl && !imgFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt={displayTitle}
                loading={priority ? "eager" : "lazy"}
                decoding="async"
                fetchPriority={priority ? "high" : undefined}
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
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

        {block.type === "Text" && (
          <div className="relative flex h-full w-full flex-col justify-between overflow-hidden bg-arena-bg p-5">
            <div className="overflow-hidden">
              <MarkdownProse
                content={block.contentMd || block.descriptionMd || displayTitle}
                compact
                className="line-clamp-[11]"
              />
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-arena-bg to-transparent"
            />
          </div>
        )}

        {block.type === "Link" && (
          <div className="flex h-full w-full flex-col bg-arena-bg">
            {previewUrl && !imgFailed ? (
              <div className="relative flex-1 overflow-hidden bg-arena-surface">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewUrl}
                  alt={displayTitle}
                  loading={priority ? "eager" : "lazy"}
                  decoding="async"
                  fetchPriority={priority ? "high" : undefined}
                  referrerPolicy="no-referrer"
                  onError={() => setImgFailed(true)}
                  className="h-full w-full object-cover"
                />
              </div>
            ) : (
              <div className="flex flex-1 flex-col justify-between p-5">
                <Globe className="h-4 w-4 text-arena-fg-muted" aria-hidden="true" />
                <p className="line-clamp-6 text-xs leading-relaxed text-arena-fg-secondary">
                  {block.descriptionMd || block.contentMd || safeSourceUrl}
                </p>
              </div>
            )}
            <div className="flex items-center justify-between gap-2 border-t border-arena-surface-subtle bg-arena-bg px-3 py-2 text-[11px] text-arena-fg-muted">
              <span className="arena-mono-axis truncate">{host || "Link"}</span>
              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
            </div>
          </div>
        )}

        {block.type === "Attachment" && (
          <div className="flex h-full w-full flex-col justify-between bg-arena-surface/50 p-5">
            <div className="flex items-center justify-between text-xs text-arena-fg-muted">
              <FileText className="h-4 w-4" aria-hidden="true" />
              <span className="arena-mono-axis uppercase">
                {block.attachmentContentType?.split("/").pop()?.slice(0, 8) ||
                  "FILE"}
              </span>
            </div>
            <div className="space-y-1">
              <p className="line-clamp-3 text-sm font-medium text-arena-fg">
                {block.attachmentFilename || displayTitle}
              </p>
              {block.attachmentFileSize ? (
                <p className="arena-mono-axis text-xs text-arena-fg-muted">
                  {formatFileSize(block.attachmentFileSize)}
                </p>
              ) : null}
            </div>
            <p className="arena-mono-axis truncate text-[11px] text-arena-fg-subtle">
              {block.attachmentContentType || "Attachment"}
            </p>
          </div>
        )}

        {block.type === "Media" && (
          <div className="relative flex h-full w-full items-center justify-center bg-arena-surface/60">
            {previewUrl && !imgFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt={displayTitle}
                loading={priority ? "eager" : "lazy"}
                decoding="async"
                fetchPriority={priority ? "high" : undefined}
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="p-5 text-center text-xs text-arena-fg-muted">
                {displayTitle}
              </div>
            )}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-arena-fg/20">
              <span className="flex h-10 w-10 items-center justify-center rounded-full border border-arena-bg/80 bg-arena-bg/90 text-arena-fg">
                <Play className="ml-0.5 h-4 w-4" aria-hidden="true" />
              </span>
            </div>
          </div>
        )}

        {/* Quiet hover Connect action */}
        <div
          className={cn(
            "absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-1.5 p-2.5 transition-opacity duration-150",
            isConnectOpen
              ? "opacity-100"
              : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
          )}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleConnect();
            }}
            className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg/95 px-2.5 py-1 text-xs font-medium text-arena-fg transition-colors hover:bg-arena-surface"
          >
            <span>Connect</span>
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </button>

          {safeSourceUrl && (
            <a
              href={safeSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              title={`Open ${host || "source"}`}
              aria-label={`Open external source ${host || ""}`}
              className="inline-flex items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg/95 p-1.5 text-arena-fg transition-colors hover:bg-arena-surface"
            >
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>

      {isConnectOpen && (
        <div className="absolute top-11 left-2.5 z-50">
          <BridgeConnectPopover
            arenaBlockId={block.arenaBlockId}
            blockTitle={block.title}
            open={isConnectOpen}
            onClose={onCloseConnect}
            onJobQueued={onJobQueued}
          />
        </div>
      )}

      {/* Centered 35px caption footer */}
      <div className="mt-[10px] min-h-[35px] px-[10px] text-center">
        <button
          type="button"
          onClick={onOpenLightbox}
          className="block w-full cursor-pointer truncate text-xs font-medium text-arena-fg hover:underline"
        >
          {displayTitle}
        </button>
        <p className="mt-0.5 truncate text-[11px] text-arena-fg-muted">
          {authorLabel} · {block.type}
        </p>
      </div>
    </article>
  );
}

export function HomeWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const { authenticated, user: authUser, arenaConnection, promptSignIn } =
    useAuth();

  const paramTab = searchParams.get("tab");
  const paramMode = searchParams.get("mode");
  const paramView = searchParams.get("view");
  const paramExplore = searchParams.get("explore");
  const paramSource = searchParams.get("source");
  const currentPage = parsePageParam(searchParams.get("page"));

  const resolvedNav = resolveHomeNavigationFromQuery({
    view: paramView ?? (paramMode === "discovery" ? "explore" : paramMode),
    tab: paramTab,
    explore: paramExplore,
  });
  const activeView: HomeView = resolvedNav.view;
  const exploreInitialView: "all" | "channels" | "blocks" =
    resolvedNav.exploreKind ?? "all";
  const feedSource: FeedSourceFilter =
    paramSource === "arena" || paramSource === "local" ? paramSource : "all";

  const navigateHome = useCallback(
    (next: {
      view?: HomeView;
      explore?: "all" | "channels" | "blocks";
      source?: FeedSourceFilter;
      page?: number;
    }) => {
      const targetView = next.view ?? activeView;
      const targetSource = next.source ?? feedSource;
      const targetPage = next.page ?? 1;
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
        page: targetPage > 1 ? String(targetPage) : undefined,
      });
      router.push(href, { scroll: false });
    },
    [activeView, feedSource, router]
  );

  const cachedFeed = getCachedRoute<HomeFeedFetchPayload>(HOME_FEED_KEY)?.data;
  const cachedChannels =
    getCachedRoute<HomeChannelsFetchPayload>(HOME_CHANNELS_KEY)?.data;
  const cachedArenaFeed =
    getCachedRoute<ArenaFeedResponse>(HOME_ARENA_FEED_KEY)?.data;
  const hasWarmLocalCache = Boolean(
    cachedFeed && !cachedFeed.dbUnavailable && cachedChannels && !cachedChannels.dbUnavailable
  );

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
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [arenaModalOpen, setArenaModalOpen] = useState(false);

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
    return subscribeBlockCreatedEvent(() => {
      loadWorkspace();
    });
  }, [loadWorkspace]);

  // Load local feed & channels via SWR route cache
  useEffect(() => {
    let cancelled = false;
    const currentKey = `${reloadTick}`;
    const force = reloadTick > 0;

    const applyLocal = (
      feedData: HomeFeedFetchPayload,
      channelsData: HomeChannelsFetchPayload
    ) => {
      if (cancelled) return;
      if (feedData.dbUnavailable || channelsData.dbUnavailable) {
        setDbUnavailable(true);
        setErrorMessage(
          feedData.error ??
            channelsData.error ??
            "PostgreSQL 17 is not connected."
        );
        setFeedGroups([]);
        setChannels([]);
        setLoadedKey(currentKey);
        return;
      }
      if (feedData.error || channelsData.error) {
        setDbUnavailable(false);
        setErrorMessage(
          feedData.error ?? channelsData.error ?? "Failed to load archive."
        );
        setLoadedKey(currentKey);
        return;
      }
      setDbUnavailable(false);
      setErrorMessage(null);
      const nextFeedGroups = feedData.groups ?? [];
      setFeedGroups(nextFeedGroups);
      seedBlockPreviews(nextFeedGroups.flatMap((g) => g.blocks));
      setOwner(feedData.owner ?? null);
      setChannels(channelsData.channels ?? []);
      setLoadedKey(currentKey);
    };

    const fetchFeed = async (): Promise<HomeFeedFetchPayload> => {
      const res = await fetch(HOME_FEED_KEY, { cache: "no-store" });
      const data = (await res.json()) as Partial<FeedResponse> & {
        error?: string;
        dbUnavailable?: boolean;
      };
      if (res.status === 503 || data.dbUnavailable) {
        return {
          dbUnavailable: true,
          error: data.error ?? "PostgreSQL 17 is not connected.",
        };
      }
      if (!res.ok) {
        return { error: data.error ?? "Failed to load archive." };
      }
      return data;
    };

    const fetchChannels = async (): Promise<HomeChannelsFetchPayload> => {
      const res = await fetch(HOME_CHANNELS_KEY, { cache: "no-store" });
      const data = (await res.json()) as HomeChannelsFetchPayload;
      if (res.status === 503 || data.dbUnavailable) {
        return {
          dbUnavailable: true,
          error: data.error ?? "PostgreSQL 17 is not connected.",
        };
      }
      if (!res.ok) {
        return { error: data.error ?? "Failed to load archive." };
      }
      return data;
    };

    let latestFeed: HomeFeedFetchPayload | null = null;
    let latestChannels: HomeChannelsFetchPayload | null = null;

    Promise.all([
      fetchRouteSWR<HomeFeedFetchPayload>(HOME_FEED_KEY, fetchFeed, {
        force,
        onUpdate: (freshFeed) => {
          latestFeed = freshFeed;
          if (latestChannels) applyLocal(freshFeed, latestChannels);
        },
      }),
      fetchRouteSWR<HomeChannelsFetchPayload>(
        HOME_CHANNELS_KEY,
        fetchChannels,
        {
          force,
          onUpdate: (freshChannels) => {
            latestChannels = freshChannels;
            if (latestFeed) applyLocal(latestFeed, freshChannels);
          },
        }
      ),
    ])
      .then(([feedData, channelsData]) => {
        latestFeed = feedData;
        latestChannels = channelsData;
        applyLocal(feedData, channelsData);
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMessage("Unable to reach loc.al server routes.");
          setLoadedKey(currentKey);
        }
      });

    return () => {
      cancelled = true;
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
    const currentArenaKey = `${arenaConnected}|${reloadTick}`;
    const force = reloadTick > 0;

    const applyArena = (
      data: ArenaFeedResponse & { error?: string }
    ) => {
      if (cancelled) return;
      if (data.error) {
        setArenaFeedNotice(data.error);
        setArenaFeedLoadedKey(currentArenaKey);
        return;
      }
      setArenaFeedItems(data.items ?? []);
      setArenaNextCursor(data.meta?.nextCursor ?? null);
      setArenaHasMore(Boolean(data.meta?.hasMore));
      setArenaFeedNotice(data.notice ?? null);
      setArenaFeedLoadedKey(currentArenaKey);
    };

    fetchRouteSWR<ArenaFeedResponse & { error?: string }>(
      HOME_ARENA_FEED_KEY,
      async () => {
        const res = await fetch(HOME_ARENA_FEED_KEY, { cache: "no-store" });
        const data = (await res.json()) as ArenaFeedResponse & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(
            data.error ?? "Could not reach Are.na live feed right now."
          );
        }
        return data;
      },
      { force, onUpdate: applyArena }
    )
      .then((data) => {
        applyArena(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setArenaFeedNotice(
            err instanceof Error
              ? err.message
              : "Could not reach Are.na live feed right now."
          );
          setArenaFeedLoadedKey(currentArenaKey);
        }
      });

    return () => {
      cancelled = true;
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
      const data = (await res.json()) as ArenaFeedResponse & {
        error?: string;
      };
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

  const feedPagination = useMemo(
    () => paginateItems(unifiedEntries, currentPage, 10),
    [currentPage, unifiedEntries]
  );

  const buildFeedPageHref = useCallback(
    (targetPage: number) =>
      buildUrlWithParams("/", {
        source: feedSource !== "all" ? feedSource : undefined,
        page: targetPage > 1 ? String(targetPage) : undefined,
      }),
    [feedSource]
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
          `/block/${encodeURIComponent(canonicalId)}`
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
          `/block/${encodeURIComponent(canonicalId)}`
        );
      }
      return { ...prev, index: nextIndex };
    });
  }, []);

  const closeArenaFeedLightbox = useCallback(() => {
    setActiveArenaLightbox(null);
    if (
      typeof window !== "undefined" &&
      (window.history.state as { locAlRemoteLightbox?: boolean } | null)
        ?.locAlRemoteLightbox
    ) {
      window.history.back();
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

  const handleJobQueued = (job: BridgeJobStatus) => {
    setConnectBanner(
      `Queued “${job.name}” to mirror locally and connect to your channel.`
    );
    window.setTimeout(() => setConnectBanner(null), 6000);
  };

  const profileUsername = authUser?.username ?? owner?.username ?? "local";
  const activeArenaLightboxItem =
    activeArenaLightbox &&
    activeArenaLightbox.index >= 0 &&
    activeArenaLightbox.index < activeArenaLightbox.items.length
      ? activeArenaLightbox.items[activeArenaLightbox.index]
      : null;

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="w-full">
        {/* Exact Are.na Breadcrumb-Switcher Page Header */}
        <section className="px-[65px] py-[35px] max-[520px]:p-[15px]">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <nav
              aria-label="Home views"
              className="flex flex-wrap items-center gap-x-[0.535em] gap-y-1 text-[1.75rem] leading-[1.25] font-bold max-[520px]:text-[1.2rem] max-[520px]:leading-[1.45]"
            >
              <Link
                href="/"
                onClick={(e) => {
                  e.preventDefault();
                  navigateHome({ view: "feed", page: 1 });
                }}
                className="text-arena-fg-secondary transition-colors hover:text-arena-fg"
              >
                loc.al
              </Link>

              <span
                aria-hidden="true"
                className="inline-block h-[1em] w-[2px] shrink-0 rotate-[22.5deg] bg-arena-border-strong"
              />

              <button
                type="button"
                aria-current={activeView === "feed" ? "page" : undefined}
                onClick={() => navigateHome({ view: "feed", page: 1 })}
                className={cn(
                  "relative cursor-pointer pb-0.5 transition-colors",
                  activeView === "feed"
                    ? "text-arena-fg-secondary"
                    : "text-arena-fg-subtle hover:text-arena-fg"
                )}
              >
                <span>Feed</span>
                {activeView === "feed" && (
                  <motion.span
                    layoutId="home-nav-underline"
                    transition={IOS_SPRING_TAB}
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-0.5 h-[2px] rounded-full bg-arena-fg-secondary"
                  />
                )}
              </button>

              <span
                aria-hidden="true"
                className="inline-block h-[5px] w-[5px] shrink-0 rounded-full bg-arena-border-strong"
              />

              <button
                type="button"
                aria-current={activeView === "explore" ? "page" : undefined}
                onClick={() => navigateHome({ view: "explore", page: 1 })}
                className={cn(
                  "relative cursor-pointer pb-0.5 transition-colors",
                  activeView === "explore"
                    ? "text-arena-fg-secondary"
                    : "text-arena-fg-subtle hover:text-arena-fg"
                )}
              >
                <span>Explore</span>
                {activeView === "explore" && (
                  <motion.span
                    layoutId="home-nav-underline"
                    transition={IOS_SPRING_TAB}
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-0.5 h-[2px] rounded-full bg-arena-fg-secondary"
                  />
                )}
              </button>

              <span
                aria-hidden="true"
                className="inline-block h-[5px] w-[5px] shrink-0 rounded-full bg-arena-border-strong"
              />

              <Link
                href={`/${encodeURIComponent(profileUsername)}`}
                {...createRoutePrefetchHandlers(
                  profileRouteKey(
                    profileUsername,
                    "sort=updated&visibility=all&origin=all"
                  )
                )}
                className="pb-0.5 text-arena-fg-subtle transition-colors hover:text-arena-fg"
              >
                Profile
              </Link>
            </nav>

            {/* Quiet inline utility controls */}
            {activeView === "feed" && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                {arenaConnected && (
                  <div
                    role="group"
                    aria-label="Filter feed source"
                    className="flex items-center gap-2 text-arena-fg-muted"
                  >
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "arena", label: "Network (Other Users)" },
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
                              page: 1,
                            })
                          }
                          className={cn(
                            "cursor-pointer whitespace-nowrap transition-colors",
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
                )}

                {arenaConnected ? (
                  <button
                    type="button"
                    onClick={() => setArenaModalOpen(true)}
                    className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-arena-open-fg transition-opacity hover:opacity-75"
                  >
                    <span className="arena-mono-axis">
                      @{arenaConnection?.arenaUsername || "are.na"}
                    </span>
                    <span aria-hidden="true" className="text-arena-fg-subtle">
                      ·
                    </span>
                    <span className="text-arena-fg-muted hover:text-arena-fg">
                      Sync
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setArenaModalOpen(true)}
                    className="cursor-pointer whitespace-nowrap text-arena-fg-muted transition-colors hover:text-arena-fg"
                  >
                    Connect Are.na
                  </button>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Full-bleed 1px hairline separator */}
        <div aria-hidden="true" className="h-px w-full bg-arena-surface" />

        {connectBanner && (
          <div className="px-[65px] pt-5 max-[520px]:px-[15px]">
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

        {/* PostgreSQL Offline / Error / Loading / Active View */}
        {dbUnavailable ? (
          <div className="px-[65px] py-16 max-[520px]:px-[15px]">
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
          <div className="px-[65px] py-10 max-[520px]:px-[15px]">
            <section className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg p-5 text-sm text-arena-private-fg">
              {errorMessage}
            </section>
          </div>
        ) : loading ? (
          <section className="py-16 text-center text-sm text-arena-fg-muted">
            Loading archive...
          </section>
        ) : activeView === "explore" ? (
          /* VIEW 2: ARE.NA EXPLORE (ALL / CHANNELS / BLOCKS) */
          <DiscoveryFeedPanel
            key={`explore-${exploreInitialView}`}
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
            {activeArenaFeedNotice && arenaConnected && feedSource !== "local" && (
              <div className="px-[65px] pt-6 max-[520px]:px-[15px]">
                <div className="mx-auto max-w-3xl rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-4 py-2.5 text-center text-xs text-arena-fg-muted">
                  {activeArenaFeedNotice}
                </div>
              </div>
            )}

            {unifiedEntries.length === 0 ? (
              <div className="px-[65px] py-16 max-[520px]:px-[15px]">
                <div className="mx-auto max-w-xl rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-6 py-12 text-center">
                  <p className="text-sm font-medium text-arena-fg">
                    {arenaFeedLoading
                      ? "Loading live Are.na feed..."
                      : "No feed activity yet."}
                  </p>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        if (!authenticated) {
                          promptSignIn("create a new channel");
                          return;
                        }
                        setNewChannelOpen(true);
                      }}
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
                            page: 1,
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
              <div className="divide-y divide-arena-surface">
                {feedPagination.items.map((entry, entryIdx) => {
                  if (entry.source === "local") {
                    const group = entry.localGroup;
                    const groupBlockIds = group.blocks.map((b) => b.id);

                    return (
                      <section
                        key={entry.key}
                        aria-label={`Activity in ${group.channel.title}`}
                        className="px-[65px] py-[35px] max-[520px]:p-[15px]"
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
                              className="h-[35px] max-[520px]:h-[20px]"
                            />

                            {/* Centered 315px Flex-Wrap Square Card Grid */}
                            <div className="flex flex-wrap justify-center gap-x-[15px] gap-y-[45px] max-[520px]:gap-y-[25px]">
                              {group.blocks.map((block, blockIdx) => (
                                <FeedLocalBlockCard
                                  key={`${group.id}-${block.id}`}
                                  block={block}
                                  priority={entryIdx === 0 && blockIdx < 4}
                                  onOpen={(b) =>
                                    openBlockModal(
                                      b.id,
                                      groupBlockIds,
                                      loadWorkspace,
                                      b
                                    )
                                  }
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
                    : `/bridge?q=${encodeURIComponent(`@${group.actor.slug}`)}`;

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
                      : `/bridge?q=${encodeURIComponent(targetChannel.arenaUrl)}`;
                  }

                  const isConnectionAction =
                    Boolean(targetChannel) &&
                    (group.blocks.length > 0 ||
                      group.actionLabel === "connected" ||
                      group.actionLabel === "added");
                  const groupLightboxItems = group.blocks.map((b) =>
                    remoteBlockToDiscoveryItem(b, group)
                  );

                  return (
                    <section
                      key={entry.key}
                      aria-label={`Are.na activity by ${group.actor.name}`}
                      className="px-[65px] py-[35px] max-[520px]:p-[15px]"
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
                            className="h-[35px] max-[520px]:h-[20px]"
                          />

                          {/* Centered 315px Flex-Wrap Square Card Grid */}
                          <div className="flex flex-wrap justify-center gap-x-[15px] gap-y-[45px] max-[520px]:gap-y-[25px]">
                            {group.blocks.map((block, blockIndex) => {
                              const connectKey = `${group.id}:${block.arenaBlockId}`;
                              return (
                                <FeedArenaBlockCard
                                  key={connectKey}
                                  block={block}
                                  priority={entryIdx === 0 && blockIndex < 4}
                                  fallbackAuthor={group.actor.name}
                                  isConnectOpen={openConnectBlockKey === connectKey}
                                  onToggleConnect={() =>
                                    setOpenConnectBlockKey((prev) =>
                                      prev === connectKey ? null : connectKey
                                    )
                                  }
                                  onCloseConnect={() =>
                                    setOpenConnectBlockKey(null)
                                  }
                                  onOpenLightbox={() =>
                                    openArenaFeedLightbox(
                                      groupLightboxItems,
                                      blockIndex
                                    )
                                  }
                                  onJobQueued={handleJobQueued}
                                />
                              );
                            })}
                          </div>
                        </>
                      )}
                    </section>
                  );
                })}
              </div>
            )}

            {feedPagination.totalPages > 1 && (
              <div className="px-[65px] pb-8 max-[520px]:px-[15px]">
                <PaginationBar
                  page={feedPagination.page}
                  totalPages={feedPagination.totalPages}
                  totalItems={feedPagination.totalItems}
                  itemLabel="updates"
                  onPageChange={(nextPage) =>
                    navigateHome({ view: "feed", page: nextPage })
                  }
                  getPageHref={buildFeedPageHref}
                />
              </div>
            )}

            {/* Cursor Pagination for Live Are.na Feed */}
            {arenaConnected &&
              effectiveSourceFilter !== "local" &&
              arenaHasMore &&
              arenaNextCursor && (
                <div className="border-t border-arena-surface px-[65px] py-8 text-center max-[520px]:px-[15px]">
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

        {/* 78px bottom spacer on <= 520px so fixed bottom nav never covers last feed row */}
        <div
          aria-hidden="true"
          className="h-[78px] min-[521px]:hidden"
        />
      </main>

      {/* Modal BlockLightbox for Are.na network feed blocks */}
      {activeArenaLightboxItem && activeArenaLightbox && (
        <BlockLightbox
          blockId={null}
          discoveryItem={activeArenaLightboxItem}
          mode="modal"
          onClose={closeArenaFeedLightbox}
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

      {newChannelOpen && (
        <NewChannelModal
          open={newChannelOpen}
          onClose={() => setNewChannelOpen(false)}
          onCreated={handleChannelCreated}
        />
      )}

      {arenaModalOpen && (
        <ArenaConnectModal
          open={arenaModalOpen}
          onClose={() => setArenaModalOpen(false)}
          onSynced={loadWorkspace}
        />
      )}
    </div>
  );
}
