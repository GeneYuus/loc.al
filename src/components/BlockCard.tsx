"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  ExternalLink,
  FileText,
  Globe,
  Play,
  X,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { ConnectPopover } from "@/components/ConnectPopover";
import { MarkdownProse } from "@/components/MarkdownProse";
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
  priority?: boolean;
  isPinned?: boolean;
  draggable?: boolean;
  isDragTarget?: boolean;
  onOpen?: (block: BlockSummary) => void;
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
  priority = false,
  isPinned = false,
  draggable = false,
  isDragTarget = false,
  onOpen,
  onTogglePin,
  onDisconnect,
  onConnectionsChanged,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
}: BlockCardProps) {
  const router = useRouter();
  const [connectOpen, setConnectOpen] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  const previewImageUrl = toMediaUrl(block.thumbFilePath || block.localFilePath);
  const safeSourceUrl = isSafeHttpUrl(block.sourceUrl) ? block.sourceUrl : null;
  const rawArenaUrl =
    block.arenaSourceUrl ||
    (block.arenaBlockId ? `https://www.are.na/block/${block.arenaBlockId}` : null);
  const arenaProvenanceUrl =
    (block.origin === "arena_bridged" || Boolean(block.arenaBlockId)) &&
    isSafeHttpUrl(rawArenaUrl)
      ? rawArenaUrl
      : null;
  const host = getHostname(safeSourceUrl);
  const displayTitle =
    block.title ||
    (block.type === "Channel" && block.linkedChannel?.title) ||
    host ||
    `${block.type} block`;

  const handleCardActivate = () => {
    if (connectOpen) return;
    if (block.type === "Channel" && block.linkedChannel) {
      router.push(
        `/${encodeURIComponent(
          block.linkedChannel.ownerUsername
        )}/${encodeURIComponent(block.linkedChannel.slug)}`
      );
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
        draggable && "cursor-grab active:cursor-grabbing"
      )}
    >
      {/* Strict 1:1 Square Block Surface */}
      <div
        role="button"
        tabIndex={0}
        onClick={handleCardActivate}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleCardActivate();
          }
        }}
        className={cn(
          "arena-block-cell relative overflow-hidden text-left",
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
          <div className="flex h-full w-full items-center justify-center bg-arena-surface p-3">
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
                <Globe
                  className="h-4 w-4 text-arena-fg-muted"
                  aria-hidden="true"
                />
                <p className="line-clamp-5 text-xs leading-relaxed text-arena-fg-secondary">
                  {block.descriptionMd || block.contentMd || safeSourceUrl}
                </p>
              </div>
            )}
            <div className="flex items-center justify-between gap-2 border-t border-arena-border bg-arena-bg px-3 py-2 text-[11px] text-arena-fg-muted">
              <span className="arena-mono-axis truncate">
                {host || "Link"}
              </span>
              <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
            </div>
          </div>
        )}

        {/* TYPE 4: ATTACHMENT */}
        {block.type === "Attachment" && (
          <div className="flex h-full w-full flex-col justify-between bg-arena-surface p-5">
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

        {/* TYPE 5: MEDIA */}
        {block.type === "Media" && (
          <div className="relative flex h-full w-full items-center justify-center bg-arena-surface">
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

        {/* Hover Overlay Actions */}
        <div
          className={cn(
            "absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-1.5 p-2.5 transition-opacity duration-150",
            connectOpen
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          )}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setConnectOpen((prev) => !prev);
            }}
            className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-[3px] border border-arena-border-strong bg-arena-bg/95 px-2.5 py-1 text-xs font-medium text-arena-fg transition-colors hover:bg-arena-surface"
          >
            <span>Connect</span>
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </button>

          <div className="flex items-center gap-1">
            {safeSourceUrl && (
              <a
                href={safeSourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                title={`Open ${host || "source"}`}
                aria-label={`Open external source ${host || ""}`}
                className="inline-flex items-center justify-center rounded-[3px] border border-arena-border-strong bg-arena-bg/95 p-1.5 text-arena-fg transition-colors hover:bg-arena-surface"
              >
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}

            {onTogglePin && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePin(effectiveConnectionId);
                }}
                title={isPinned ? "Unpin block" : "Pin block"}
                aria-label={isPinned ? "Unpin block" : "Pin block"}
                className="hidden [@media(hover:hover)_and_(pointer:fine)]:inline-flex cursor-pointer items-center justify-center rounded-[3px] border border-arena-border-strong bg-arena-bg/95 p-1.5 text-arena-fg transition-colors hover:bg-arena-surface"
              >
                <ArenaIcon name={isPinned ? "Unpin" : "Pin"} size={12} />
              </button>
            )}

            {onDisconnect && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDisconnect(effectiveConnectionId);
                }}
                title="Disconnect from channel"
                aria-label="Disconnect block from channel"
                className="hidden [@media(hover:hover)_and_(pointer:fine)]:inline-flex cursor-pointer items-center justify-center rounded-[3px] border border-arena-border-strong bg-arena-bg/95 p-1.5 text-arena-fg transition-colors hover:border-arena-private-border hover:bg-arena-private-bg hover:text-arena-private-fg"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Anchored Connect Popover */}
      {connectOpen && (
        <div className="absolute top-11 left-2.5 z-[25]">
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

      {/* Below-tile Caption */}
      <div className="mt-2 flex items-baseline justify-between gap-2">
        <button
          type="button"
          onClick={handleCardActivate}
          className="min-w-0 flex-1 cursor-pointer truncate text-left text-xs font-medium text-arena-fg hover:underline"
        >
          {displayTitle}
        </button>
        <div className="flex shrink-0 items-center gap-2 text-[11px] text-arena-fg-muted">
          {block.syncState === "archived_local_only" && (
            <span
              title="Removed on Are.na; preserved permanently in loc.al"
              className="whitespace-nowrap text-arena-fg-secondary"
            >
              Archived locally
            </span>
          )}
          {block.syncState === "conflict" && (
            <span
              title="Edited both locally and on Are.na; review in /settings#autopilot"
              className="whitespace-nowrap text-arena-private-fg"
            >
              Sync conflict
            </span>
          )}
          {arenaProvenanceUrl && (
            <a
              href={arenaProvenanceUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              title="View original block on Are.na"
              className="whitespace-nowrap text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
            >
              ↗ Are.na
            </a>
          )}
          <span>{block.type}</span>
        </div>
      </div>
    </article>
  );
}

export const BlockCard = React.memo(BlockCardInner);
BlockCard.displayName = "BlockCard";
