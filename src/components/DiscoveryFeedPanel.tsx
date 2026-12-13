"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, Plus, RefreshCw, Shuffle, X } from "lucide-react";
import { ArenaConnectModal } from "@/components/ArenaConnectModal";
import { useAuth } from "@/components/AuthProvider";
import { BlockLightbox } from "@/components/BlockLightbox";
import { generateDiscoverySeed } from "@/lib/feed-ranker";
import { toMediaUrl } from "@/lib/media-url";
import type {
  ChannelSummary,
  DiscoveryFeedItem,
  DiscoveryFeedResponse,
  DiscoveryLoadMoreResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";

export interface DiscoveryFeedPanelProps {
  channels: ChannelSummary[];
  onVaultUpdated?: () => void;
  onChannelCreated?: (channel: ChannelSummary) => void;
}

function formatAge(iso: string): string {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}mo`;
  return `${Math.floor(diffMonth / 12)}y`;
}

function sourceShortLabel(source: DiscoveryFeedItem["source"]): string {
  switch (source) {
    case "local_vault":
      return "Archive";
    case "arena_view_cache":
      return "Are.na";
    case "miniflux_rss":
      return "RSS";
    case "local_folder":
      return "Folder";
  }
}

interface PromotePopoverProps {
  item: DiscoveryFeedItem;
  channels: ChannelSummary[];
  onClose: () => void;
  onPromoted: (result: {
    localBlockId: string;
    channelTitle: string;
    channelSlug: string;
    ownerUsername: string;
  }) => void;
  onChannelCreated?: (channel: ChannelSummary) => void;
}

function DiscoveryPromotePopover({
  item,
  channels,
  onClose,
  onPromoted,
  onChannelCreated,
}: PromotePopoverProps) {
  const [query, setQuery] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [busyChannelId, setBusyChannelId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filteredChannels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return channels.slice(0, 12);
    return channels
      .filter(
        (c) =>
          c.title.toLowerCase().includes(q) || c.slug.toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [channels, query]);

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

  return (
    <div
      role="dialog"
      aria-label="Connect item to channel"
      className="absolute inset-x-2 bottom-2 z-30 border border-arena-border-strong bg-arena-bg p-3 shadow-sm"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-arena-fg">
          Connect to channel
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="cursor-pointer text-arena-fg-muted hover:text-arena-fg"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Filter channels..."
        aria-label="Filter channels"
        className="mb-2 w-full border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
      />

      <div className="max-h-36 divide-y divide-arena-border overflow-y-auto">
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
              className="flex w-full cursor-pointer items-center justify-between gap-2 px-1.5 py-1.5 text-left text-xs text-arena-fg transition-colors hover:bg-arena-surface disabled:opacity-50"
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
        className="mt-2 flex items-center gap-1.5 border-t border-arena-border pt-2"
      >
        <input
          type="text"
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          placeholder="New channel..."
          aria-label="New channel name"
          className="min-w-0 flex-1 border border-arena-border bg-arena-bg px-2 py-1 text-[11px] text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
        />
        <button
          type="submit"
          disabled={!newTitle.trim() || creating || busyChannelId !== null}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 border border-arena-fg bg-arena-fg px-2 py-1 text-[11px] font-medium text-arena-bg disabled:opacity-40"
        >
          <Plus className="h-3 w-3" aria-hidden="true" />
          <span>{creating ? "..." : "Add"}</span>
        </button>
      </form>

      {error && (
        <p role="alert" className="mt-1.5 text-[11px] text-arena-private-fg">
          {error}
        </p>
      )}
    </div>
  );
}

export function DiscoveryFeedPanel({
  channels,
  onVaultUpdated,
  onChannelCreated,
}: DiscoveryFeedPanelProps) {
  const { authenticated, arenaConnection, promptSignIn } = useAuth();

  const [seed, setSeed] = useState<number>(() => generateDiscoverySeed());
  const [reloadTick, setReloadTick] = useState(0);
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null);

  const [items, setItems] = useState<DiscoveryFeedItem[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [totalPool, setTotalPool] = useState(0);

  const [loadingMore, setLoadingMore] = useState(false);
  const [arenaLoading, setArenaLoading] = useState(false);
  const [arenaNextCursor, setArenaNextCursor] = useState<string | null>(null);
  const [arenaHasMore, setArenaHasMore] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [openPromoteId, setOpenPromoteId] = useState<string | null>(null);
  const [promotedMap, setPromotedMap] = useState<
    Record<string, { localBlockId: string; channelTitle?: string }>
  >({});
  const [activeLightboxIndex, setActiveLightboxIndex] = useState<number | null>(
    null
  );
  const [connectModalOpen, setConnectModalOpen] = useState(false);

  const sentinelRef = useRef<HTMLDivElement>(null);
  const arenaConnected = Boolean(authenticated && arenaConnection?.connected);
  const requestKey = `${seed}|${reloadTick}`;
  const loading = loadedRequestKey !== requestKey;

  useEffect(() => {
    let cancelled = false;
    const currentKey = `${seed}|${reloadTick}`;

    fetch(
      `/api/feed/discovery?seed=${encodeURIComponent(String(seed))}&limit=24`,
      { cache: "no-store" }
    )
      .then(async (res) => {
        const data = (await res.json()) as DiscoveryFeedResponse & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error ?? "Unable to load Discovery.");
          return;
        }
        setError(null);
        setItems(data.items ?? []);
        setNextCursor(data.nextCursor ?? null);
        setHasMore(Boolean(data.hasMore));
        setTotalPool(data.totalPoolCount ?? 0);
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to reach Discovery feed.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedRequestKey(currentKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [seed, reloadTick]);

  const loadNextPage = useCallback(async () => {
    if (loading || loadingMore || !hasMore || nextCursor === null) return;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        seed: String(seed),
        cursor: String(nextCursor),
        limit: "24",
      });
      const res = await fetch(`/api/feed/discovery?${params.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json()) as DiscoveryFeedResponse & {
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Unable to load more items.");
        return;
      }
      setItems((prev) => {
        const seen = new Set(prev.map((entry) => entry.id));
        const merged = [...prev];
        for (const entry of data.items ?? []) {
          if (!seen.has(entry.id)) {
            seen.add(entry.id);
            merged.push(entry);
          }
        }
        return merged;
      });
      setNextCursor(data.nextCursor ?? null);
      setHasMore(Boolean(data.hasMore));
      setTotalPool(data.totalPoolCount ?? 0);
    } catch {
      setError("Network error while loading next page.");
    } finally {
      setLoadingMore(false);
    }
  }, [hasMore, loading, loadingMore, nextCursor, seed]);

  const handleLoadMoreFromArena = useCallback(async () => {
    if (!authenticated) {
      promptSignIn("load items from Are.na");
      return;
    }
    if (arenaLoading) return;
    setArenaLoading(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/feed/discovery/load-more", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "feed",
          nextCursor: arenaNextCursor,
          seed,
        }),
      });
      const data = (await res.json()) as DiscoveryLoadMoreResponse & {
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Could not fetch Are.na items.");
        return;
      }
      setArenaNextCursor(data.nextArenaCursor ?? null);
      setArenaHasMore(Boolean(data.hasMoreArena));
      if (data.notice) {
        setNotice(data.notice);
      } else if (data.cachedCount > 0) {
        setNotice(
          `Added ${data.cachedCount} ${data.cachedCount === 1 ? "item" : "items"} from Are.na.`
        );
      } else {
        setNotice("No additional new Are.na items on this page.");
      }
      if (data.cachedCount > 0) {
        setReloadTick((t) => t + 1);
      }
    } catch {
      setError("Network error while fetching Are.na feed.");
    } finally {
      setArenaLoading(false);
    }
  }, [arenaLoading, arenaNextCursor, authenticated, promptSignIn, seed]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || loading || loadingMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadNextPage();
        }
      },
      { rootMargin: "320px" }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore, loadNextPage]);

  const handleShuffle = () => {
    setOpenPromoteId(null);
    setNotice(null);
    setActiveLightboxIndex(null);
    setSeed(generateDiscoverySeed());
  };

  const activeItem =
    activeLightboxIndex !== null &&
    activeLightboxIndex >= 0 &&
    activeLightboxIndex < items.length
      ? items[activeLightboxIndex]
      : null;

  const activeLocalBlockId = activeItem
    ? activeItem.localBlockId ?? promotedMap[activeItem.id]?.localBlockId ?? null
    : null;

  return (
    <div className="space-y-6 pt-5">
      {/* Quiet Archival Utility Hairline */}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-arena-border pb-3 text-xs text-arena-fg-muted">
        <span className="arena-mono-axis tabular-nums">
          {loading ? "Loading..." : `${totalPool} ${totalPool === 1 ? "item" : "items"}`}
        </span>

        <div className="flex flex-wrap items-center gap-4">
          <button
            type="button"
            onClick={handleShuffle}
            className="inline-flex cursor-pointer items-center gap-1.5 text-arena-fg-secondary transition-colors hover:text-arena-fg"
          >
            <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Shuffle</span>
          </button>

          {arenaConnected ? (
            arenaHasMore && (
              <button
                type="button"
                disabled={arenaLoading}
                onClick={() => void handleLoadMoreFromArena()}
                className="inline-flex cursor-pointer items-center gap-1.5 text-arena-fg-secondary transition-colors hover:text-arena-fg disabled:opacity-50"
              >
                <RefreshCw
                  className={cn("h-3.5 w-3.5", arenaLoading && "animate-spin")}
                  aria-hidden="true"
                />
                <span>{arenaLoading ? "Loading Are.na..." : "Load more"}</span>
              </button>
            )
          ) : (
            <button
              type="button"
              onClick={() => setConnectModalOpen(true)}
              className="cursor-pointer font-medium text-arena-fg underline underline-offset-4 transition-opacity hover:opacity-75"
            >
              Connect Are.na
            </button>
          )}

          <Link
            href="/settings/sync#discovery-cache"
            className="text-arena-fg-muted transition-colors hover:text-arena-fg"
          >
            Settings
          </Link>
        </div>
      </div>

      {notice && (
        <p className="text-xs text-arena-open-fg">{notice}</p>
      )}

      {error && (
        <p role="alert" className="text-xs text-arena-private-fg">
          {error}
        </p>
      )}

      {loading ? (
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 sm:gap-6 md:grid-cols-4 lg:grid-cols-5">
          {Array.from({ length: 10 }).map((_, idx) => (
            <div
              key={idx}
              className="aspect-square animate-pulse bg-arena-surface"
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="py-20 text-center">
          <p className="text-sm text-arena-fg">Nothing in Discovery yet.</p>
          <p className="mt-1 text-xs text-arena-fg-muted">
            Add blocks locally or connect your Are.na token to browse live feeds.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-4 text-xs">
            {arenaConnected ? (
              <button
                type="button"
                disabled={arenaLoading}
                onClick={() => void handleLoadMoreFromArena()}
                className="cursor-pointer border border-arena-fg bg-arena-fg px-4 py-2 font-medium text-arena-bg"
              >
                {arenaLoading ? "Loading..." : "Load Are.na Feed"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConnectModalOpen(true)}
                className="cursor-pointer border border-arena-fg bg-arena-fg px-4 py-2 font-medium text-arena-bg"
              >
                Connect Are.na
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 sm:gap-6 md:grid-cols-4 lg:grid-cols-5">
            {items.map((item, idx) => {
              const promoted = promotedMap[item.id];
              const effectiveLocalBlockId =
                item.localBlockId ?? promoted?.localBlockId ?? null;
              const isLocalVault = effectiveLocalBlockId !== null;
              const previewSrc = item.thumbPath
                ? toMediaUrl(item.thumbPath)
                : item.remoteThumbUrl;
              const excerpt = item.descriptionMd || item.contentMd;
              const isPromoteOpen = openPromoteId === item.id;
              const age = formatAge(item.publishedAt);
              const metaParts = [
                item.authorName || (item.authorSlug ? `@${item.authorSlug}` : null),
                !isLocalVault ? sourceShortLabel(item.source) : null,
                age || null,
              ].filter(Boolean);

              return (
                <article
                  key={item.id}
                  className="group relative flex min-w-0 flex-col"
                >
                  {/* 1:1 Archival Square Tile — borderless for images, crisp 1px frame for text/notes */}
                  <div
                    className={cn(
                      "relative aspect-square w-full overflow-hidden transition-colors",
                      previewSrc
                        ? "bg-arena-surface/40"
                        : "border border-arena-border bg-arena-bg group-hover:border-arena-border-strong"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setOpenPromoteId(null);
                        setActiveLightboxIndex(idx);
                      }}
                      aria-label={item.title || `Inspect ${item.type}`}
                      className="flex h-full w-full cursor-pointer items-center justify-center text-left focus:outline-none focus-visible:ring-1 focus-visible:ring-arena-focus"
                    >
                      {previewSrc ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={previewSrc}
                          alt={item.title || "Block preview"}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover transition-opacity duration-200 group-hover:opacity-95"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col justify-between p-4">
                          <p className="line-clamp-6 text-xs leading-relaxed text-arena-fg">
                            {excerpt || item.title || "Untitled"}
                          </p>
                          <span className="truncate text-[10px] text-arena-fg-subtle">
                            {item.type}
                          </span>
                        </div>
                      )}
                    </button>

                    {/* Quiet hover-only Connect action for ephemeral items */}
                    {!isLocalVault && item.discoveryItemId && !isPromoteOpen && (
                      <div className="pointer-events-none absolute inset-x-2.5 bottom-2.5 flex justify-end opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!authenticated) {
                              promptSignIn("connect items to a channel");
                              return;
                            }
                            setOpenPromoteId(item.id);
                          }}
                          className="pointer-events-auto cursor-pointer border border-arena-fg bg-arena-fg px-2.5 py-1 text-[11px] font-medium text-arena-bg transition-opacity hover:opacity-90"
                        >
                          Connect &rarr;
                        </button>
                      </div>
                    )}

                    {promoted?.channelTitle && !isPromoteOpen && (
                      <div className="pointer-events-none absolute right-2.5 bottom-2.5 opacity-0 transition-opacity group-hover:opacity-100">
                        <span className="inline-flex items-center gap-1 border border-arena-border bg-arena-bg/95 px-2 py-0.5 text-[10px] text-arena-open-fg">
                          <Check className="h-2.5 w-2.5" aria-hidden="true" />
                          <span className="max-w-[100px] truncate">
                            {promoted.channelTitle}
                          </span>
                        </span>
                      </div>
                    )}

                    {isPromoteOpen && item.discoveryItemId && (
                      <DiscoveryPromotePopover
                        item={item}
                        channels={channels}
                        onClose={() => setOpenPromoteId(null)}
                        onChannelCreated={onChannelCreated}
                        onPromoted={(res) => {
                          setPromotedMap((prev) => ({
                            ...prev,
                            [item.id]: {
                              localBlockId: res.localBlockId,
                              channelTitle: res.channelTitle,
                            },
                          }));
                          setOpenPromoteId(null);
                          setNotice(`Connected to “${res.channelTitle}”.`);
                          onVaultUpdated?.();
                        }}
                      />
                    )}
                  </div>

                  {/* Quiet single-tier archival caption */}
                  <div className="mt-2 space-y-0.5">
                    <p className="truncate text-xs text-arena-fg">
                      {item.title ||
                        (item.type === "Text" ? "Text note" : "Untitled")}
                    </p>
                    {metaParts.length > 0 && (
                      <p className="truncate text-[11px] text-arena-fg-subtle">
                        {metaParts.join(" · ")}
                      </p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          {/* Minimal Scroll Sentinel */}
          <div
            ref={sentinelRef}
            className="flex flex-wrap items-center justify-center gap-5 border-t border-arena-border pt-6 pb-4 text-xs text-arena-fg-muted"
          >
            {loadingMore ? (
              <span>Loading more...</span>
            ) : hasMore && nextCursor ? (
              <button
                type="button"
                onClick={() => void loadNextPage()}
                className="cursor-pointer text-arena-fg hover:underline"
              >
                Load more
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleShuffle}
                  className="cursor-pointer text-arena-fg-secondary hover:text-arena-fg hover:underline"
                >
                  Shuffle again
                </button>
                {arenaConnected && arenaHasMore && (
                  <button
                    type="button"
                    disabled={arenaLoading}
                    onClick={() => void handleLoadMoreFromArena()}
                    className="cursor-pointer font-medium text-arena-fg hover:underline disabled:opacity-50"
                  >
                    {arenaLoading ? "Loading Are.na..." : "Load next Are.na page"}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}

      {/* Full-Viewport Edge-to-Edge Are.na Block Lightbox for ALL Discovery Tiles */}
      {activeItem && (
        <BlockLightbox
          blockId={activeLocalBlockId}
          discoveryItem={activeLocalBlockId ? null : activeItem}
          mode="modal"
          onClose={() => setActiveLightboxIndex(null)}
          onPrev={
            activeLightboxIndex !== null && activeLightboxIndex > 0
              ? () => setActiveLightboxIndex((i) => (i !== null && i > 0 ? i - 1 : i))
              : undefined
          }
          onNext={
            activeLightboxIndex !== null && activeLightboxIndex < items.length - 1
              ? () =>
                  setActiveLightboxIndex((i) =>
                    i !== null && i < items.length - 1 ? i + 1 : i
                  )
              : undefined
          }
          onBlockChanged={() => {
            onVaultUpdated?.();
          }}
          onDiscoveryPromoted={(newBlockId) => {
            setPromotedMap((prev) => ({
              ...prev,
              [activeItem.id]: { localBlockId: newBlockId },
            }));
            onVaultUpdated?.();
          }}
        />
      )}

      <ArenaConnectModal
        open={connectModalOpen}
        onClose={() => setConnectModalOpen(false)}
        onSynced={() => {
          setReloadTick((t) => t + 1);
          onVaultUpdated?.();
        }}
      />
    </div>
  );
}
