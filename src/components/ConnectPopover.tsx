"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, Plus, Search, X } from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { useClampedPopoverPosition } from "@/hooks/use-clamped-popover-position";
import { useExclusiveFloatingLayer } from "@/hooks/use-floating-layer";
import { useKeyboardListNavigation } from "@/hooks/use-keyboard-list-navigation";
import { glassPopoverVariants } from "@/lib/motion";
import { safeReadJson } from "@/lib/route-cache";
import { emitArenaSyncToast } from "@/lib/sync-toast";
import type { ChannelVisibility } from "@/lib/tokens";
import type { ArenaSyncFeedback, ChannelSummary } from "@/lib/types";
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

const ESTIMATED_POPOVER_SIZE = { width: 288, height: 340 };

export interface ConnectPopoverProps {
  /** Connect an existing block into channels */
  blockId?: string;
  /** Or nest an existing channel inside other channels (type = 'Channel') */
  linkedChannelId?: string;
  blockTitle?: string | null;
  open: boolean;
  onClose: () => void;
  onConnectionsChanged?: () => void;
  /** Floating canvas cards use frosted glass; inline lightbox rail uses pure Are.na matte. */
  surface?: "glass" | "matte";
  /** Anchor element ref for viewport-clamped document.body portal & card-scoped outside-click. */
  triggerRef?: RefObject<HTMLElement | null>;
  align?: "start" | "end";
  className?: string;
}

export function ConnectPopover({
  blockId,
  linkedChannelId,
  blockTitle,
  open,
  onClose,
  onConnectionsChanged,
  surface = "glass",
  triggerRef,
  align = "start",
  className,
}: ConnectPopoverProps) {
  const { authenticated, promptSignIn } = useAuth();
  const isChannelNestMode = Boolean(linkedChannelId && !blockId);
  const targetKey = isChannelNestMode
    ? `channel:${linkedChannelId}`
    : `block:${blockId ?? ""}`;

  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [connectedIds, setConnectedIds] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vaultRevision, setVaultRevision] = useState(0);

  const loading = open && loadedKey !== targetKey;
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const usePortal =
    surface !== "matte" &&
    triggerRef !== undefined &&
    typeof document !== "undefined";

  useExclusiveFloatingLayer(open && surface !== "matte", onClose);

  const clampedPos = useClampedPopoverPosition({
    open,
    enabled: usePortal,
    triggerRef,
    popoverRef: containerRef,
    estimatedSize: ESTIMATED_POPOVER_SIZE,
    align,
    gap: 6,
    padding: 12,
  });

  useEffect(() => {
    if (!open) return;
    return subscribeVaultMutation((event) => {
      if (
        event.kind === "channel-created" ||
        event.kind === "channel-updated" ||
        event.kind === "channel-deleted" ||
        event.kind === "mirror-removed" ||
        event.kind === "connection-changed" ||
        event.kind === "sync-completed"
      ) {
        setVaultRevision((n) => n + 1);
      }
    });
  }, [open]);

  useEffect(() => {
    if (!open || (!blockId && !linkedChannelId)) return;
    let cancelled = false;

    const connQuery = isChannelNestMode
      ? `/api/connections?linkedChannelId=${encodeURIComponent(
          linkedChannelId!
        )}`
      : `/api/connections?blockId=${encodeURIComponent(blockId!)}`;

    Promise.all([
      fetch("/api/channels", { cache: "no-store" }).then((r) => r.json()),
      fetch(connQuery, { cache: "no-store" }).then((r) => r.json()),
    ])
      .then(
        ([channelsData, connData]: [
          { channels?: ChannelSummary[]; error?: string },
          { connections?: Array<{ channelId: string }>; error?: string },
        ]) => {
          if (cancelled) return;
          if (channelsData.error) {
            setError(channelsData.error);
          } else {
            setError(null);
            const ownChannels = (channelsData.channels ?? []).filter(
              (c) => c.isOwnChannel !== false || c.canAddBlocks === true
            );
            setChannels(
              isChannelNestMode
                ? ownChannels.filter((c) => c.id !== linkedChannelId)
                : ownChannels
            );
          }
          if (connData.connections) {
            setConnectedIds(
              new Set(connData.connections.map((c) => c.channelId))
            );
          }
        }
      )
      .catch(() => {
        if (!cancelled) {
          setError("Unable to load channels.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedKey(targetKey);
          window.setTimeout(() => inputRef.current?.focus(), 0);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, blockId, linkedChannelId, isChannelNestMode, targetKey, vaultRevision]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target)) return;
      if (triggerRef?.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [open, onClose, triggerRef]);

  const filteredChannels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter(
      (c) =>
        c.title.toLowerCase().includes(q) || c.slug.toLowerCase().includes(q)
    );
  }, [channels, query]);

  const toggleConnection = useCallback(
    async (channel: ChannelSummary) => {
      if (pendingId) return;
      if (!blockId && !linkedChannelId) return;
      if (!authenticated) {
        onClose();
        promptSignIn("connect blocks to channels");
        return;
      }

      const isConnected = connectedIds.has(channel.id);
      setPendingId(channel.id);
      setError(null);

      try {
        if (isConnected) {
          const deleteUrl = isChannelNestMode
            ? `/api/connections?channelId=${encodeURIComponent(
                channel.id
              )}&linkedChannelId=${encodeURIComponent(linkedChannelId!)}`
            : `/api/connections?channelId=${encodeURIComponent(
                channel.id
              )}&blockId=${encodeURIComponent(blockId!)}`;
          const res = await fetch(deleteUrl, { method: "DELETE" });
          if (res.status === 401) {
            onClose();
            promptSignIn("disconnect blocks from channels");
            return;
          }
          const payload = await safeReadJson<{
            error?: string;
            arenaSync?: ArenaSyncFeedback;
          }>(res);
          if (!res.ok) {
            setError(payload.error ?? "Failed to disconnect.");
            return;
          }
          emitArenaSyncToast(payload.arenaSync);
          setConnectedIds((prev) => {
            const next = new Set(prev);
            next.delete(channel.id);
            return next;
          });
        } else if (isChannelNestMode) {
          const res = await fetch("/api/blocks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kind: "channel",
              linkedChannelId,
              channelId: channel.id,
            }),
          });
          if (res.status === 401) {
            onClose();
            promptSignIn("connect channels");
            return;
          }
          const payload = await safeReadJson<{
            error?: string;
            arenaSync?: ArenaSyncFeedback;
          }>(res);
          if (!res.ok) {
            setError(payload.error ?? "Failed to nest channel.");
            return;
          }
          emitArenaSyncToast(payload.arenaSync);
          setConnectedIds((prev) => new Set(prev).add(channel.id));
        } else {
          const res = await fetch("/api/connections", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ channelId: channel.id, blockId }),
          });
          if (res.status === 401) {
            onClose();
            promptSignIn("connect blocks to channels");
            return;
          }
          const payload = await safeReadJson<{
            error?: string;
            arenaSync?: ArenaSyncFeedback;
          }>(res);
          if (!res.ok) {
            setError(payload.error ?? "Failed to connect.");
            return;
          }
          emitArenaSyncToast(payload.arenaSync);
          setConnectedIds((prev) => new Set(prev).add(channel.id));
        }
        emitVaultMutation({
          kind: "connection-changed",
          channelId: channel.id,
          channelSlug: channel.slug,
          blockId: blockId ?? null,
        });
        onConnectionsChanged?.();
      } catch {
        setError("Network error while updating connection.");
      } finally {
        setPendingId(null);
      }
    },
    [
      authenticated,
      blockId,
      connectedIds,
      isChannelNestMode,
      linkedChannelId,
      onClose,
      onConnectionsChanged,
      pendingId,
      promptSignIn,
    ]
  );

  const handleCreateAndConnect = async () => {
    const trimmed = query.trim();
    if (!trimmed || creatingChannel) return;
    if (!blockId && !linkedChannelId) return;
    if (!authenticated) {
      onClose();
      promptSignIn("create a channel and connect");
      return;
    }

    setCreatingChannel(true);
    setError(null);

    try {
      const createRes = await fetch("/api/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: trimmed, visibility: "closed" }),
      });
      if (createRes.status === 401) {
        onClose();
        promptSignIn("create a channel and connect");
        return;
      }
      const createData = await safeReadJson<{
        channel?: ChannelSummary;
        error?: string;
      }>(createRes);
      if (!createRes.ok || !createData.channel) {
        setError(createData.error ?? "Failed to create channel.");
        return;
      }

      const newChannel = createData.channel;
      const connRes = isChannelNestMode
        ? await fetch("/api/blocks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              kind: "channel",
              linkedChannelId,
              channelId: newChannel.id,
            }),
          })
        : await fetch("/api/connections", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ channelId: newChannel.id, blockId }),
          });

      const connPayload = await safeReadJson<{
        error?: string;
        arenaSync?: ArenaSyncFeedback;
      }>(connRes);
      if (connRes.ok) {
        emitArenaSyncToast(connPayload.arenaSync);
        setChannels((prev) => [newChannel, ...prev]);
        setConnectedIds((prev) => new Set(prev).add(newChannel.id));
        setQuery("");
        emitVaultMutation({
          kind: "channel-created",
          channelId: newChannel.id,
          channelSlug: newChannel.slug,
          blockId: blockId ?? null,
        });
        onConnectionsChanged?.();
      } else {
        setError(connPayload.error ?? "Channel created, but connect failed.");
      }
    } catch {
      setError("Unable to create channel.");
    } finally {
      setCreatingChannel(false);
    }
  };

  const { activeIndex, setActiveIndex, handleKeyDown } =
    useKeyboardListNavigation({
      items: filteredChannels,
      onSelect: (channel) => {
        void toggleConnection(channel);
      },
      onEscape: onClose,
    });

  const dialogAriaLabel = isChannelNestMode
    ? `Connect channel ${blockTitle || ""} into other channels`
    : `Connect ${blockTitle || "block"} to channels`;

  const dividerBorderClass =
    surface === "matte"
      ? "border-arena-border"
      : "border-[var(--arena-glass-border)]";

  const popoverBody = (
    <>
      <div
        className={cn(
          "flex items-center justify-between gap-2 border-b px-3 py-2",
          dividerBorderClass
        )}
      >
        <span className="truncate text-xs font-medium text-arena-fg">
          {isChannelNestMode ? "Connect channel to..." : "Connect to channel"}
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

      <div
        className={cn(
          "relative border-b px-2.5 py-2",
          dividerBorderClass
        )}
      >
        <Search
          className="pointer-events-none absolute top-1/2 left-4.5 h-3.5 w-3.5 -translate-y-1/2 text-arena-fg-muted"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          placeholder="Filter or create channel..."
          aria-label="Filter channels"
          className="w-full rounded-[2px] border border-arena-border bg-arena-surface py-1.5 pr-2.5 pl-7 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
        />
      </div>

      {error && (
        <p className="border-b border-arena-private-border bg-arena-private-bg px-3 py-1.5 text-[11px] text-arena-private-fg">
          {error}
        </p>
      )}

      <div
        role="listbox"
        aria-multiselectable="true"
        aria-label="Available channels"
        className={cn(
          "py-1",
          surface === "matte"
            ? filteredChannels.length > 16 && "max-h-72 overflow-y-auto"
            : "max-h-60 overflow-y-auto"
        )}
      >
        {loading ? (
          <p className="px-3 py-4 text-center text-xs text-arena-fg-muted">
            Loading channels...
          </p>
        ) : filteredChannels.length === 0 ? (
          <div className="px-3 py-3 text-center">
            <p className="text-xs text-arena-fg-muted">
              {query.trim()
                ? `No channels matching "${query.trim()}"`
                : "No other channels yet."}
            </p>
          </div>
        ) : (
          filteredChannels.map((channel, idx) => {
            const isConnected = connectedIds.has(channel.id);
            const isHighlighted = idx === activeIndex;
            const isBusy = pendingId === channel.id;

            return (
              <button
                key={channel.id}
                type="button"
                role="option"
                aria-selected={isConnected}
                disabled={isBusy}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => void toggleConnection(channel)}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2.5 px-3 py-2 text-left text-xs transition-colors",
                  isHighlighted ? "bg-arena-surface" : "bg-transparent",
                  isBusy && "opacity-60"
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {/* Multi-select checkbox */}
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[2px] border transition-colors",
                      isConnected
                        ? "border-arena-fg bg-arena-fg text-arena-bg"
                        : "border-arena-border-strong bg-transparent text-transparent"
                    )}
                  >
                    <Check className="h-2.5 w-2.5" />
                  </span>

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
                </span>

                <span className="arena-mono-axis shrink-0 text-[11px] text-arena-fg-subtle">
                  {channel.blockCount}
                </span>
              </button>
            );
          })
        )}
      </div>

      {query.trim().length > 0 && (
        <div className={cn("border-t p-2", dividerBorderClass)}>
          <button
            type="button"
            disabled={creatingChannel}
            onClick={() => void handleCreateAndConnect()}
            className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[2px] border border-arena-border bg-arena-surface px-2.5 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="truncate">
              {creatingChannel
                ? "Creating..."
                : `Create "${query.trim()}" & connect`}
            </span>
          </button>
        </div>
      )}

      <div
        className={cn(
          "flex items-center justify-between border-t px-3 py-1.5 text-[11px] text-arena-fg-subtle",
          dividerBorderClass
        )}
      >
        <span>↑↓ navigate · Enter toggle</span>
        <span>Esc close</span>
      </div>
    </>
  );

  const rendered = (
    <AnimatePresence>
      {open &&
        (surface === "matte" ? (
          <motion.div
            key="connect-popover-matte"
            ref={containerRef}
            role="dialog"
            aria-label={dialogAriaLabel}
            variants={glassPopoverVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            onKeyDown={handleKeyDown}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "z-50 w-72 max-w-full box-border overflow-hidden rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg",
              className
            )}
          >
            {popoverBody}
          </motion.div>
        ) : (
          <LiquidGlassSurface
            key="connect-popover"
            ref={containerRef}
            variant="popover"
            role="dialog"
            aria-label={dialogAriaLabel}
            variants={glassPopoverVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            onKeyDown={handleKeyDown}
            onClick={(e) => e.stopPropagation()}
            style={
              usePortal
                ? {
                    top: clampedPos ? clampedPos.top : -9999,
                    left: clampedPos ? clampedPos.left : -9999,
                    maxWidth: clampedPos ? clampedPos.maxWidth : undefined,
                    visibility: clampedPos ? "visible" : "hidden",
                  }
                : undefined
            }
            className={cn(
              usePortal ? "fixed z-[55]" : "z-50",
              "w-72 max-w-full box-border overflow-hidden rounded-xl text-left",
              className
            )}
          >
            {popoverBody}
          </LiquidGlassSurface>
        ))}
    </AnimatePresence>
  );

  if (usePortal) {
    return createPortal(rendered, document.body);
  }

  return rendered;
}
