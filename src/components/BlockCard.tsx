"use client";

import React, { useRef, useState } from "react";
import {
  ArrowRight,
  ExternalLink,
  FileText,
  Globe,
  MoreHorizontal,
  Play,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { BlockCardActionMenu } from "@/components/BlockCardActionMenu";
import { BlockHoverOverlay } from "@/components/BlockHoverOverlay";
import { ConnectPopover } from "@/components/ConnectPopover";
import { MarkdownProse } from "@/components/MarkdownProse";
import { formatRelativeTime } from "@/components/settings/settings-types";
import { isSafeHttpUrl, toMediaUrl } from "@/lib/media-url";
import type { ChannelVisibility } from "@/lib/tokens";
import type { BlockSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

const VISIBILITY_ICON: Record<ChannelVisibility, ArenaIconName> = {
  open: "Open",
  closed: "Closed",
  private: "Private",
};

const VISIBILITY_SURFACE: Record<ChannelVisibility, string> = {
  open: "arena-channel-open border-arena-open-border",
  closed: "arena-channel-closed border-arena-closed-border",
  private: "arena-channel-private border-arena-private-border",
};

function formatFileSize(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getHostname(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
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
}: BlockCardProps) {
  const [connectOpen, setConnectOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  const activeMenuTriggerRef = useRef<HTMLElement | null>(null);
  const activeConnectTriggerRef = useRef<HTMLElement | null>(null);

  const previewImageUrl = toMediaUrl(block.thumbFilePath || block.localFilePath);
  const imgFailed = Boolean(previewImageUrl && failedUrl === previewImageUrl);
  const safeSourceUrl = isSafeHttpUrl(block.sourceUrl) ? block.sourceUrl : null;
  const host = getHostname(safeSourceUrl);
  const displayTitle =
    block.title ||
    (block.type === "Channel" && block.linkedChannel?.title) ||
    host ||
    `${block.type} block`;

  const hasThumb = Boolean(previewImageUrl && !imgFailed);
  const useBorderedFrame =
    block.type === "Channel" ||
    block.type === "Text" ||
    ((block.type === "Attachment" || block.type === "Link") && !hasThumb);
  const attachmentChip =
    (block.mimeType?.toLowerCase().includes("pdf")
      ? "PDF"
      : block.mimeType?.split("/").pop()?.replace(/^vnd\./i, "").slice(0, 6)?.toUpperCase()) ||
    "FILE";
  const hasMenuActions = Boolean(safeSourceUrl || onTogglePin || onDisconnect);
  const authorDisplayName = block.authorFullName || block.authorUsername;
  const relativeAddedLabel = formatRelativeTime(connectedAt || block.createdAt);

  const intrinsicWidth =
    block.width && block.height ? block.width : undefined;
  const intrinsicHeight =
    block.width && block.height ? block.height : undefined;

  const handleCardActivate = () => {
    if (connectOpen || menuOpen) return;
    if (block.type === "Channel" && block.linkedChannel) {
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
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleCardActivate();
          }
        }}
        className={cn(
          "arena-block-cell relative overflow-hidden text-left",
          useBorderedFrame ? "arena-block-frame" : "arena-block-stage",
          block.type === "Channel" &&
            block.linkedChannel &&
            VISIBILITY_SURFACE[block.linkedChannel.visibility],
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
        {block.type === "Image" && (
          <div className="flex h-full w-full items-center justify-center bg-transparent">
            {hasThumb && previewImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewImageUrl}
                alt={block.altText || displayTitle}
                width={intrinsicWidth}
                height={intrinsicHeight}
                loading={priority ? "eager" : "lazy"}
                decoding="async"
                fetchPriority={priority ? "high" : undefined}
                referrerPolicy="no-referrer"
                onError={() => setFailedUrl(previewImageUrl)}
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
        {block.type === "Text" && (
          <div className="relative flex h-full w-full flex-col justify-between overflow-hidden bg-arena-bg p-5">
            <div className="overflow-hidden">
              <MarkdownProse
                content={block.contentMd || block.descriptionMd || ""}
                compact
                className="line-clamp-[10]"
              />
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-arena-bg to-transparent"
            />
          </div>
        )}

        {/* TYPE 3: LINK */}
        {block.type === "Link" &&
          (hasThumb && previewImageUrl ? (
            <div className="relative flex h-full w-full items-center justify-center bg-transparent">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewImageUrl}
                alt={block.altText || displayTitle}
                width={intrinsicWidth}
                height={intrinsicHeight}
                loading={priority ? "eager" : "lazy"}
                decoding="async"
                fetchPriority={priority ? "high" : undefined}
                referrerPolicy="no-referrer"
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
            <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-5">
              <Globe
                className="h-4 w-4 text-arena-fg-muted"
                aria-hidden="true"
              />
              <p className="line-clamp-5 text-xs leading-relaxed text-arena-fg-secondary">
                {block.descriptionMd || block.contentMd || safeSourceUrl}
              </p>
              <span className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                {host || "Link"}
              </span>
            </div>
          ))}

        {/* TYPE 4: ATTACHMENT */}
        {block.type === "Attachment" &&
          (hasThumb && previewImageUrl ? (
            <div className="relative flex h-full w-full items-center justify-center bg-transparent">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewImageUrl}
                alt={block.altText || displayTitle}
                width={intrinsicWidth}
                height={intrinsicHeight}
                loading={priority ? "eager" : "lazy"}
                decoding="async"
                fetchPriority={priority ? "high" : undefined}
                referrerPolicy="no-referrer"
                onError={() => setFailedUrl(previewImageUrl)}
                className="max-h-full max-w-full object-contain"
              />
              <span
                aria-hidden="true"
                className="arena-mono-axis pointer-events-none absolute right-1.5 bottom-1.5 inline-flex h-6 items-center rounded-[2px] bg-black/75 px-1.5 text-[10px] font-medium tracking-wide text-white uppercase"
              >
                {attachmentChip}
              </span>
            </div>
          ) : (
            <div className="flex h-full w-full flex-col justify-between bg-arena-bg p-5">
              <div className="flex items-center justify-between text-xs text-arena-fg-muted">
                <FileText className="h-4 w-4" aria-hidden="true" />
                <span className="arena-mono-axis uppercase">
                  {attachmentChip}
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
          ))}

        {/* TYPE 5: MEDIA */}
        {block.type === "Media" && (
          <div className="relative flex h-full w-full items-center justify-center bg-transparent">
            {hasThumb && previewImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewImageUrl}
                alt={block.altText || displayTitle}
                width={intrinsicWidth}
                height={intrinsicHeight}
                loading={priority ? "eager" : "lazy"}
                decoding="async"
                fetchPriority={priority ? "high" : undefined}
                referrerPolicy="no-referrer"
                onError={() => setFailedUrl(previewImageUrl)}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <div className="p-5 text-center text-xs text-arena-fg-muted">
                {displayTitle}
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
          <div className="flex h-full w-full flex-col justify-between p-5">
            <div className="flex items-center justify-between gap-2 text-xs opacity-80">
              <span className="inline-flex items-center gap-1.5 capitalize">
                <ArenaIcon
                  name={
                    block.linkedChannel
                      ? VISIBILITY_ICON[block.linkedChannel.visibility]
                      : "Closed"
                  }
                  size={13}
                />
                <span>{block.linkedChannel?.visibility ?? "channel"}</span>
              </span>
              {block.linkedChannel && (
                <span className="arena-mono-axis">
                  {block.linkedChannel.blockCount}{" "}
                  {block.linkedChannel.blockCount === 1 ? "block" : "blocks"}
                </span>
              )}
            </div>

            <div className="space-y-1.5">
              <p className="line-clamp-3 text-base font-medium leading-snug">
                {block.linkedChannel?.title || displayTitle}
              </p>
              {block.linkedChannel && (
                <span className="inline-flex items-center gap-1 text-xs underline underline-offset-2 opacity-85 group-hover:opacity-100">
                  <span>Open channel</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </span>
              )}
            </div>

            <p className="text-[11px] opacity-75">
              @{block.linkedChannel?.ownerUsername || block.authorUsername}
            </p>
          </div>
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
      <div className="mt-[10px] px-1 text-center">
        <div className="flex items-center justify-center gap-1">
          <button
            type="button"
            onClick={handleCardActivate}
            className="min-w-0 flex-1 cursor-pointer truncate text-center text-xs text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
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
            className="hidden [@media(hover:none)]:inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[3px] text-arena-fg-muted transition-colors hover:bg-arena-surface hover:text-arena-fg"
          >
            <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        {block.syncState === "archived_local_only" && (
          <p
            title="Removed on Are.na; preserved permanently in loc.al"
            className="mt-0.5 truncate text-center text-[11px] text-arena-fg-subtle"
          >
            Archived locally
          </p>
        )}
        {block.syncState === "conflict" && (
          <p
            title="Edited both locally and on Are.na; review in /settings#autopilot"
            className="mt-0.5 truncate text-center text-[11px] text-arena-private-fg"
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
