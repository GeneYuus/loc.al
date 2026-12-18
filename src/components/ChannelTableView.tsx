"use client";

import React, { useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ExternalLink,
  FileText,
  Film,
  Globe,
  Image as ImageIcon,
  Link2,
  Paperclip,
  Pin,
  Trash2,
} from "lucide-react";
import { ArenaIcon } from "@/components/ArenaIcon";
import { ConnectPopover } from "@/components/ConnectPopover";
import { resolveBlockPresentation } from "@/lib/block-media";
import { isSafeHttpUrl } from "@/lib/media-url";
import type { BlockSummary, ConnectionWithBlock } from "@/lib/types";
import { cn } from "@/lib/utils";

type SortField =
  | "manual"
  | "title"
  | "type"
  | "origin"
  | "connectedAt"
  | "connections";
type SortDirection = "asc" | "desc";

export interface ChannelTableViewProps {
  connections: ConnectionWithBlock[];
  readOnly?: boolean;
  onOpenBlock: (block: BlockSummary) => void;
  onTogglePin: (conn: ConnectionWithBlock) => void;
  onDisconnect: (connectionId: string) => void;
  onConnectionsChanged: () => void;
}

function getDisplayTitle(block: BlockSummary): string {
  return resolveBlockPresentation(block).displayTitle;
}

function ThumbnailCell({ block }: { block: BlockSummary }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const presentation = resolveBlockPresentation(block);
  const thumbUrl = presentation.previewImageUrl;
  const imgFailed = Boolean(thumbUrl && failedUrl === thumbUrl);
  const showThumb = Boolean(thumbUrl && !imgFailed);

  if (showThumb && thumbUrl) {
    return (
      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={thumbUrl}
          alt={block.altText || presentation.displayTitle}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailedUrl(thumbUrl)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  return (
    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[2px] border border-arena-border bg-arena-surface text-arena-fg-muted">
      {presentation.effectiveType === "Text" && (
        <FileText className="h-4 w-4" aria-hidden="true" />
      )}
      {presentation.effectiveType === "Link" && (
        <Globe className="h-4 w-4" aria-hidden="true" />
      )}
      {presentation.effectiveType === "Attachment" && (
        <Paperclip className="h-4 w-4" aria-hidden="true" />
      )}
      {presentation.effectiveType === "Media" && (
        <Film className="h-4 w-4" aria-hidden="true" />
      )}
      {presentation.effectiveType === "Channel" && (
        <ArenaIcon
          name={
            block.linkedChannel?.visibility === "open"
              ? "Open"
              : block.linkedChannel?.visibility === "private"
                ? "Private"
                : "Closed"
          }
          size={14}
        />
      )}
      {presentation.effectiveType === "Image" && (
        <ImageIcon className="h-4 w-4" aria-hidden="true" />
      )}
    </div>
  );
}

export function ChannelTableView({
  connections,
  readOnly = false,
  onOpenBlock,
  onTogglePin,
  onDisconnect,
  onConnectionsChanged,
}: ChannelTableViewProps) {
  const [sortField, setSortField] = useState<SortField>("manual");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");
  const [connectTargetId, setConnectTargetId] = useState<string | null>(null);
  const connectTriggerRef = useRef<HTMLButtonElement | null>(null);

  const toggleSort = (field: Exclude<SortField, "manual">) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDir(field === "connectedAt" || field === "connections" ? "desc" : "asc");
    }
  };

  const sortedConnections = useMemo(() => {
    if (sortField === "manual") {
      return connections;
    }

    const list = [...connections];
    const multiplier = sortDir === "asc" ? 1 : -1;

    list.sort((a, b) => {
      switch (sortField) {
        case "title":
          return (
            getDisplayTitle(a.block).localeCompare(getDisplayTitle(b.block), undefined, {
              sensitivity: "base",
            }) * multiplier
          );
        case "type":
          return a.block.type.localeCompare(b.block.type) * multiplier;
        case "origin":
          return a.block.origin.localeCompare(b.block.origin) * multiplier;
        case "connectedAt":
          return (
            (new Date(a.connectedAt).getTime() -
              new Date(b.connectedAt).getTime()) *
            multiplier
          );
        case "connections":
          return (
            ((a.block.connectionCount ?? 0) - (b.block.connectionCount ?? 0)) *
            multiplier
          );
        default:
          return 0;
      }
    });

    return list;
  }, [connections, sortField, sortDir]);

  const renderSortIcon = (field: Exclude<SortField, "manual">) => {
    if (sortField !== field) {
      return (
        <ArrowUpDown
          className="h-3 w-3 text-arena-fg-subtle"
          aria-hidden="true"
        />
      );
    }
    return sortDir === "asc" ? (
      <ArrowUp className="h-3 w-3 text-arena-fg" aria-hidden="true" />
    ) : (
      <ArrowDown className="h-3 w-3 text-arena-fg" aria-hidden="true" />
    );
  };

  if (connections.length === 0) {
    return (
      <section className="pt-8" aria-label="Channel block table">
        <div className="rounded-[3px] border border-arena-border bg-arena-surface p-10 text-center text-sm text-arena-fg-muted">
          No blocks in this channel yet. Switch to Grid view or drop files to
          add blocks.
        </div>
      </section>
    );
  }

  return (
    <section className="pt-8" aria-label="Channel block table">
      {sortField !== "manual" && (
        <div className="mb-3 flex items-center justify-between text-xs text-arena-fg-muted">
          <span>
            Sorted by <span className="font-medium text-arena-fg">{sortField}</span>{" "}
            ({sortDir})
          </span>
          <button
            type="button"
            onClick={() => setSortField("manual")}
            className="cursor-pointer underline underline-offset-2 hover:text-arena-fg"
          >
            Reset to channel order
          </button>
        </div>
      )}

      <div className="overflow-x-auto rounded-[3px] border border-arena-border bg-arena-bg">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-arena-border bg-arena-surface text-arena-fg-muted">
              <th className="w-14 px-3 py-3 font-medium">
                <span className="sr-only">Preview</span>
              </th>
              <th className="px-3 py-3 font-medium">
                <button
                  type="button"
                  onClick={() => toggleSort("title")}
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-arena-fg"
                >
                  <span>Title</span>
                  {renderSortIcon("title")}
                </button>
              </th>
              <th className="px-3 py-3 font-medium">
                <button
                  type="button"
                  onClick={() => toggleSort("type")}
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-arena-fg"
                >
                  <span>Type</span>
                  {renderSortIcon("type")}
                </button>
              </th>
              <th className="px-3 py-3 font-medium">
                <button
                  type="button"
                  onClick={() => toggleSort("origin")}
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-arena-fg"
                >
                  <span>Origin</span>
                  {renderSortIcon("origin")}
                </button>
              </th>
              <th className="px-3 py-3 font-medium">
                <button
                  type="button"
                  onClick={() => toggleSort("connectedAt")}
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-arena-fg"
                >
                  <span>Connected</span>
                  {renderSortIcon("connectedAt")}
                </button>
              </th>
              <th className="px-3 py-3 font-medium">
                <button
                  type="button"
                  onClick={() => toggleSort("connections")}
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-arena-fg"
                >
                  <span>Connections</span>
                  {renderSortIcon("connections")}
                </button>
              </th>
              <th className="px-3 py-3 font-medium">Source</th>
              <th className="px-4 py-3 text-right font-medium">Actions</th>
            </tr>
          </thead>

          <tbody className="divide-y divide-arena-border">
            {sortedConnections.map((conn) => {
              const { block } = conn;
              const safeArenaUrl = isSafeHttpUrl(block.arenaSourceUrl)
                ? block.arenaSourceUrl
                : null;
              const isConnectOpen = connectTargetId === conn.connectionId;

              const presentation = resolveBlockPresentation(block);
              const rowSafeSourceUrl = presentation.safeSourceUrl;
              const rowSnippet = presentation.webSnippet;
              return (
                <tr
                  key={conn.connectionId}
                  className="transition-colors hover:bg-arena-surface/70"
                >
                  <td className="px-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => onOpenBlock(block)}
                      aria-label={`Inspect ${presentation.displayTitle}`}
                      className="block cursor-pointer"
                    >
                      <ThumbnailCell block={block} />
                    </button>
                  </td>

                  <td className="max-w-xs px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      {conn.isPinned && (
                        <span
                          title="Pinned block"
                          className="shrink-0 text-arena-fg-muted"
                        >
                          <ArenaIcon name="Pin" size={11} />
                        </span>
                      )}
                      {presentation.effectiveType === "Channel" &&
                      block.linkedChannel ? (
                        <Link
                          href={`/${encodeURIComponent(block.linkedChannel.ownerUsername)}/${encodeURIComponent(block.linkedChannel.slug)}`}
                          className="truncate font-medium text-arena-fg hover:underline"
                        >
                          {presentation.displayTitle}
                        </Link>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onOpenBlock(block)}
                          className="truncate text-left font-medium text-arena-fg hover:underline cursor-pointer"
                        >
                          {presentation.displayTitle}
                        </button>
                      )}
                    </div>
                    {rowSnippet && (
                      <p className="mt-0.5 truncate text-[11px] text-arena-fg-muted">
                        {rowSnippet}
                      </p>
                    )}
                  </td>

                  <td className="whitespace-nowrap px-3 py-2.5 text-arena-fg-secondary">
                    {presentation.effectiveType}
                  </td>

                  <td className="whitespace-nowrap px-3 py-2.5">
                    {block.origin === "arena_bridged" ? (
                      safeArenaUrl ? (
                        <a
                          href={safeArenaUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-arena-fg underline decoration-arena-border-strong underline-offset-2 hover:decoration-arena-fg"
                        >
                          <span>↗ Are.na</span>
                        </a>
                      ) : (
                        <span className="font-medium text-arena-fg">
                          ↗ Are.na
                        </span>
                      )
                    ) : (
                      <span className="text-arena-fg-muted">Local</span>
                    )}
                  </td>

                  <td className="arena-mono-axis whitespace-nowrap px-3 py-2.5 text-arena-fg-muted">
                    {new Date(conn.connectedAt).toLocaleDateString(undefined, {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                    })}
                  </td>

                  <td className="arena-mono-axis whitespace-nowrap px-3 py-2.5 text-arena-fg-secondary">
                    {block.connectionCount ?? 1}
                  </td>

                  <td className="max-w-[180px] px-3 py-2.5">
                    {rowSafeSourceUrl ? (
                      <a
                        href={rowSafeSourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex max-w-full items-center gap-1 text-arena-fg-muted hover:text-arena-fg hover:underline"
                      >
                        <span className="truncate">
                          {presentation.hostname || rowSafeSourceUrl}
                        </span>
                        <ExternalLink
                          className="h-3 w-3 shrink-0"
                          aria-hidden="true"
                        />
                      </a>
                    ) : (
                      <span className="text-arena-fg-subtle">—</span>
                    )}
                  </td>

                  <td className="relative whitespace-nowrap px-4 py-2.5 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        data-connect-trigger="true"
                        onClick={(e) => {
                          connectTriggerRef.current = e.currentTarget;
                          setConnectTargetId(
                            isConnectOpen ? null : conn.connectionId
                          );
                        }}
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-1 rounded-[2px] border px-2 py-1 text-[11px] font-medium transition-colors",
                          isConnectOpen
                            ? "border-arena-fg bg-arena-fg text-arena-bg"
                            : "border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
                        )}
                      >
                        <Link2 className="h-3 w-3" aria-hidden="true" />
                        <span>Connect</span>
                      </button>

                      {!readOnly && (
                        <>
                          <button
                            type="button"
                            onClick={() => onTogglePin(conn)}
                            title={conn.isPinned ? "Unpin" : "Pin to top"}
                            aria-label={conn.isPinned ? "Unpin block" : "Pin block"}
                            className={cn(
                              "inline-flex cursor-pointer items-center justify-center rounded-[2px] border border-arena-border p-1 transition-colors hover:border-arena-border-strong",
                              conn.isPinned
                                ? "bg-arena-surface text-arena-fg"
                                : "bg-arena-bg text-arena-fg-muted hover:text-arena-fg"
                            )}
                          >
                            <Pin className="h-3 w-3" aria-hidden="true" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onDisconnect(conn.connectionId)}
                            title="Remove from channel"
                            aria-label="Remove block from channel"
                            className="inline-flex cursor-pointer items-center justify-center rounded-[2px] border border-arena-border bg-arena-bg p-1 text-arena-fg-muted transition-colors hover:border-arena-private-border hover:text-arena-private-fg"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>

                    {isConnectOpen && (
                      <ConnectPopover
                        blockId={block.id}
                        blockTitle={getDisplayTitle(block)}
                        open={isConnectOpen}
                        triggerRef={connectTriggerRef}
                        align="end"
                        onClose={() => setConnectTargetId(null)}
                        onConnectionsChanged={onConnectionsChanged}
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
