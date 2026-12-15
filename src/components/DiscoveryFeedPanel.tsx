"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, CheckCircle2, Plus, RefreshCw, X } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { BlockLightbox } from "@/components/BlockLightbox";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { PaginationBar } from "@/components/PaginationBar";
import { seedBlockPreviews } from "@/lib/block-cache";
import { generateDiscoverySeed } from "@/lib/feed-ranker";
import { toMediaUrl } from "@/lib/media-url";
import {
  buildCanonicalBlockId,
  buildUrlWithParams,
  DEFAULT_GRID_PAGE_SIZE,
  paginateItems,
  parsePageParam,
} from "@/lib/pagination";
import {
  channelRouteKey,
  createRoutePrefetchHandlers,
} from "@/lib/route-cache";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  BlockSummary,
  ChannelSummary,
  DiscoveryFeedItem,
  DiscoveryFeedResponse,
  DiscoveryLoadMoreResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const ArenaConnectModal = dynamic(
  () =>
    import("@/components/ArenaConnectModal").then((m) => m.ArenaConnectModal),
  { ssr: false }
);

export type ExploreViewFilter = "all" | "channels" | "blocks";
export type ExploreSortMode = "recent" | "random";

export interface DiscoveryFeedPanelProps {
  channels: ChannelSummary[];
  initialView?: ExploreViewFilter;
  onVaultUpdated?: () => void;
  onChannelCreated?: (channel: ChannelSummary) => void;
}

const VISIBILITY_BORDER: Record<ChannelVisibility, string> = {
  open: "border-arena-open-border",
  closed: "border-arena-border-strong",
  private: "border-arena-private-border",
};

const VISIBILITY_TITLE: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg",
  closed: "text-arena-fg",
  private: "text-arena-private-fg",
};

function formatRelativeVerbose(iso: string): string {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "less than a minute ago";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return diffMin === 1 ? "1 minute ago" : `${diffMin} minutes ago`;
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return diffHr === 1 ? "about 1 hour ago" : `about ${diffHr} hours ago`;
  }
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) {
    return diffDay === 1 ? "1 day ago" : `${diffDay} days ago`;
  }
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) {
    return diffMonth === 1 ? "about 1 month ago" : `${diffMonth} months ago`;
  }
  const diffYear = Math.floor(diffMonth / 12);
  return diffYear === 1 ? "about 1 year ago" : `over ${diffYear} years ago`;
}

function deterministicShuffle<T>(list: T[], seed: number): T[] {
  const copy = [...list];
  let s = (seed >>> 0) || 1;
  const nextRand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

type ExploreGridEntry =
  | {
      kind: "channel";
      key: string;
      timestampMs: number;
      channel: ChannelSummary;
    }
  | {
      kind: "block";
      key: string;
      timestampMs: number;
      item: DiscoveryFeedItem;
    };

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

  const ownChannels = useMemo(
    () => channels.filter((c) => c.isOwnChannel !== false),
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

  return (
    <div
      role="dialog"
      aria-label="Connect item to channel"
      className="absolute inset-x-2 bottom-2 z-30 rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg p-3 shadow-[var(--arena-shadow-1)]"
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
        className="mb-2 w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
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
          className="min-w-0 flex-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2 py-1 text-[11px] text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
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
        <p role="alert" className="mt-1.5 text-[11px] text-arena-private-fg">
          {error}
        </p>
      )}
    </div>
  );
}

const VIEW_OPTIONS: ReadonlyArray<{ id: ExploreViewFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "channels", label: "Channels" },
  { id: "blocks", label: "Blocks" },
];

const SORT_OPTIONS: ReadonlyArray<{ id: ExploreSortMode; label: string }> = [
  { id: "recent", label: "Recently updated" },
  { id: "random", label: "Random" },
];

export function DiscoveryFeedPanel({
  channels,
  initialView = "all",
  onVaultUpdated,
  onChannelCreated,
}: DiscoveryFeedPanelProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const { authenticated, arenaConnection, promptSignIn } = useAuth();

  const rawView = searchParams.get("view");
  const viewFilter: ExploreViewFilter =
    rawView === "all" || rawView === "channels" || rawView === "blocks"
      ? rawView
      : initialView;
  const rawSort = searchParams.get("sort");
  const sortMode: ExploreSortMode = rawSort === "random" ? "random" : "recent";
  const includeMyBlocks = searchParams.get("mine") === "1";
  const currentPage = parsePageParam(searchParams.get("page"));
  const baseTabParam = searchParams.get("tab");
  const baseModeParam = searchParams.get("mode");

  const [seed, setSeed] = useState<number>(() => generateDiscoverySeed());
  const [reloadTick, setReloadTick] = useState(0);
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null);

  const buildExploreHref = useCallback(
    (overrides: {
      view?: ExploreViewFilter;
      sort?: ExploreSortMode;
      mine?: boolean;
      page?: number;
    }) => {
      const nextView = overrides.view ?? viewFilter;
      const nextSort = overrides.sort ?? sortMode;
      const nextMine = overrides.mine ?? includeMyBlocks;
      const nextPage = overrides.page ?? currentPage;
      const isChannelsRoot = baseTabParam === "channels";
      return buildUrlWithParams("/", {
        tab: isChannelsRoot ? "channels" : undefined,
        mode: isChannelsRoot ? undefined : baseModeParam || "discovery",
        view: nextView !== initialView ? nextView : undefined,
        sort: nextSort !== "recent" ? nextSort : undefined,
        mine: nextMine ? "1" : undefined,
        page: nextPage > 1 ? String(nextPage) : undefined,
      });
    },
    [
      baseModeParam,
      baseTabParam,
      currentPage,
      includeMyBlocks,
      initialView,
      sortMode,
      viewFilter,
    ]
  );

  const navigateExplore = useCallback(
    (overrides: {
      view?: ExploreViewFilter;
      sort?: ExploreSortMode;
      mine?: boolean;
      page?: number;
    }) => {
      router.push(buildExploreHref(overrides), { scroll: false });
    },
    [buildExploreHref, router]
  );

  const [items, setItems] = useState<DiscoveryFeedItem[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);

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
  const discoveryScope = includeMyBlocks ? "all" : "network";
  const requestKey = `${seed}|${discoveryScope}|${reloadTick}`;
  const loading = loadedRequestKey !== requestKey;

  useEffect(() => {
    let cancelled = false;
    const currentKey = `${seed}|${discoveryScope}|${reloadTick}`;

    fetch(
      `/api/feed/discovery?seed=${encodeURIComponent(String(seed))}&limit=24&scope=${encodeURIComponent(discoveryScope)}`,
      { cache: "no-store" }
    )
      .then(async (res) => {
        const data = (await res.json()) as DiscoveryFeedResponse & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error ?? "Unable to load Explore.");
          return;
        }
        setError(null);
        const nextItems = data.items ?? [];
        setItems(nextItems);
        setNextCursor(data.nextCursor ?? null);
        setHasMore(Boolean(data.hasMore));
        // Seed local vault previews so clicking any local block in Explore opens in 0ms
        const seedable: BlockSummary[] = [];
        for (const entry of nextItems) {
          if (!entry.localBlockId) continue;
          seedable.push({
            id: entry.localBlockId,
            authorId: entry.authorSlug || "local",
            type: entry.type,
            title: entry.title,
            descriptionMd: entry.descriptionMd,
            contentMd: entry.contentMd,
            sourceUrl: entry.sourceUrl,
            embedHtml: null,
            localFilePath: entry.thumbPath,
            thumbFilePath: entry.thumbPath,
            mimeType: null,
            fileSizeBytes: null,
            width: null,
            height: null,
            linkedChannelId: null,
            linkedChannel: null,
            altText: entry.title,
            origin:
              entry.source === "local_vault" ? "local" : "arena_bridged",
            arenaBlockId: entry.arenaBlockId,
            authorUsername: entry.authorSlug || "local",
            authorFullName: entry.authorName,
            ownership:
              entry.source === "local_vault" ? "mine" : "external_arena",
            connectionCount: entry.connectionsCount,
            commentCount: 0,
            createdAt: entry.publishedAt,
            updatedAt: entry.publishedAt,
          });
        }
        if (seedable.length > 0) {
          seedBlockPreviews(seedable);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to reach Explore feed.");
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
  }, [seed, discoveryScope, reloadTick]);

  const loadNextPage = useCallback(async () => {
    if (
      viewFilter === "channels" ||
      loading ||
      loadingMore ||
      !hasMore ||
      nextCursor === null
    ) {
      return;
    }
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        seed: String(seed),
        cursor: String(nextCursor),
        limit: "24",
        scope: discoveryScope,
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
    } catch {
      setError("Network error while loading next page.");
    } finally {
      setLoadingMore(false);
    }
  }, [discoveryScope, hasMore, loading, loadingMore, nextCursor, seed, viewFilter]);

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
    if (
      !node ||
      viewFilter === "channels" ||
      !hasMore ||
      loading ||
      loadingMore
    ) {
      return;
    }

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
  }, [hasMore, loading, loadingMore, loadNextPage, viewFilter]);

  const handleSelectSort = (nextSort: ExploreSortMode) => {
    setOpenPromoteId(null);
    setNotice(null);
    setActiveLightboxIndex(null);
    if (nextSort === "random") {
      setSeed(generateDiscoverySeed());
    }
    navigateExplore({ sort: nextSort, page: 1 });
  };

  const handleSelectView = (nextView: ExploreViewFilter) => {
    setOpenPromoteId(null);
    setActiveLightboxIndex(null);
    navigateExplore({ view: nextView, page: 1 });
  };

  const handleToggleIncludeMyBlocks = (nextMine: boolean) => {
    setOpenPromoteId(null);
    setActiveLightboxIndex(null);
    navigateExplore({ mine: nextMine, page: 1 });
  };

  const scopedChannels = useMemo(
    () =>
      includeMyBlocks
        ? channels
        : channels.filter((c) => c.isOwnChannel === false),
    [channels, includeMyBlocks]
  );

  // Combine channels & blocks according to View and Sort filters
  const exploreEntries = useMemo<ExploreGridEntry[]>(() => {
    const combined: ExploreGridEntry[] = [];

    if (viewFilter === "all" || viewFilter === "channels") {
      for (const channel of scopedChannels) {
        const ts = new Date(channel.updatedAt || channel.createdAt).getTime();
        combined.push({
          kind: "channel",
          key: `ch:${channel.id}`,
          timestampMs: Number.isNaN(ts) ? 0 : ts,
          channel,
        });
      }
    }

    if (viewFilter === "all" || viewFilter === "blocks") {
      for (const item of items) {
        const ts = new Date(item.publishedAt).getTime();
        combined.push({
          kind: "block",
          key: `bl:${item.id}`,
          timestampMs: Number.isNaN(ts) ? 0 : ts,
          item,
        });
      }
    }

    if (sortMode === "random") {
      return deterministicShuffle(combined, seed);
    }

    return [...combined].sort((a, b) => b.timestampMs - a.timestampMs);
  }, [scopedChannels, items, seed, sortMode, viewFilter]);

  // Page-enumerated slice of Explore entries (URL-synced via ?page=N)
  const paginatedExplore = useMemo(
    () => paginateItems(exploreEntries, currentPage, DEFAULT_GRID_PAGE_SIZE),
    [currentPage, exploreEntries]
  );

  // Flat list of block items on the active page in visual grid order for Lightbox prev/next stepping
  const visibleBlockItems = useMemo<DiscoveryFeedItem[]>(
    () =>
      paginatedExplore.items
        .filter(
          (entry): entry is Extract<ExploreGridEntry, { kind: "block" }> =>
            entry.kind === "block"
        )
        .map((entry) => entry.item),
    [paginatedExplore.items]
  );

  const blockIndexById = useMemo(() => {
    const map = new Map<string, number>();
    visibleBlockItems.forEach((item, index) => {
      map.set(item.id, index);
    });
    return map;
  }, [visibleBlockItems]);

  const openExploreBlock = useCallback(
    (item: DiscoveryFeedItem, blockIdx: number) => {
      setOpenPromoteId(null);
      const effectiveLocalId =
        item.localBlockId ?? promotedMap[item.id]?.localBlockId ?? null;
      if (effectiveLocalId) {
        const localSiblings = visibleBlockItems
          .map((b) => b.localBlockId ?? promotedMap[b.id]?.localBlockId ?? null)
          .filter((id): id is string => Boolean(id));
        const seedSummary: BlockSummary = {
          id: effectiveLocalId,
          authorId: item.authorSlug || "local",
          type: item.type,
          title: item.title,
          descriptionMd: item.descriptionMd,
          contentMd: item.contentMd,
          sourceUrl: item.sourceUrl,
          embedHtml: null,
          localFilePath: item.thumbPath || item.remoteThumbUrl,
          thumbFilePath: item.thumbPath || item.remoteThumbUrl,
          mimeType: null,
          fileSizeBytes: null,
          width: null,
          height: null,
          linkedChannelId: null,
          linkedChannel: null,
          altText: item.title,
          origin: item.source === "local_vault" ? "local" : "arena_bridged",
          arenaBlockId: item.arenaBlockId,
          authorUsername: item.authorSlug || "local",
          authorFullName: item.authorName,
          ownership:
            item.source === "local_vault" ? "mine" : "external_arena",
          connectionCount: item.connectionsCount,
          commentCount: 0,
          createdAt: item.publishedAt,
          updatedAt: item.publishedAt,
        };
        openBlockModal(
          effectiveLocalId,
          localSiblings.length > 0 ? localSiblings : [effectiveLocalId],
          onVaultUpdated,
          seedSummary
        );
        return;
      }

      setActiveLightboxIndex(blockIdx);
      const canonicalId = buildCanonicalBlockId({
        localBlockId: null,
        arenaBlockId: item.arenaBlockId,
      });
      if (canonicalId && typeof window !== "undefined") {
        window.history.pushState(
          { locAlExploreLightbox: true, blockId: canonicalId },
          "",
          `/block/${encodeURIComponent(canonicalId)}`
        );
      }
    },
    [onVaultUpdated, openBlockModal, promotedMap, visibleBlockItems]
  );

  const stepExploreLightbox = useCallback(
    (nextIdx: number) => {
      if (nextIdx < 0 || nextIdx >= visibleBlockItems.length) return;
      setActiveLightboxIndex(nextIdx);
      const nextItem = visibleBlockItems[nextIdx];
      const canonicalId = nextItem
        ? buildCanonicalBlockId({
            localBlockId:
              nextItem.localBlockId ??
              promotedMap[nextItem.id]?.localBlockId ??
              null,
            arenaBlockId: nextItem.arenaBlockId,
          })
        : null;
      if (canonicalId && typeof window !== "undefined") {
        window.history.replaceState(
          { locAlExploreLightbox: true, blockId: canonicalId },
          "",
          `/block/${encodeURIComponent(canonicalId)}`
        );
      }
    },
    [promotedMap, visibleBlockItems]
  );

  const closeExploreLightbox = useCallback(() => {
    setActiveLightboxIndex(null);
    if (
      typeof window !== "undefined" &&
      (window.history.state as { locAlExploreLightbox?: boolean } | null)
        ?.locAlExploreLightbox
    ) {
      window.history.back();
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = (event: PopStateEvent) => {
      const state = event.state as { locAlExploreLightbox?: boolean } | null;
      if (!state?.locAlExploreLightbox) {
        setActiveLightboxIndex(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const activeItem =
    activeLightboxIndex !== null &&
    activeLightboxIndex >= 0 &&
    activeLightboxIndex < visibleBlockItems.length
      ? visibleBlockItems[activeLightboxIndex]
      : null;

  const activeLocalBlockId = activeItem
    ? activeItem.localBlockId ?? promotedMap[activeItem.id]?.localBlockId ?? null
    : null;

  const isGridLoading = loading && viewFilter !== "channels" && channels.length === 0;

  return (
    <div className="space-y-8 px-[65px] py-[35px] max-[520px]:p-[15px] min-[521px]:space-y-10">
      {/* Responsive Are.na Filter Bar: Desktop vertical rails (>= 521px) vs. Mobile stacked check-circle buttons (<= 520px) */}
      <section aria-label="Explore filters">
        {/* Desktop Vertical Filter Columns (>= 521px) */}
        <div className="hidden min-[521px]:flex min-[521px]:items-start min-[521px]:justify-between min-[521px]:gap-6">
          <div className="grid grid-cols-[minmax(160px,220px)_minmax(160px,220px)] gap-6">
            {/* View Filter Column */}
            <div>
              <p className="border-b border-arena-border pb-1.5 text-xs text-arena-fg-muted">
                View
              </p>
              <div
                role="radiogroup"
                aria-label="Filter Explore view"
                className="mt-2.5 flex flex-col gap-1 border-l-2 border-arena-border pl-3"
              >
                {VIEW_OPTIONS.map((option) => {
                  const active = viewFilter === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => handleSelectView(option.id)}
                      className={cn(
                        "relative flex w-full cursor-pointer items-center text-left text-xs leading-6 transition-colors",
                        active
                          ? "font-semibold text-arena-fg"
                          : "text-arena-fg-muted hover:text-arena-fg"
                      )}
                    >
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute -left-[15.5px] h-1.5 w-1.5 rounded-full bg-arena-fg-muted"
                        />
                      )}
                      <span>{option.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Sort Filter Column */}
            <div>
              <p className="border-b border-arena-border pb-1.5 text-xs text-arena-fg-muted">
                Sort
              </p>
              <div
                role="radiogroup"
                aria-label="Sort Explore items"
                className="mt-2.5 flex flex-col gap-1 border-l-2 border-arena-border pl-3"
              >
                {SORT_OPTIONS.map((option) => {
                  const active = sortMode === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => handleSelectSort(option.id)}
                      className={cn(
                        "relative flex w-full cursor-pointer items-center text-left text-xs leading-6 transition-colors",
                        active
                          ? "font-semibold text-arena-fg"
                          : "text-arena-fg-muted hover:text-arena-fg"
                      )}
                    >
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute -left-[15.5px] h-1.5 w-1.5 rounded-full bg-arena-fg-muted"
                        />
                      )}
                      <span>{option.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Quiet Right-Aligned Secondary Controls */}
          <div className="flex shrink-0 flex-wrap items-center gap-4 pt-0.5 text-xs text-arena-fg-muted">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-arena-fg-secondary transition-colors hover:text-arena-fg">
              <input
                type="checkbox"
                checked={includeMyBlocks}
                onChange={(e) => handleToggleIncludeMyBlocks(e.target.checked)}
                className="h-3.5 w-3.5 cursor-pointer accent-black"
              />
              <span>Include my blocks</span>
            </label>
            {arenaConnected ? (
              arenaHasMore && (
                <button
                  type="button"
                  disabled={arenaLoading}
                  onClick={() => void handleLoadMoreFromArena()}
                  className="inline-flex cursor-pointer items-center gap-1.5 text-arena-fg-secondary transition-colors hover:text-arena-fg disabled:opacity-50"
                >
                  <RefreshCw
                    className={cn("h-3 w-3", arenaLoading && "animate-spin")}
                    aria-hidden="true"
                  />
                  <span>{arenaLoading ? "Loading Are.na..." : "Load more"}</span>
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => setConnectModalOpen(true)}
                className="cursor-pointer text-arena-fg-secondary transition-colors hover:text-arena-fg hover:underline underline-offset-4"
              >
                Connect Are.na
              </button>
            )}
            <Link
              href="/bridge?tab=storage#discovery-cache"
              className="text-arena-fg-muted transition-colors hover:text-arena-fg"
            >
              Cache settings
            </Link>
          </div>
        </div>

        {/* Mobile Stacked Hairline & Surface Filter Buttons (<= 520px) */}
        <div className="space-y-5 min-[521px]:hidden">
          <div>
            <p className="border-b border-arena-border pb-1.5 text-xs text-arena-fg-muted">
              View
            </p>
            <div
              role="radiogroup"
              aria-label="Filter Explore view"
              className="mt-2.5 flex flex-wrap gap-2"
            >
              {VIEW_OPTIONS.map((option) => {
                const active = viewFilter === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => handleSelectView(option.id)}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border px-3.5 py-2 text-xs font-medium transition-colors",
                      active
                        ? "border-arena-border bg-arena-surface text-arena-fg"
                        : "border-transparent bg-arena-surface/75 text-arena-fg-secondary hover:border-arena-border hover:text-arena-fg"
                    )}
                  >
                    {active && (
                      <CheckCircle2
                        className="h-3.5 w-3.5 shrink-0 text-arena-fg-muted"
                        aria-hidden="true"
                      />
                    )}
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <p className="border-b border-arena-border pb-1.5 text-xs text-arena-fg-muted">
              Sort
            </p>
            <div
              role="radiogroup"
              aria-label="Sort Explore items"
              className="mt-2.5 flex flex-wrap gap-2"
            >
              {SORT_OPTIONS.map((option) => {
                const active = sortMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => handleSelectSort(option.id)}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border px-3.5 py-2 text-xs font-medium transition-colors",
                      active
                        ? "border-arena-border bg-arena-surface text-arena-fg"
                        : "border-transparent bg-arena-surface/75 text-arena-fg-secondary hover:border-arena-border hover:text-arena-fg"
                    )}
                  >
                    {active && (
                      <CheckCircle2
                        className="h-3.5 w-3.5 shrink-0 text-arena-fg-muted"
                        aria-hidden="true"
                      />
                    )}
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-arena-border pt-3 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-2 text-arena-fg-secondary">
              <input
                type="checkbox"
                checked={includeMyBlocks}
                onChange={(e) => handleToggleIncludeMyBlocks(e.target.checked)}
                className="h-3.5 w-3.5 cursor-pointer accent-black"
              />
              <span>Include my blocks</span>
            </label>
            {arenaConnected && arenaHasMore && (
              <button
                type="button"
                disabled={arenaLoading}
                onClick={() => void handleLoadMoreFromArena()}
                className="inline-flex cursor-pointer items-center gap-1 text-arena-fg-secondary hover:text-arena-fg disabled:opacity-50"
              >
                <RefreshCw
                  className={cn("h-3 w-3", arenaLoading && "animate-spin")}
                  aria-hidden="true"
                />
                <span>{arenaLoading ? "Loading..." : "Load more"}</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {notice && <p className="text-xs text-arena-open-fg">{notice}</p>}

      {error && (
        <p role="alert" className="text-xs text-arena-private-fg">
          {error}
        </p>
      )}

      {/* Mixed Are.na Museum Square Grid */}
      {isGridLoading ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,150px),1fr))] gap-x-[15px] gap-y-[30px] min-[521px]:grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] min-[521px]:gap-x-[15px] min-[521px]:gap-y-[45px]">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div
              key={idx}
              className="aspect-square animate-pulse bg-arena-surface"
            />
          ))}
        </div>
      ) : exploreEntries.length === 0 ? (
        <div className="py-16 text-center">
          <p className="text-sm text-arena-fg">
            {!includeMyBlocks
              ? viewFilter === "channels"
                ? "No network channels yet."
                : "No network items yet."
              : viewFilter === "channels"
                ? "No channels in Explore yet."
                : "Nothing in Explore yet."}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3 text-xs">
            {!includeMyBlocks && (
              <button
                type="button"
                onClick={() => handleToggleIncludeMyBlocks(true)}
                className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg px-4 py-2 font-medium text-arena-fg transition-colors hover:bg-arena-surface"
              >
                Include my blocks
              </button>
            )}
            {arenaConnected ? (
              <button
                type="button"
                disabled={arenaLoading}
                onClick={() => void handleLoadMoreFromArena()}
                className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 font-medium text-arena-bg"
              >
                {arenaLoading ? "Loading..." : "Load Are.na Feed"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConnectModalOpen(true)}
                className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 font-medium text-arena-bg"
              >
                Connect Are.na
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,150px),1fr))] gap-x-[15px] gap-y-[30px] min-[521px]:grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] min-[521px]:gap-x-[15px] min-[521px]:gap-y-[45px]">
            {paginatedExplore.items.map((entry, entryIdx) => {
              if (entry.kind === "channel") {
                const { channel } = entry;
                const authorLabel =
                  channel.ownerFullName || channel.ownerUsername;
                const relTime = formatRelativeVerbose(
                  channel.updatedAt || channel.createdAt
                );

                return (
                  <article
                    key={entry.key}
                    className="group flex min-w-0 flex-col"
                  >
                    <Link
                      href={`/${encodeURIComponent(channel.ownerUsername)}/${encodeURIComponent(channel.slug)}`}
                      {...createRoutePrefetchHandlers(
                        channelRouteKey(channel.slug)
                      )}
                      className={cn(
                        "flex aspect-square w-full flex-col items-center justify-center rounded-[var(--arena-radius-1)] border bg-arena-bg p-4 text-center transition-colors hover:bg-arena-surface/40",
                        VISIBILITY_BORDER[channel.visibility]
                      )}
                    >
                      <h2
                        className={cn(
                          "arena-wrap-anywhere line-clamp-3 text-base font-normal leading-snug tracking-tight min-[521px]:text-lg",
                          VISIBILITY_TITLE[channel.visibility]
                        )}
                      >
                        {channel.title}
                      </h2>
                      <p className="mt-2 max-w-full truncate text-xs font-semibold text-arena-fg">
                        by {authorLabel}
                      </p>
                      <p className="mt-0.5 text-xs text-arena-fg-muted">
                        {channel.blockCount}{" "}
                        {channel.blockCount === 1 ? "block" : "blocks"}
                      </p>
                      {relTime && (
                        <p className="mt-0.5 max-w-full truncate text-xs text-arena-fg-muted">
                          {relTime}
                        </p>
                      )}
                    </Link>
                  </article>
                );
              }

              const { item } = entry;
              const blockIdx = blockIndexById.get(item.id) ?? 0;
              const promoted = promotedMap[item.id];
              const effectiveLocalBlockId =
                item.localBlockId ?? promoted?.localBlockId ?? null;
              const isLocalVault = effectiveLocalBlockId !== null;
              const previewSrc = item.thumbPath
                ? toMediaUrl(item.thumbPath)
                : item.remoteThumbUrl;
              const excerpt = item.descriptionMd || item.contentMd;
              const isPromoteOpen = openPromoteId === item.id;

              return (
                <article
                  key={entry.key}
                  className="group relative flex min-w-0 flex-col"
                >
                  {/* Borderless 1:1 square artwork stage with natural uncropped aspect ratio */}
                  <div
                    className={cn(
                      "relative aspect-square w-full transition-colors",
                      previewSrc
                        ? "flex items-center justify-center bg-transparent"
                        : "overflow-hidden rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg group-hover:border-arena-border-strong"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => openExploreBlock(item, blockIdx)}
                      aria-label={item.title || `Inspect ${item.type}`}
                      className="flex h-full w-full cursor-pointer items-center justify-center text-left focus:outline-none focus-visible:ring-1 focus-visible:ring-arena-focus"
                    >
                      {previewSrc ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={previewSrc}
                          alt={item.title || "Block preview"}
                          loading={entryIdx < 4 ? "eager" : "lazy"}
                          decoding="async"
                          fetchPriority={entryIdx < 4 ? "high" : undefined}
                          referrerPolicy="no-referrer"
                          className="max-h-full max-w-full object-contain transition-opacity duration-200 group-hover:opacity-90"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col justify-between p-4">
                          <p className="arena-wrap-anywhere line-clamp-6 text-xs leading-relaxed text-arena-fg">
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
                      <div className="pointer-events-none absolute inset-x-2 bottom-2 flex justify-end opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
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
                          className="pointer-events-auto cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-2.5 py-1 text-[11px] font-medium text-arena-bg transition-opacity hover:opacity-90"
                        >
                          Connect &rarr;
                        </button>
                      </div>
                    )}

                    {promoted?.channelTitle && !isPromoteOpen && (
                      <div className="pointer-events-none absolute right-2 bottom-2 opacity-0 transition-opacity group-hover:opacity-100">
                        <span className="inline-flex items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg/95 px-2 py-0.5 text-[10px] text-arena-open-fg">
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

                  {/* Centered 35px caption footer matching Are.na c-iwZiIB */}
                  <div className="mt-[10px] min-h-[35px] px-[10px] text-center">
                    <p className="truncate text-xs font-medium text-arena-fg">
                      {item.title ||
                        (item.type === "Text" ? "Text note" : `Untitled ${item.type}`)}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-arena-fg-muted">
                      {item.authorName || item.authorSlug || "loc.al"} · {item.type}
                    </p>
                  </div>
                </article>
              );
            })}
          </div>

          {/* Numbered Page Controls + Optional Are.na Fetch */}
          {paginatedExplore.totalPages > 1 && (
            <PaginationBar
              page={paginatedExplore.page}
              totalPages={paginatedExplore.totalPages}
              totalItems={paginatedExplore.totalItems}
              itemLabel={viewFilter === "channels" ? "channels" : "items"}
              onPageChange={(nextPage) => navigateExplore({ page: nextPage })}
              getPageHref={(page) => buildExploreHref({ page })}
            />
          )}

          {/* Minimal Scroll Sentinel & Are.na Pull */}
          {viewFilter !== "channels" && (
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
                  Load more items
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => handleSelectSort("random")}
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
                      {arenaLoading
                        ? "Loading Are.na..."
                        : "Load next Are.na page"}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}

      {/* Frosted Inset Desktop / Full-Bleed Mobile Are.na Block Lightbox */}
      {activeItem && (
        <BlockLightbox
          blockId={activeLocalBlockId}
          discoveryItem={activeLocalBlockId ? null : activeItem}
          mode="modal"
          onClose={closeExploreLightbox}
          onPrev={
            activeLightboxIndex !== null && activeLightboxIndex > 0
              ? () => stepExploreLightbox(activeLightboxIndex - 1)
              : undefined
          }
          onNext={
            activeLightboxIndex !== null &&
            activeLightboxIndex < visibleBlockItems.length - 1
              ? () => stepExploreLightbox(activeLightboxIndex + 1)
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

      {connectModalOpen && (
        <ArenaConnectModal
          open={connectModalOpen}
          onClose={() => setConnectModalOpen(false)}
          onSynced={() => {
            setReloadTick((t) => t + 1);
            onVaultUpdated?.();
          }}
        />
      )}
    </div>
  );
}
