"use client";

import React, { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence } from "motion/react";
import { Plus, X } from "lucide-react";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { useClampedPopoverPosition } from "@/hooks/use-clamped-popover-position";
import {
  useExclusiveFloatingLayer,
  useIsClient,
} from "@/hooks/use-floating-layer";
import { glassPopoverVariants } from "@/lib/motion";
import type { ChannelSummary, DiscoveryFeedItem } from "@/lib/types";

const ESTIMATED_DISCOVERY_POPOVER_SIZE = { width: 272, height: 268 };

export interface DiscoveryConnectPopoverProps {
  open: boolean;
  item: DiscoveryFeedItem;
  channels: ChannelSummary[];
  triggerRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onPromoted: (result: {
    localBlockId: string;
    channelTitle: string;
    channelSlug: string;
    ownerUsername: string;
  }) => void;
  onChannelCreated?: (channel: ChannelSummary) => void;
}

/**
 * Portaled frosted-glass connect picker for ephemeral Explore/Discovery items.
 * Matches ConnectPopover & BridgeConnectPopover elevation (z-[55]), viewport
 * clamping, stationary opacity fade, and exclusive single-popover coordination.
 */
export function DiscoveryConnectPopover({
  open,
  item,
  channels,
  triggerRef,
  onClose,
  onPromoted,
  onChannelCreated,
}: DiscoveryConnectPopoverProps) {
  const [query, setQuery] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [busyChannelId, setBusyChannelId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isClient = useIsClient();

  useExclusiveFloatingLayer(open, onClose);

  const clampedPos = useClampedPopoverPosition({
    open,
    enabled: isClient,
    triggerRef,
    popoverRef,
    estimatedSize: ESTIMATED_DISCOVERY_POPOVER_SIZE,
    align: "end",
    gap: 6,
    padding: 12,
  });

  useEffect(() => {
    if (!open) return;
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose, triggerRef]);

  const ownChannels = useMemo(
    () =>
      channels.filter(
        (c) => c.isOwnChannel !== false || c.canAddBlocks === true
      ),
    [channels]
  );

  const filteredChannels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ownChannels.slice(0, 12);
    return ownChannels
      .filter(
        (c) =>
          c.title.toLowerCase().includes(q) || c.slug.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [ownChannels, query]);

  const promoteToChannel = async (channel: ChannelSummary) => {
    if (!item.discoveryItemId) return;
    setBusyChannelId(channel.id);
    setError(null);
    try {
      const res = await fetch("/api/discovery/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          discoveryItemId: item.discoveryItemId,
          channelIds: [channel.id],
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        blockId?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.blockId) {
        setError(data?.error ?? "Unable to save item.");
        return;
      }
      onPromoted({
        localBlockId: data.blockId,
        channelTitle: channel.title,
        channelSlug: channel.slug,
        ownerUsername: channel.ownerUsername,
      });
    } catch {
      setError("Network error while saving.");
    } finally {
      setBusyChannelId(null);
    }
  };

  const handleCreateAndPromote = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title || creating || !item.discoveryItemId) return;
    setCreating(true);
    setError(null);
    try {
      const createRes = await fetch("/api/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, visibility: "closed" }),
      });
      const created = (await createRes.json().catch(() => null)) as {
        channel?: ChannelSummary;
        error?: string;
      } | null;
      if (!createRes.ok || !created?.channel) {
        setError(created?.error ?? "Unable to create channel.");
        return;
      }
      onChannelCreated?.(created.channel);
      await promoteToChannel(created.channel);
    } catch {
      setError("Network error while creating channel.");
    } finally {
      setCreating(false);
    }
  };

  if (!isClient) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <LiquidGlassSurface
          key={`discovery-connect-${item.id}`}
          ref={popoverRef}
          variant="popover"
          role="dialog"
          aria-label="Connect item to channel"
          variants={glassPopoverVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={(e) => e.stopPropagation()}
          style={{
            top: clampedPos ? clampedPos.top : -9999,
            left: clampedPos ? clampedPos.left : -9999,
            maxWidth: clampedPos ? clampedPos.maxWidth : undefined,
            visibility: clampedPos ? "visible" : "hidden",
          }}
          className="fixed z-[55] w-[272px] max-w-full box-border overflow-hidden rounded-xl p-3 text-left text-arena-fg"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-arena-fg">
              Connect to channel
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="cursor-pointer rounded-[2px] p-0.5 text-arena-fg-muted hover:text-arena-fg"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter channels..."
            aria-label="Filter channels"
            className="mb-2 w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-2.5 py-1.5 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
          />

          <div className="max-h-36 divide-y divide-[var(--arena-glass-border)] overflow-y-auto">
            {filteredChannels.length === 0 ? (
              <p className="py-2 text-center text-[11px] text-arena-fg-muted">
                No matching channels.
              </p>
            ) : (
              filteredChannels.map((channel) => (
                <button
                  key={channel.id}
                  type="button"
                  disabled={busyChannelId !== null || creating}
                  onClick={() => void promoteToChannel(channel)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-1.5 py-1.5 text-left text-xs text-arena-fg transition-colors hover:bg-arena-surface/70 disabled:opacity-50"
                >
                  <span className="truncate">{channel.title}</span>
                  <span className="shrink-0 text-[11px] text-arena-fg-muted">
                    {busyChannelId === channel.id ? "Saving..." : "Connect"}
                  </span>
                </button>
              ))
            )}
          </div>

          <form
            onSubmit={handleCreateAndPromote}
            className="mt-2 flex items-center gap-1.5 border-t border-[var(--arena-glass-border)] pt-2"
          >
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="New channel..."
              aria-label="New channel name"
              className="min-w-0 flex-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-2 py-1 text-[11px] text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
            />
            <button
              type="submit"
              disabled={!newTitle.trim() || creating || busyChannelId !== null}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-2 py-1 text-[11px] font-medium text-arena-bg disabled:opacity-40"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              <span>{creating ? "..." : "Add"}</span>
            </button>
          </form>

          {error && (
            <p className="mt-1.5 text-[11px] text-arena-private-fg">{error}</p>
          )}
        </LiquidGlassSurface>
      )}
    </AnimatePresence>,
    document.body
  );
}
