"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAppChrome } from "@/components/AppChrome";
import { ArenaFilterRail } from "@/components/ArenaFilterRail";
import { useAuth } from "@/components/AuthProvider";
import { BlockHoverOverlay } from "@/components/BlockHoverOverlay";
import { DiscoveryConnectPopover } from "@/components/DiscoveryConnectPopover";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { seedBlockPreviews } from "@/lib/block-cache";
import { generateDiscoverySeed } from "@/lib/feed-ranker";
import { toMediaUrl } from "@/lib/media-url";
import {
  buildUrlWithParams,
  DEFAULT_GRID_PAGE_SIZE,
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

const VISIBILITY_AUTHOR: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg",
  closed: "text-arena-fg-secondary",
  private: "text-arena-private-fg",
};

const VISIBILITY_META: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg/85",
  closed: "text-arena-fg-muted",
  private: "text-arena-private-fg/85",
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

function seedLocalBlockPreviews(nextItems: DiscoveryFeedItem[]) {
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
      origin: entry.source === "local_vault" ? "local" : "arena_bridged",
      arenaBlockId: entry.arenaBlockId,
      authorUsername: entry.authorSlug || "local",
      authorFullName: entry.authorName,
      ownership: entry.source === "local_vault" ? "mine" : "external_arena",
      connectionCount: entry.connectionsCount,
      commentCount: 0,
      createdAt: entry.publishedAt,
      updatedAt: entry.publishedAt,
    });
  }
  if (seedable.length > 0) {
    seedBlockPreviews(seedable);
  }
}

function buildInitialSegment(
  channels: ChannelSummary[],
  items: DiscoveryFeedItem[],
  viewFilter: ExploreViewFilter,
  sortMode: ExploreSortMode,
  seed: number
): ExploreGridEntry[] {
  const channelEntries: ExploreGridEntry[] = [];
  const blockEntries: ExploreGridEntry[] = [];
  const seen = new Set<string>();

  if (viewFilter === "all" || viewFilter === "channels") {
    for (const channel of channels) {
      const key = `ch:${channel.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ts = new Date(channel.updatedAt || channel.createdAt).getTime();
      channelEntries.push({
        kind: "channel",
        key,
        timestampMs: Number.isNaN(ts) ? 0 : ts,
        channel,
      });
    }
  }

  // Preserve exact server-returned block ordering (never re-sort or re-shuffle items client-side)
  if (viewFilter === "all" || viewFilter === "blocks") {
    for (const item of items) {
      const key = `bl:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const ts = new Date(item.publishedAt).getTime();
      blockEntries.push({
        kind: "block",
        key,
        timestampMs: Number.isNaN(ts) ? 0 : ts,
        item,
      });
    }
  }

  if (viewFilter === "blocks") {
    return blockEntries;
  }

  const orderedChannels =
    sortMode === "random"
      ? deterministicShuffle(channelEntries, seed)
      : [...channelEntries].sort((a, b) => b.timestampMs - a.timestampMs);

  if (viewFilter === "channels" || blockEntries.length === 0) {
    return orderedChannels;
  }

  if (orderedChannels.length === 0) {
    return blockEntries;
  }

  if (sortMode === "recent") {
    // Two-pointer merge preserves exact server block order and channel recency order
    const merged: ExploreGridEntry[] = [];
    let ci = 0;
    let bi = 0;
    while (ci < orderedChannels.length && bi < blockEntries.length) {
      if (orderedChannels[ci].timestampMs >= blockEntries[bi].timestampMs) {
        merged.push(orderedChannels[ci++]);
      } else {
        merged.push(blockEntries[bi++]);
      }
    }
    while (ci < orderedChannels.length) merged.push(orderedChannels[ci++]);
    while (bi < blockEntries.length) merged.push(blockEntries[bi++]);
    return merged;
  }

  // In ranked/random mode, interleave channels evenly without altering server-ranked block order
  const interleaved: ExploreGridEntry[] = [];
  const stride = Math.max(
    2,
    Math.floor(blockEntries.length / Math.max(1, orderedChannels.length))
  );
  let ci = 0;
  for (let bi = 0; bi < blockEntries.length; bi++) {
    interleaved.push(blockEntries[bi]);
    if ((bi + 1) % stride === 0 && ci < orderedChannels.length) {
      interleaved.push(orderedChannels[ci++]);
    }
  }
  while (ci < orderedChannels.length) {
    interleaved.push(orderedChannels[ci++]);
  }
  return interleaved;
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
  const { openBlockModal, openDiscoveryModal } = useLightboxNav();
  const { openArenaConnect } = useAppChrome();
  const { authenticated, arenaConnection, promptSignIn } = useAuth();

  const rawView = searchParams.get("view");
  const viewFilter: ExploreViewFilter =
    rawView === "all" || rawView === "channels" || rawView === "blocks"
      ? rawView
      : initialView;
  const rawSort = searchParams.get("sort");
  const sortMode: ExploreSortMode = rawSort === "random" ? "random" : "recent";
  const includeMyBlocks = searchParams.get("mine") === "1";
  const baseTabParam = searchParams.get("tab");
  const baseModeParam = searchParams.get("mode");

  const [seed, setSeed] = useState<number>(() => generateDiscoverySeed());
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(null);

  const buildExploreHref = useCallback(
    (overrides: {
      view?: ExploreViewFilter;
      sort?: ExploreSortMode;
      mine?: boolean;
    }) => {
      const nextView = overrides.view ?? viewFilter;
      const nextSort = overrides.sort ?? sortMode;
      const nextMine = overrides.mine ?? includeMyBlocks;
      const isChannelsRoot = baseTabParam === "channels";
      return buildUrlWithParams("/", {
        tab: isChannelsRoot ? "channels" : undefined,
        mode: isChannelsRoot ? undefined : baseModeParam || "discovery",
        view: nextView !== initialView ? nextView : undefined,
        sort: nextSort !== "recent" ? nextSort : undefined,
        mine: nextMine ? "1" : undefined,
      });
    },
    [
      baseModeParam,
      baseTabParam,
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
    }) => {
      router.push(buildExploreHref(overrides), { scroll: false });
    },
    [buildExploreHref, router]
  );

  // Append-only segment list: prior rows never shift, re-sort, or re-shuffle when new batches arrive
  const [orderedEntries, setOrderedEntries] = useState<ExploreGridEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);

  const [loadingMore, setLoadingMore] = useState(false);
  const [arenaLoading, setArenaLoading] = useState(false);
  const [arenaNextCursor, setArenaNextCursor] = useState<string | null>(null);
  const [arenaHasMore, setArenaHasMore] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [openPromoteId, setOpenPromoteId] = useState<string | null>(null);
  const promoteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [promotedMap, setPromotedMap] = useState<
    Record<string, { localBlockId: string; channelTitle?: string }>
  >({});
  const [failedPreviewMap, setFailedPreviewMap] = useState<
    Record<string, string[]>
  >({});
  const [healedPreviewMap, setHealedPreviewMap] = useState<
    Record<string, string[]>
  >({});
  const healTriggeredRef = useRef<Set<string>>(new Set());

  // Session snapshot & concurrency locks for stable, jump-free pagination
  const sessionAsOfRef = useRef<number>(0);
  const inFlightPageRef = useRef(false);
  const scopedChannelsRef = useRef<ChannelSummary[]>([]);

  const scopedChannels = useMemo(
    () =>
      includeMyBlocks
        ? channels
        : channels.filter((c) => c.isOwnChannel === false),
    [channels, includeMyBlocks]
  );

  useEffect(() => {
    scopedChannelsRef.current = scopedChannels;
  }, [scopedChannels]);

  const handleExploreImageError = useCallback(
    (item: DiscoveryFeedItem, failedUrl: string) => {
      setFailedPreviewMap((prev) => {
        const existing = prev[item.id] ?? [];
        if (existing.includes(failedUrl)) return prev;
        return { ...prev, [item.id]: [...existing, failedUrl] };
      });

      // Quiet one-shot background auto-heal whenever a local cached preview fails
      if (
        failedUrl.startsWith("/api/media/") &&
        !healTriggeredRef.current.has(item.id) &&
        (item.localBlockId || item.discoveryItemId || item.arenaBlockId)
      ) {
        healTriggeredRef.current.add(item.id);
        void fetch("/api/media/heal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(item.localBlockId ? { blockId: item.localBlockId } : {}),
            ...(item.discoveryItemId
              ? { discoveryItemId: item.discoveryItemId }
              : {}),
            ...(typeof item.arenaBlockId === "number"
              ? { arenaBlockId: item.arenaBlockId }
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
              const nextUrls = Array.from(
                new Set(
                  [
                    data.thumbMediaUrl,
                    data.localMediaUrl,
                    ...(data.fallbackMediaUrls ?? []),
                  ].filter((u): u is string => Boolean(u && u.trim()))
                )
              );
              if (nextUrls.length > 0) {
                setHealedPreviewMap((prev) => ({
                  ...prev,
                  [item.id]: nextUrls,
                }));
              }
            }
          )
          .catch(() => {});
      }
    },
    []
  );

  const activePromoteItem = useMemo(() => {
    if (!openPromoteId) return null;
    for (const entry of orderedEntries) {
      if (
        entry.kind === "block" &&
        entry.item.id === openPromoteId &&
        Boolean(entry.item.discoveryItemId)
      ) {
        return entry.item;
      }
    }
    return null;
  }, [orderedEntries, openPromoteId]);

  const handleClosePromote = useCallback(() => {
    setOpenPromoteId(null);
  }, []);

  const arenaConnected = Boolean(authenticated && arenaConnection?.connected);
  const discoveryScope = includeMyBlocks ? "all" : "network";
  const apiSort = sortMode === "random" ? "ranked" : "recent";
  const sessionKey = `${viewFilter}|${sortMode}|${discoveryScope}|${seed}`;
  const loading = viewFilter !== "channels" && loadedRequestKey !== sessionKey;

  // Segment 1 loader: initializes a fresh session snapshot when view/sort/scope/seed changes
  useEffect(() => {
    let cancelled = false;
    inFlightPageRef.current = false;
    if (viewFilter === "channels") {
      return () => {
        cancelled = true;
      };
    }

    const asOf = Date.now();
    sessionAsOfRef.current = asOf;

    const params = new URLSearchParams({
      seed: String(seed),
      limit: "24",
      scope: discoveryScope,
      sort: apiSort,
      asOf: String(asOf),
    });

    fetch(`/api/feed/discovery?${params.toString()}`, { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as DiscoveryFeedResponse & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error ?? "Unable to load Explore.");
          setOrderedEntries(
            viewFilter === "all"
              ? buildInitialSegment(
                  scopedChannelsRef.current,
                  [],
                  "channels",
                  sortMode,
                  seed
                )
              : []
          );
          setNextCursor(null);
          setHasMore(false);
          return;
        }
        setError(null);
        const nextItems = data.items ?? [];
        const segmentOne = buildInitialSegment(
          scopedChannelsRef.current,
          nextItems,
          viewFilter,
          sortMode,
          seed
        );
        setOrderedEntries(segmentOne);
        setNextCursor(data.nextCursor ?? null);
        setHasMore(Boolean(data.hasMore));
        seedLocalBlockPreviews(nextItems);
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to reach Explore feed.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedRequestKey(sessionKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [apiSort, discoveryScope, seed, sessionKey, sortMode, viewFilter]);

  const loadNextPage = useCallback(async () => {
    if (
      viewFilter === "channels" ||
      loading ||
      loadingMore ||
      inFlightPageRef.current ||
      !hasMore ||
      nextCursor === null
    ) {
      return;
    }
    inFlightPageRef.current = true;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        seed: String(seed),
        cursor: String(nextCursor),
        limit: "24",
        scope: discoveryScope,
        sort: apiSort,
        asOf: String(sessionAsOfRef.current),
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
      const incoming = data.items ?? [];
      seedLocalBlockPreviews(incoming);
      setOrderedEntries((prev) => {
        const seen = new Set(prev.map((entry) => entry.key));
        const appended: ExploreGridEntry[] = [];
        for (const item of incoming) {
          const key = `bl:${item.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const ts = new Date(item.publishedAt).getTime();
          appended.push({
            kind: "block",
            key,
            timestampMs: Number.isNaN(ts) ? 0 : ts,
            item,
          });
        }
        return appended.length > 0 ? [...prev, ...appended] : prev;
      });
      setNextCursor(data.nextCursor ?? null);
      setHasMore(Boolean(data.hasMore));
    } catch {
      setError("Network error while loading next page.");
    } finally {
      inFlightPageRef.current = false;
      setLoadingMore(false);
    }
  }, [
    apiSort,
    discoveryScope,
    hasMore,
    loading,
    loadingMore,
    nextCursor,
    seed,
    viewFilter,
  ]);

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

      // Append newly cached Are.na items as a bottom segment without jumping to the top
      if (data.cachedCount > 0) {
        const activeAsOf = sessionAsOfRef.current || Date.now();
        const freshParams = new URLSearchParams({
          seed: String(seed),
          cursor: "0",
          limit: "48",
          scope: discoveryScope,
          sort: apiSort,
          asOf: String(activeAsOf),
        });
        const freshRes = await fetch(
          `/api/feed/discovery?${freshParams.toString()}`,
          { cache: "no-store" }
        );
        if (freshRes.ok) {
          const freshData = (await freshRes.json()) as DiscoveryFeedResponse;
          const freshItems = freshData.items ?? [];
          seedLocalBlockPreviews(freshItems);
          setOrderedEntries((prev) => {
            const seen = new Set(prev.map((entry) => entry.key));
            const appended: ExploreGridEntry[] = [];
            for (const item of freshItems) {
              const key = `bl:${item.id}`;
              if (seen.has(key)) continue;
              seen.add(key);
              const ts = new Date(item.publishedAt).getTime();
              appended.push({
                kind: "block",
                key,
                timestampMs: Number.isNaN(ts) ? 0 : ts,
                item,
              });
            }
            return appended.length > 0 ? [...prev, ...appended] : prev;
          });
        }
      }
    } catch {
      setError("Network error while fetching Are.na feed.");
    } finally {
      setArenaLoading(false);
    }
  }, [
    apiSort,
    arenaLoading,
    arenaNextCursor,
    authenticated,
    discoveryScope,
    promptSignIn,
    seed,
  ]);

  const handleSelectSort = (nextSort: ExploreSortMode) => {
    setOpenPromoteId(null);
    setNotice(null);
    if (nextSort === "random") {
      setSeed(generateDiscoverySeed());
    }
    navigateExplore({ sort: nextSort });
  };

  const handleSelectView = (nextView: ExploreViewFilter) => {
    setOpenPromoteId(null);
    navigateExplore({ view: nextView });
  };

  const handleToggleIncludeMyBlocks = (nextMine: boolean) => {
    setOpenPromoteId(null);
    navigateExplore({ mine: nextMine });
  };

  // Derive final append-only entry list: channels-only view renders purely from scopedChannels,
  // while mixed view appends any newly created/late-hydrated channels without moving prior rows.
  const resolvedExploreEntries = useMemo<ExploreGridEntry[]>(() => {
    if (viewFilter === "channels") {
      return buildInitialSegment(scopedChannels, [], "channels", sortMode, seed);
    }
    if (viewFilter === "all") {
      if (orderedEntries.length === 0) {
        return buildInitialSegment(
          scopedChannels,
          [],
          "channels",
          sortMode,
          seed
        );
      }
      const existingKeys = new Set(orderedEntries.map((entry) => entry.key));
      const extraChannels: ExploreGridEntry[] = [];
      for (const channel of scopedChannels) {
        const key = `ch:${channel.id}`;
        if (!existingKeys.has(key)) {
          const ts = new Date(channel.updatedAt || channel.createdAt).getTime();
          extraChannels.push({
            kind: "channel",
            key,
            timestampMs: Number.isNaN(ts) ? 0 : ts,
            channel,
          });
        }
      }
      return extraChannels.length > 0
        ? [...orderedEntries, ...extraChannels]
        : orderedEntries;
    }
    return orderedEntries;
  }, [orderedEntries, scopedChannels, seed, sortMode, viewFilter]);

  // Progressive batch reveal over append-only Explore segments
  const exploreBatch = useInfiniteScrollBatch(
    resolvedExploreEntries.length,
    DEFAULT_GRID_PAGE_SIZE,
    sessionKey,
    !loading
  );

  const visibleExploreEntries = useMemo(
    () => resolvedExploreEntries.slice(0, exploreBatch.visibleCount),
    [exploreBatch.visibleCount, resolvedExploreEntries]
  );

  const canFetchMoreDiscovery =
    viewFilter !== "channels" && hasMore && nextCursor !== null;

  const handleLoadMoreExplore = useCallback(() => {
    if (exploreBatch.hasMore) {
      exploreBatch.loadMore();
      return;
    }
    if (canFetchMoreDiscovery && !loadingMore && !inFlightPageRef.current) {
      void loadNextPage();
    }
  }, [canFetchMoreDiscovery, exploreBatch, loadNextPage, loadingMore]);

  // Flat list of visible block items in grid order for Lightbox prev/next stepping
  const visibleBlockItems = useMemo<DiscoveryFeedItem[]>(
    () =>
      visibleExploreEntries
        .filter(
          (entry): entry is Extract<ExploreGridEntry, { kind: "block" }> =>
            entry.kind === "block"
        )
        .map((entry) => entry.item),
    [visibleExploreEntries]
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
          embedHtml: item.embedHtml ?? null,
          localFilePath:
            item.localFilePath ||
            item.attachmentUrl ||
            item.originalImageUrl ||
            item.thumbPath ||
            item.remoteThumbUrl,
          thumbFilePath: item.thumbPath || item.remoteThumbUrl,
          mimeType: item.mimeType ?? null,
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
          fallbackMediaUrls: item.fallbackMediaUrls,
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

      const initialPromotedIds: Record<string, string> = {};
      for (const [id, entry] of Object.entries(promotedMap)) {
        initialPromotedIds[id] = entry.localBlockId;
      }

      openDiscoveryModal(visibleBlockItems, blockIdx, {
        onMutated: onVaultUpdated,
        initialPromotedIds,
        onDiscoveryPromoted: (promotedItemId, newBlockId) => {
          setPromotedMap((prev) => ({
            ...prev,
            [promotedItemId]: { localBlockId: newBlockId },
          }));
        },
      });
    },
    [
      onVaultUpdated,
      openBlockModal,
      openDiscoveryModal,
      promotedMap,
      setPromotedMap,
      visibleBlockItems,
    ]
  );

  const isGridLoading = loading && resolvedExploreEntries.length === 0;

  return (
    <div className="space-y-9 pt-0 px-0 min-[521px]:space-y-12">
      {/* Responsive Are.na Filter Bar: Desktop vertical rails (>= 521px) vs. Mobile flat check-circle pills (<= 520px) */}
      <section aria-label="Explore filters">
        {/* Desktop Vertical Filter Columns (>= 521px) */}
        <div className="hidden min-[521px]:flex min-[521px]:items-start min-[521px]:justify-between min-[521px]:gap-6">
          <div className="grid grid-cols-[minmax(180px,225px)_minmax(180px,225px)] gap-5">
            <ArenaFilterRail
              variant="desktop"
              label="View"
              ariaLabel="Filter Explore view"
              options={VIEW_OPTIONS}
              value={viewFilter}
              onChange={handleSelectView}
            />
            <ArenaFilterRail
              variant="desktop"
              label="Sort"
              ariaLabel="Sort Explore items"
              options={SORT_OPTIONS}
              value={sortMode}
              onChange={handleSelectSort}
            />
          </div>

          {/* Quiet Right-Aligned Secondary Controls */}
          <div className="flex shrink-0 flex-wrap items-center gap-4 pt-0.5 text-[11px] text-arena-fg-subtle">
            <label className="inline-flex cursor-pointer items-center gap-1.5 transition-colors hover:text-arena-fg-muted">
              <input
                type="checkbox"
                checked={includeMyBlocks}
                onChange={(e) => handleToggleIncludeMyBlocks(e.target.checked)}
                className="h-3 w-3 cursor-pointer accent-[var(--arena-fg)]"
              />
              <span>Include my blocks</span>
            </label>
            <Link
              href="/settings#discovery-cache"
              className="transition-colors hover:text-arena-fg-muted"
            >
              Cache settings
            </Link>
          </div>
        </div>

        {/* Mobile Stacked Hairline & Flat Surface Filter Pills (<= 520px) */}
        <div className="space-y-5 min-[521px]:hidden">
          <ArenaFilterRail
            variant="mobile"
            label="View"
            ariaLabel="Filter Explore view"
            options={VIEW_OPTIONS}
            value={viewFilter}
            onChange={handleSelectView}
          />
          <ArenaFilterRail
            variant="mobile"
            label="Sort"
            ariaLabel="Sort Explore items"
            options={SORT_OPTIONS}
            value={sortMode}
            onChange={handleSelectSort}
          />

          <div className="flex items-center justify-between pt-1 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-2 text-arena-fg-secondary">
              <input
                type="checkbox"
                checked={includeMyBlocks}
                onChange={(e) => handleToggleIncludeMyBlocks(e.target.checked)}
                className="h-3.5 w-3.5 cursor-pointer accent-[var(--arena-fg)]"
              />
              <span>Include my blocks</span>
            </label>
            <Link
              href="/settings#discovery-cache"
              className="text-arena-fg-muted transition-colors hover:text-arena-fg"
            >
              Cache settings
            </Link>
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
        <div className="arena-block-grid">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div key={idx} className="aspect-square bg-arena-surface" />
          ))}
        </div>
      ) : resolvedExploreEntries.length === 0 ? (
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
                onClick={openArenaConnect}
                className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 font-medium text-arena-bg"
              >
                Connect Are.na
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="arena-block-grid [overflow-anchor:none]">
            {visibleExploreEntries.map((entry, entryIdx) => {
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
                        "flex aspect-square w-full flex-col items-center justify-center rounded-[var(--arena-radius-1)] border bg-arena-bg p-5 text-center transition-colors hover:bg-arena-surface/35",
                        VISIBILITY_BORDER[channel.visibility]
                      )}
                    >
                      <h2
                        className={cn(
                          "arena-wrap-anywhere line-clamp-3 text-[19px] font-normal leading-snug tracking-tight min-[521px]:text-[21px]",
                          VISIBILITY_TITLE[channel.visibility]
                        )}
                      >
                        {channel.title}
                      </h2>
                      <p
                        className={cn(
                          "mt-2 max-w-full truncate text-xs font-semibold",
                          VISIBILITY_AUTHOR[channel.visibility]
                        )}
                      >
                        by {authorLabel}
                      </p>
                      <p
                        className={cn(
                          "mt-0.5 text-xs",
                          VISIBILITY_META[channel.visibility]
                        )}
                      >
                        {channel.blockCount}{" "}
                        {channel.blockCount === 1 ? "block" : "blocks"}
                      </p>
                      {relTime && (
                        <p
                          className={cn(
                            "mt-0.5 max-w-full truncate text-xs",
                            VISIBILITY_META[channel.visibility]
                          )}
                        >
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
              const previewCandidates = Array.from(
                new Set(
                  [
                    item.thumbPath ? toMediaUrl(item.thumbPath) : null,
                    ...(healedPreviewMap[item.id] ?? []),
                    item.remoteThumbUrl,
                    item.originalImageUrl,
                    ...(item.fallbackMediaUrls ?? []),
                  ].filter((u): u is string => Boolean(u && u.trim()))
                )
              );
              const failedForItem = failedPreviewMap[item.id] ?? [];
              const previewSrc =
                previewCandidates.find((u) => !failedForItem.includes(u)) ??
                null;
              const excerpt = item.descriptionMd || item.contentMd;
              const isPromoteOpen = openPromoteId === item.id;
              const displayCaption =
                item.title ||
                (item.type === "Text" ? "Text note" : `Untitled ${item.type}`);
              const authorLabel = item.authorName || item.authorSlug || "loc.al";
              const relTime = formatRelativeVerbose(item.publishedAt);

              return (
                <article
                  key={entry.key}
                  className={cn(
                    "group relative flex min-w-0 flex-col",
                    isPromoteOpen && "z-30"
                  )}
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
                      aria-label={displayCaption}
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
                          onError={() =>
                            handleExploreImageError(item, previewSrc)
                          }
                          className="max-h-full max-w-full object-contain"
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

                    {/* Shared minimal borderless Are.na hover scrim for ephemeral Connect & metadata */}
                    {!isLocalVault && item.discoveryItemId && (
                      <BlockHoverOverlay
                        active={isPromoteOpen}
                        authorLabel={authorLabel}
                        timestampLabel={relTime}
                        onConnectToggle={(e) => {
                          e.stopPropagation();
                          if (!authenticated) {
                            promptSignIn("connect items to a channel");
                            return;
                          }
                          promoteTriggerRef.current = e.currentTarget;
                          setOpenPromoteId((prev) =>
                            prev === item.id ? null : item.id
                          );
                        }}
                      />
                    )}

                  </div>

                  {/* Quiet single-line centered caption matching real Are.na */}
                  <div className="mt-[10px] min-h-[20px] px-1 text-center">
                    <button
                      type="button"
                      onClick={() => openExploreBlock(item, blockIdx)}
                      className="max-w-full cursor-pointer truncate text-xs font-normal text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
                    >
                      {displayCaption}
                    </button>
                    {promoted?.channelTitle && (
                      <p className="mt-0.5 truncate text-[11px] text-arena-open-fg">
                        Connected to {promoted.channelTitle}
                      </p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          {/* Continuous Local Segment Sentinel (pauses cleanly before external Are.na fetches) */}
          {(exploreBatch.hasMore || canFetchMoreDiscovery) && (
            <InfiniteScrollSentinel
              onIntersect={handleLoadMoreExplore}
              disabled={loading || loadingMore}
              rootMargin="240px 0px"
              triggerKey={`${exploreBatch.visibleCount}|${resolvedExploreEntries.length}|${nextCursor ?? "end"}`}
            />
          )}

          {/* Explicit Pause Footer for External Are.na Page Fetches */}
          {viewFilter !== "channels" && (
            <div className="flex flex-wrap items-center justify-center gap-5 border-t border-arena-border pt-6 pb-4 text-xs text-arena-fg-muted">
              {loadingMore ? (
                <span>Loading more...</span>
              ) : exploreBatch.hasMore || canFetchMoreDiscovery ? (
                <button
                  type="button"
                  onClick={handleLoadMoreExplore}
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
      {activePromoteItem && (
        <DiscoveryConnectPopover
          open={Boolean(activePromoteItem)}
          item={activePromoteItem}
          channels={channels}
          triggerRef={promoteTriggerRef}
          onClose={handleClosePromote}
          onChannelCreated={onChannelCreated}
          onPromoted={(res) => {
            setPromotedMap((prev) => ({
              ...prev,
              [activePromoteItem.id]: {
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
  );
}
