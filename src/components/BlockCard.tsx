"use client";

import React, { useRef, useState } from "react";
import {
  ExternalLink,
  FileText,
  Globe,
  MoreHorizontal,
  Play,
} from "lucide-react";
import { ArenaChannelTile } from "@/components/ArenaChannelTile";
import { ArenaIcon } from "@/components/ArenaIcon";
import { BlockCardActionMenu } from "@/components/BlockCardActionMenu";
import { BlockHoverOverlay } from "@/components/BlockHoverOverlay";
import { ConnectPopover } from "@/components/ConnectPopover";
import { MarkdownProse } from "@/components/MarkdownProse";
import { ProgressiveBlockImage } from "@/components/ProgressiveBlockImage";
import { formatRelativeTime } from "@/components/settings/settings-types";
import { resolveBlockPresentation } from "@/lib/block-media";
import type { BlockSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

function formatFileSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface BlockCardProps {
  block: BlockSummary;
  connectionId?: string;
  connectedAt?: string | null;
  priority?: boolean;
  isPinned?: boolean;
  draggable?: boolean;
  isDragTarget?: boolean;
  onOpen?: (block: BlockSummary) => void;
  onNavigateChannel?: (href: string) => void;
  onTogglePin?: (connectionId: string) => void;
  onDisconnect?: (connectionId: string) => void;
  onConnectionsChanged?: () => void;
  onDragStart?: (e: React.DragEvent, connectionId: string) => void;
  onDragOver?: (e: React.DragEvent, connectionId: string) => void;
  onDragLeave?: (connectionId: string) => void;
  onDrop?: (e: React.DragEvent, connectionId: string) => void;
  channelPrefetchHandlers?: {
    onPointerEnter?: () => void;
    onPointerLeave?: () => void;
    onFocus?: () => void;
    onBlur?: () => void;
  };
}

function BlockCardInner({
  block,
  connectionId,
  connectedAt,
  priority = false,
  isPinned = false,
  draggable = false,
  isDragTarget = false,
  onOpen,
  onNavigateChannel,
  onTogglePin,
  onDisconnect,
  onConnectionsChanged,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  channelPrefetchHandlers,
}: BlockCardProps) {
  const [connectOpen, setConnectOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const [healedUrls, setHealedUrls] = useState<string[]>([]);
  const healTriggeredRef = useRef(false);

  const activeMenuTriggerRef = useRef<HTMLElement | null>(null);
  const activeConnectTriggerRef = useRef<HTMLElement | null>(null);

  const presentation = resolveBlockPresentation(block);
  const effectiveType = presentation.effectiveType;
  const previewCandidates = Array.from(
    new Set(
      [
        presentation.previewImageUrl,
        presentation.isImageFile ? presentation.originalMediaUrl : null,
        ...healedUrls,
        ...(block.fallbackMediaUrls ?? []),
      ].filter((u): u is string => Boolean(u && u.trim()))
    )
  );
  const previewImageUrl =
    previewCandidates.find((u) => !failedUrls.includes(u)) ?? null;
  const handleImageError = (failed: string) => {
    setFailedUrls((prev) => (prev.includes(failed) ? prev : [...prev, failed]));
    if (
      failed.startsWith("/api/media/") &&
      !healTriggeredRef.current &&
      (block.arenaBlockId || block.origin === "arena_bridged")
    ) {
      healTriggeredRef.current = true;
      void fetch("/api/media/heal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          blockId: block.id,
          ...(typeof block.arenaBlockId === "number"
            ? { arenaBlockId: block.arenaBlockId }
            : {}),
          mode: "image",
        }),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then(
          (
            data: {
              thumbMediaUrl?: string | null;
              localMediaUrl?: string | null;
              fallbackMediaUrls?: string[];
            } | null
          ) => {
            if (!data) return;
            const next = Array.from(
              new Set(
                [
                  data.thumbMediaUrl,
                  data.localMediaUrl,
                  ...(data.fallbackMediaUrls ?? []),
                ].filter((u): u is string => Boolean(u && u.trim()))
              )
            );
            if (next.length > 0) {
              setHealedUrls(next);
            }
          }
        )
        .catch(() => {});
    }
  };
  const safeSourceUrl = presentation.safeSourceUrl;
  const host = presentation.hostname;
  const displayTitle = presentation.displayTitle;

  const hasThumb = Boolean(previewImageUrl);
  const useBorderedFrame =
    effectiveType === "Text" ||
    ((effectiveType === "Attachment" ||
      effectiveType === "Link" ||
      effectiveType === "Media") &&
      !hasThumb);
  const attachmentChip = presentation.attachmentChip;
  const hasMenuActions = Boolean(safeSourceUrl || onTogglePin || onDisconnect);
  const authorDisplayName = block.authorFullName || block.authorUsername;
  const relativeAddedLabel = formatRelativeTime(connectedAt || block.createdAt);

  const intrinsicWidth =
    block.width && block.height ? block.width : undefined;
  const intrinsicHeight =
    block.width && block.height ? block.height : undefined;

  const handleCardActivate = () => {
    if (connectOpen || menuOpen) return;
    if (effectiveType === "Channel" && block.linkedChannel) {
      const href = `/${encodeURIComponent(
        block.linkedChannel.ownerUsername
      )}/${encodeURIComponent(block.linkedChannel.slug)}`;
      if (onNavigateChannel) {
        onNavigateChannel(href);
      } else if (typeof window !== "undefined") {
        window.location.assign(href);
      }
      return;
    }
    if (onOpen) {
      onOpen(block);
    }
  };

  const effectiveConnectionId = connectionId ?? block.id;

  return (
    <article
      draggable={draggable}
      onDragStart={
        onDragStart ? (e) => onDragStart(e, effectiveConnectionId) : undefined
      }
      onDragOver={
        onDragOver ? (e) => onDragOver(e, effectiveConnectionId) : undefined
      }
      onDragLeave={
        onDragLeave ? () => onDragLeave(effectiveConnectionId) : undefined
      }
      onDrop={onDrop ? (e) => onDrop(e, effectiveConnectionId) : undefined}
      className={cn(
        "group relative flex min-w-0 flex-col",
        (menuOpen || connectOpen) && "z-30",
        draggable && "cursor-grab active:cursor-grabbing"
      )}
    >
      {/* Strict 1:1 Square Block Surface */}
      <div
        role="button"
        tabIndex={0}
        onClick={handleCardActivate}
        onPointerEnter={channelPrefetchHandlers?.onPointerEnter}
        onPointerLeave={channelPrefetchHandlers?.onPointerLeave}
        onFocus={channelPrefetchHandlers?.onFocus}
        onBlur={channelPrefetchHandlers?.onBlur}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleCardActivate();
          }
        }}
        className={cn(
          "arena-block-cell relative overflow-hidden text-left",
          effectiveType === "Channel"
            ? "cursor-pointer"
            : useBorderedFrame
              ? "arena-block-frame"
              : "arena-block-stage",
          isDragTarget && "ring-2 ring-arena-focus"
        )}
      >
        {/* Pinned indicator */}
        {isPinned && (
          <div
            title="Pinned block"
            className="pointer-events-none absolute top-2.5 left-2.5 z-10 text-arena-fg-muted"
          >
            <ArenaIcon name="Pin" size={12} />
          </div>
        )}

        {/* TYPE 1: IMAGE */}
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
                onError={() => handleImageError(previewImageUrl)}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-center text-xs text-arena-fg-muted">
                <ArenaIcon name="Asterisk" size={16} />
                <span className="max-w-[160px] truncate">{displayTitle}</span>
              </div>
            )}
          </div>
        )}

        {/* TYPE 2: TEXT */}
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

        {/* TYPE 3: LINK */}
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
                onError={() => handleImageError(previewImageUrl)}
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

        {/* TYPE 4: ATTACHMENT */}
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
                onError={() => handleImageError(previewImageUrl)}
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

        {/* TYPE 5: MEDIA */}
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
                onError={() => handleImageError(previewImageUrl)}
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

        {/* TYPE 6: NESTED CHANNEL */}
        {block.type === "Channel" && (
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
          active={connectOpen || menuOpen}
          draggable={draggable}
          showMenuTrigger={hasMenuActions}
          menuOpen={menuOpen}
          onMenuToggle={(e) => {
            e.stopPropagation();
            activeMenuTriggerRef.current = e.currentTarget;
            setConnectOpen(false);
            setMenuOpen((prev) => !prev);
          }}
          onConnectToggle={(e) => {
            e.stopPropagation();
            activeConnectTriggerRef.current = e.currentTarget;
            setMenuOpen(false);
            setConnectOpen((prev) => !prev);
          }}
          authorLabel={authorDisplayName}
          timestampLabel={relativeAddedLabel}
        />
      </div>

      {/* Portaled Overflow Actions Menu */}
      <BlockCardActionMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        triggerRef={activeMenuTriggerRef}
        safeSourceUrl={safeSourceUrl}
        host={host}
        isPinned={isPinned}
        onConnect={() => setConnectOpen(true)}
        onTogglePin={
          onTogglePin
            ? () => onTogglePin(effectiveConnectionId)
            : undefined
        }
        onDisconnect={
          onDisconnect
            ? () => onDisconnect(effectiveConnectionId)
            : undefined
        }
      />

      {/* Portaled Connect Popover */}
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
        triggerRef={activeConnectTriggerRef}
        onClose={() => setConnectOpen(false)}
        onConnectionsChanged={onConnectionsChanged}
      />

      {/* Below-tile Caption + Quiet Touch Overflow Trigger (@media hover: none) */}
      <div className="mt-[10px] min-h-[36px] px-1 text-center">
        <div className="flex items-center justify-center gap-1">
          <button
            type="button"
            onClick={handleCardActivate}
            className="min-w-0 flex-1 cursor-pointer truncate text-center text-[13px] font-normal text-arena-fg-secondary transition-colors group-hover:text-arena-fg duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)] hover:underline"
          >
            {displayTitle}
          </button>
          <button
            type="button"
            data-block-menu-trigger="true"
            aria-label="Block actions"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onKeyDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              activeMenuTriggerRef.current = e.currentTarget;
              activeConnectTriggerRef.current = e.currentTarget;
              setConnectOpen(false);
              setMenuOpen((prev) => !prev);
            }}
            className="hidden [@media(hover:none)]:inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] text-arena-fg-muted transition-colors hover:bg-arena-surface hover:text-arena-fg"
          >
            <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        {block.syncState === "archived_local_only" && (
          <p
            title="Removed on Are.na; preserved permanently in loc.al"
            className="mt-0.5 truncate text-center text-xs text-arena-fg-muted"
          >
            Archived locally
          </p>
        )}
        {block.syncState === "conflict" && (
          <p
            title="Edited both locally and on Are.na; review in /settings#autopilot"
            className="mt-0.5 truncate text-center text-xs text-arena-private-fg"
          >
            Sync conflict
          </p>
        )}
      </div>
    </article>
  );
}

export const BlockCard = React.memo(BlockCardInner);
BlockCard.displayName = "BlockCard";
