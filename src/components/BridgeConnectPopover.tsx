"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, Search, X } from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { useKeyboardListNavigation } from "@/hooks/use-keyboard-list-navigation";
import { emitArenaSyncToast } from "@/lib/sync-toast";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaSyncFeedback,
  BridgeJobStatus,
  ChannelSummary,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  emitVaultMutation,
  subscribeVaultMutation,
} from "@/lib/vault-events";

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

export interface BridgeConnectPopoverProps {
  arenaBlockId: number;
  blockTitle?: string | null;
  open: boolean;
  onClose: () => void;
  onJobQueued?: (job: BridgeJobStatus) => void;
}

export function BridgeConnectPopover({
  arenaBlockId,
  blockTitle,
  open,
  onClose,
  onJobQueued,
}: BridgeConnectPopoverProps) {
  const { authenticated, promptSignIn } = useAuth();
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [loadedForOpen, setLoadedForOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vaultRevision, setVaultRevision] = useState(0);

  useEffect(() => {
    if (!open) return;
    return subscribeVaultMutation((event) => {
      if (
        event.kind === "channel-created" ||
        event.kind === "channel-updated" ||
        event.kind === "channel-deleted" ||
        event.kind === "mirror-removed" ||
        event.kind === "sync-completed"
      ) {
        setVaultRevision((n) => n + 1);
      }
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    fetch("/api/channels", { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as {
          channels?: ChannelSummary[];
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error ?? "Unable to load local channels.");
          setChannels([]);
          return;
        }
        setError(null);
        setChannels(
          (data.channels ?? []).filter((c) => c.isOwnChannel !== false)
        );
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to reach loc.al API.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedForOpen(true);
        }
      });

    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, vaultRevision]);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.closest?.("[data-connect-trigger]")) {
        return;
      }
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        onClose();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open, onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter(
      (ch) =>
        ch.title.toLowerCase().includes(q) || ch.slug.toLowerCase().includes(q)
    );
  }, [channels, query]);

  const toggleSelect = (channelId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(channelId)) {
        next.delete(channelId);
      } else {
        next.add(channelId);
      }
      return next;
    });
  };

  const { activeIndex, setActiveIndex, handleKeyDown } =
    useKeyboardListNavigation({
      items: filtered,
      onEscape: onClose,
      onSelect: (channel) => {
        toggleSelect(channel.id);
      },
    });

  const handleQuickCreateChannel = async () => {
    const title = query.trim();
    if (!title) return;
    if (!authenticated) {
      onClose();
      promptSignIn("create a local channel");
      return;
    }
    setCreatingChannel(true);
    setError(null);

    try {
      const res = await fetch("/api/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, visibility: "closed" }),
      });
      if (res.status === 401) {
        onClose();
        promptSignIn("create a local channel");
        return;
      }
      const data = (await res.json()) as {
        channel?: ChannelSummary;
        error?: string;
      };
      if (!res.ok || !data.channel) {
        setError(data.error ?? "Failed to create local channel.");
        return;
      }
      setChannels((prev) => [data.channel!, ...prev]);
      setSelectedIds((prev) => new Set(prev).add(data.channel!.id));
      setQuery("");
      emitVaultMutation({
        kind: "channel-created",
        channelId: data.channel.id,
        channelSlug: data.channel.slug,
      });
    } catch {
      setError("Network error while creating channel.");
    } finally {
      setCreatingChannel(false);
    }
  };

  const handleConfirmConnect = async () => {
    const localChannelIds = Array.from(selectedIds);
    if (localChannelIds.length === 0) return;
    if (!authenticated) {
      onClose();
      promptSignIn("mirror and connect Are.na blocks");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/bridge/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          arenaBlockId,
          localChannelIds,
        }),
      });
      if (res.status === 401) {
        onClose();
        promptSignIn("mirror and connect Are.na blocks");
        return;
      }
      const data = (await res.json()) as {
        job?: BridgeJobStatus;
        arenaSync?: ArenaSyncFeedback;
        error?: string;
      };
      if (!res.ok || !data.job) {
        setError(data.error ?? "Unable to queue mirroring job.");
        return;
      }
      emitArenaSyncToast(data.arenaSync);
      emitVaultMutation({ kind: "connection-changed" });
      onJobQueued?.(data.job);
      onClose();
    } catch {
      setError("Network error while queuing bridge connect job.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  const trimmedQuery = query.trim();
  const hasExactMatch = channels.some(
    (c) => c.title.toLowerCase() === trimmedQuery.toLowerCase()
  );

  return (
    <LiquidGlassSurface
      ref={containerRef}
      variant="popover"
      role="dialog"
      aria-label={`Connect remote block ${blockTitle ?? arenaBlockId} to local channels`}
      onClick={(e) => e.stopPropagation()}
      className="arena-liquid-glass-subtle w-76 overflow-hidden rounded-xl text-arena-fg"
    >
      <div className="flex items-center justify-between border-b border-arena-border px-3 py-2">
        <span className="truncate text-xs font-medium text-arena-fg">
          Connect to local board
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close connect popover"
          className="cursor-pointer rounded-[2px] p-0.5 text-arena-fg-muted hover:text-arena-fg"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="border-b border-arena-border p-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-arena-fg-muted"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Filter or create local channel..."
            className="w-full rounded-[3px] border border-arena-border bg-arena-surface py-1.5 pr-2.5 pl-8 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
          />
        </div>
      </div>

      <div className="max-h-56 overflow-y-auto py-1">
        {!loadedForOpen ? (
          <div className="px-3 py-4 text-center text-xs text-arena-fg-muted">
            Loading local channels...
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs text-arena-fg-muted">
            {trimmedQuery
              ? "No matching local channels."
              : "No local channels yet. Type a name above to create one."}
          </div>
        ) : (
          filtered.map((channel, index) => {
            const isSelected = selectedIds.has(channel.id);
            return (
              <button
                key={channel.id}
                type="button"
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => toggleSelect(channel.id)}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors",
                  index === activeIndex
                    ? "bg-arena-surface-hover"
                    : "hover:bg-arena-surface"
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className={VISIBILITY_TEXT[channel.visibility]}>
                    <ArenaIcon
                      name={VISIBILITY_ICON[channel.visibility]}
                      size={12}
                    />
                  </span>
                  <span
                    className={cn(
                      "truncate font-medium",
                      VISIBILITY_TEXT[channel.visibility]
                    )}
                  >
                    {channel.title}
                  </span>
                </div>
                <span
                  className={cn(
                    "flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border",
                    isSelected
                      ? "border-arena-fg bg-arena-fg text-arena-bg"
                      : "border-arena-border"
                  )}
                >
                  {isSelected && <Check className="h-3 w-3" aria-hidden="true" />}
                </span>
              </button>
            );
          })
        )}

        {trimmedQuery && !hasExactMatch && (
          <button
            type="button"
            disabled={creatingChannel}
            onClick={() => void handleQuickCreateChannel()}
            className="flex w-full cursor-pointer items-center gap-2 border-t border-arena-border px-3 py-2 text-left text-xs font-medium text-arena-fg hover:bg-arena-surface disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {creatingChannel
                ? "Creating channel..."
                : `New channel “${trimmedQuery}”`}
            </span>
          </button>
        )}
      </div>

      {error && (
        <div className="border-t border-arena-border px-3 py-2 text-[11px] text-arena-private-fg">
          {error}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 border-t border-arena-border px-3 py-2">
        <span className="arena-mono-axis text-[11px] text-arena-fg-muted">
          {selectedIds.size} selected
        </span>
        <button
          type="button"
          disabled={selectedIds.size === 0 || submitting}
          onClick={() => void handleConfirmConnect()}
          className="cursor-pointer rounded-[3px] border border-arena-fg bg-arena-fg px-3 py-1 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {submitting ? "Queuing..." : "Mirror & Connect"}
        </button>
      </div>
    </LiquidGlassSurface>
  );
}
