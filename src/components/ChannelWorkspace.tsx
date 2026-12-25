"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { RefreshCw, Upload } from "lucide-react";
import { AddBlockCard } from "@/components/AddBlockCard";
import { useChromeChannelContext } from "@/components/AppChrome";
import { useAuth } from "@/components/AuthProvider";
import { BlockCard } from "@/components/BlockCard";
import { ChannelHeader } from "@/components/ChannelHeader";
import {
  ChannelTableView,
  type TableSortField,
} from "@/components/ChannelTableView";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import {
  SmoothViewStage,
  syncUrlInPlace,
} from "@/components/SmoothTransitions";
import {
  useDismissFloatingLayersOnOpen,
  useIsClient,
} from "@/hooks/use-floating-layer";
import { seedBlockPreviews } from "@/lib/block-cache";
import { subscribeBlockCreatedEvent } from "@/lib/create-flow";
import { backdropVariants } from "@/lib/motion";
import {
  buildUrlWithParams,
  DEFAULT_GRID_PAGE_SIZE,
} from "@/lib/pagination";
import {
  channelRouteKey,
  createRoutePrefetchHandlers,
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  ROUTE_CACHE_DEFAULT_STALE_MS,
  RouteFetchError,
  setCachedRoute,
} from "@/lib/route-cache";
import {
  consumeInitialDocumentRefresh,
  runChannelPageRefreshSync,
} from "@/lib/page-refresh-sync";
import { emitArenaSyncToast } from "@/lib/sync-toast";
import { cn } from "@/lib/utils";
import type {
  ArenaSyncFeedback,
  BlockSummary,
  ChannelApiSortField,
  ChannelDetail,
  ChannelSortMode,
  ChannelSummary,
  ChannelViewMode,
  ConnectionWithBlock,
  SortDirection,
} from "@/lib/types";
import {
  DEFAULT_UPLOAD_CONCURRENCY,
  runBoundedQueue,
  streamUploadFileWithProgress,
  validateUploadFile,
} from "@/lib/upload-queue";
import {
  cancelUploadToastDismiss,
  dismissUploadToast,
  publishUploadToast,
  scheduleUploadToastDismiss,
} from "@/lib/upload-toast";
import {
  emitVaultMutation,
  subscribeVaultMutation,
} from "@/lib/vault-events";

function hasDraggedFiles(dt: DataTransfer | null | undefined): boolean {
  return Boolean(dt && Array.from(dt.types).includes("Files"));
}

export interface ChannelWorkspaceProps {
  username: string;
  slug: string;
}

function parseViewMode(raw: string | null): ChannelViewMode {
  if (raw === "table" || raw === "present" || raw === "grid") {
    return raw;
  }
  return "grid";
}

function parseSortMode(raw: string | null): ChannelSortMode {
  if (raw === "newest" || raw === "oldest" || raw === "manual") {
    return raw;
  }
  return "manual";
}

const PresentationMode = dynamic(
  () =>
    import("@/components/PresentationMode").then((m) => m.PresentationMode),
  { ssr: false }
);

const CHANNEL_PAGE_SIZE = 48;

interface ChannelPayload {
  channel?: ChannelDetail;
  totalConnections?: number;
  page?: number;
  per?: number;
  error?: string;
  dbUnavailable?: boolean;
  refreshSummary?: {
    syncedBlocks?: number;
    updatedPositions?: number;
    partialSync?: boolean;
    lastSyncedAt?: string;
    message?: string;
  };
}

export function ChannelWorkspace({ username, slug }: ChannelWorkspaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const { authenticated, arenaConnection, preferences, promptSignIn } =
    useAuth();

  const urlViewMode = parseViewMode(
    searchParams.get("view") ?? preferences.defaultChannelView
  );
  const urlSortMode = parseSortMode(searchParams.get("sort"));
  const [viewMode, setViewMode] = useState<ChannelViewMode>(urlViewMode);
  const [sortMode, setSortMode] = useState<ChannelSortMode>(urlSortMode);
  const urlViewSortSig = `${urlViewMode}|${urlSortMode}`;
  const [prevUrlViewSortSig, setPrevUrlViewSortSig] = useState(urlViewSortSig);
  if (prevUrlViewSortSig !== urlViewSortSig) {
    setPrevUrlViewSortSig(urlViewSortSig);
    setViewMode(urlViewMode);
    setSortMode(urlSortMode);
  }

  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      setViewMode(
        parseViewMode(params.get("view") ?? preferences.defaultChannelView)
      );
      setSortMode(parseSortMode(params.get("sort")));
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [preferences.defaultChannelView]);

  const lastNonPresentViewRef = useRef<"grid" | "table">(
    preferences.defaultChannelView
  );

  // Lifted Table column sort state (drives server-side sorting in table view)
  const [tableSortField, setTableSortField] = useState<TableSortField>("manual");
  const [tableSortDir, setTableSortDir] = useState<SortDirection>("asc");

  const activeTableSortField: TableSortField =
    tableSortField !== "manual"
      ? tableSortField
      : sortMode === "newest" || sortMode === "oldest"
        ? "connectedAt"
        : "manual";
  const activeTableSortDir: SortDirection =
    tableSortField !== "manual"
      ? tableSortDir
      : sortMode === "newest"
        ? "desc"
        : "asc";

  const { effectiveSort, effectiveDir }: {
    effectiveSort: ChannelApiSortField;
    effectiveDir: SortDirection;
  } = useMemo(() => {
    if (viewMode === "table" && tableSortField !== "manual") {
      if (tableSortField === "connectedAt") {
        return {
          effectiveSort: tableSortDir === "asc" ? "oldest" : "newest",
          effectiveDir: tableSortDir,
        };
      }
      return {
        effectiveSort: tableSortField,
        effectiveDir: tableSortDir,
      };
    }
    return {
      effectiveSort: sortMode,
      effectiveDir: sortMode === "newest" ? "desc" : "asc",
    };
  }, [sortMode, tableSortDir, tableSortField, viewMode]);

  const ownerParam = username ? `&owner=${encodeURIComponent(username)}` : "";
  const cacheKey = `${channelRouteKey(slug)}?page=1&per=${CHANNEL_PAGE_SIZE}&sort=${effectiveSort}&dir=${effectiveDir}${ownerParam}`;
  const initialCached =
    getCachedRoute<ChannelPayload>(cacheKey, { touch: false }) ??
    (effectiveSort === "manual"
      ? getCachedRoute<ChannelPayload>(channelRouteKey(slug), { touch: false })
      : null);

  const [channel, setChannel] = useState<ChannelDetail | null>(
    initialCached?.data.channel ?? null
  );
  const [totalConnections, setTotalConnections] = useState<number>(
    initialCached?.data.totalConnections ??
      initialCached?.data.channel?.blockCount ??
      initialCached?.data.channel?.connections.length ??
      0
  );
  const [loadedPage, setLoadedPage] = useState<number>(
    initialCached?.data.page ?? 1
  );
  const [serverExhausted, setServerExhausted] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const loadingMoreRef = useRef<boolean>(false);
  const loadedPageRef = useRef<number>(initialCached?.data.page ?? 1);
  const totalConnectionsRef = useRef<number>(
    initialCached?.data.totalConnections ??
      initialCached?.data.channel?.blockCount ??
      initialCached?.data.channel?.connections.length ??
      0
  );
  const activeCacheKeyRef = useRef<string>(cacheKey);
  const serverExhaustedRef = useRef<boolean>(false);
  const [loadedSlug, setLoadedSlug] = useState<string | null>(
    initialCached?.data.channel ? slug : null
  );
  const [loadedRequestKey, setLoadedRequestKey] = useState<string | null>(
    initialCached?.data.channel ? `${cacheKey}|0` : null
  );
  const [prevNavState, setPrevNavState] = useState({ cacheKey, slug });
  const [reloadTick, setReloadTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const [refreshingFromArena, setRefreshingFromArena] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const refreshingFromArenaRef = useRef(false);
  const suppressSelfVaultReloadRef = useRef(false);
  const channelRef = useRef<ChannelDetail | null>(channel);

  if (prevNavState.cacheKey !== cacheKey || prevNavState.slug !== slug) {
    const slugChanged = prevNavState.slug !== slug;
    setPrevNavState({ cacheKey, slug });
    const nextCached =
      getCachedRoute<ChannelPayload>(cacheKey, { touch: false }) ??
      (effectiveSort === "manual"
        ? getCachedRoute<ChannelPayload>(channelRouteKey(slug), { touch: false })
        : null);
    if (nextCached?.data.channel) {
      const nextChannel = nextCached.data.channel;
      const nextTotal =
        typeof nextCached.data.totalConnections === "number"
          ? nextCached.data.totalConnections
          : Math.max(nextChannel.blockCount, nextChannel.connections.length);
      const nextPage =
        typeof nextCached.data.page === "number" ? nextCached.data.page : 1;
      const nextExhausted =
        nextChannel.source === "arena_remote"
          ? !nextChannel.hasMoreRemotePages
          : nextChannel.connections.length >= nextTotal;
      setChannel(nextChannel);
      setTotalConnections(nextTotal);
      setLoadedPage(nextPage);
      setServerExhausted(nextExhausted);
      setLoadingMore(false);
      setLoadedSlug(slug);
      setLoadedRequestKey(`${cacheKey}|${reloadTick}`);
      setError(null);
      setRefreshError(null);
      setDbUnavailable(false);
    } else if (slugChanged) {
      setChannel(null);
      setLoadedSlug(null);
      setLoadedRequestKey(null);
      setLoadedPage(1);
      setServerExhausted(false);
      setLoadingMore(false);
      setError(null);
      setRefreshError(null);
      setDbUnavailable(false);
    }
  }

  // Drag-and-drop file upload overlay & overlapping-drop accumulator
  const [isFileDragging, setIsFileDragging] = useState(false);
  const isClient = useIsClient();
  useDismissFloatingLayersOnOpen(isFileDragging);
  const dragDepthRef = useRef(0);
  const activeUploadRef = useRef<{
    inFlight: number;
    total: number;
    completed: number;
    failed: number;
    bytesTotal: number;
    bytesLoadedByFile: Map<string, number>;
    firstError: string | null;
    createdBlockIds: string[];
    lastArenaSync: ArenaSyncFeedback | null;
    authRequired: boolean;
  }>({
    inFlight: 0,
    total: 0,
    completed: 0,
    failed: 0,
    bytesTotal: 0,
    bytesLoadedByFile: new Map(),
    firstError: null,
    createdBlockIds: [],
    lastArenaSync: null,
    authRequired: false,
  });

  // Drag-to-reorder block state (active when sortMode === 'manual')
  const [draggedConnectionId, setDraggedConnectionId] = useState<string | null>(
    null
  );
  const [dragOverConnectionId, setDragOverConnectionId] = useState<
    string | null
  >(null);

  const requestKey = `${cacheKey}|${reloadTick}`;
  const loading = loadedSlug !== slug && !channel && !error;
  const isRefreshing =
    refreshingFromArena ||
    (Boolean(channel) && loadedRequestKey !== requestKey && !error);

  const canContributeChannel =
    channel?.source !== "arena_remote" &&
    (channel?.isOwnChannel !== false || channel?.canAddBlocks === true);

  useChromeChannelContext(canContributeChannel ? (channel?.id ?? null) : null);

  const handleViewModeChange = useCallback(
    (nextMode: ChannelViewMode) => {
      if (viewMode === "grid" || viewMode === "table") {
        lastNonPresentViewRef.current = viewMode;
      }
      if (nextMode === "grid" || nextMode === "table") {
        lastNonPresentViewRef.current = nextMode;
      }
      setViewMode(nextMode);
      const nextUrl = buildUrlWithParams(pathname, {
        view: nextMode === "grid" ? undefined : nextMode,
        sort: sortMode === "manual" ? undefined : sortMode,
      });
      syncUrlInPlace(nextUrl, "replace");
    },
    [pathname, sortMode, viewMode]
  );

  const handleSortModeChange = useCallback(
    (nextSort: ChannelSortMode) => {
      setTableSortField("manual");
      setTableSortDir("asc");
      setSortMode(nextSort);
      const nextUrl = buildUrlWithParams(pathname, {
        view: viewMode === "grid" ? undefined : viewMode,
        sort: nextSort === "manual" ? undefined : nextSort,
      });
      syncUrlInPlace(nextUrl, "replace");
    },
    [pathname, viewMode]
  );

  const handleTableSortChange = useCallback(
    (field: TableSortField, dir: SortDirection) => {
      setTableSortField(field);
      setTableSortDir(dir);
      if (field === "manual" && sortMode !== "manual") {
        setSortMode("manual");
        const nextUrl = buildUrlWithParams(pathname, {
          view: viewMode === "grid" ? undefined : viewMode,
          sort: undefined,
        });
        syncUrlInPlace(nextUrl, "replace");
      }
    },
    [pathname, sortMode, viewMode]
  );

  const loadChannel = useCallback(() => {
    invalidateRouteCache(channelRouteKey(slug));
    setReloadTick((t) => t + 1);
  }, [slug]);

  const handleRefreshFromArena = useCallback(async () => {
    if (refreshingFromArenaRef.current) return;
    refreshingFromArenaRef.current = true;
    setRefreshingFromArena(true);
    setRefreshError(null);

    try {
      const res = await fetch(
        `/api/channels/${encodeURIComponent(slug)}/refresh`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            sort: effectiveSort,
            dir: effectiveDir,
            per: CHANNEL_PAGE_SIZE,
            ownerHint: username || undefined,
          }),
        }
      );

      if (res.status === 401) {
        promptSignIn("refresh this board from Are.na");
        return;
      }

      const payload = (await res.json().catch(() => null)) as
        | ChannelPayload
        | null;

      if (!res.ok || !payload?.channel) {
        const message =
          payload?.error ?? "Unable to refresh this board from Are.na.";
        setRefreshError(message);
        emitArenaSyncToast({
          status: "error",
          action: "updated",
          channelTitle: channelRef.current?.title,
          reason: message,
        });
        return;
      }

      const nextChannel = payload.channel;
      const nextTotal =
        typeof payload.totalConnections === "number"
          ? payload.totalConnections
          : Math.max(nextChannel.blockCount, nextChannel.connections.length);
      const nextPage = typeof payload.page === "number" ? payload.page : 1;
      const nextExhausted =
        nextChannel.source === "arena_remote"
          ? !nextChannel.hasMoreRemotePages
          : nextChannel.connections.length >= nextTotal;

      setDbUnavailable(false);
      setError(null);
      setRefreshError(null);
      setChannel(nextChannel);
      setTotalConnections(nextTotal);
      totalConnectionsRef.current = nextTotal;
      setLoadedPage(nextPage);
      loadedPageRef.current = nextPage;
      setServerExhausted(nextExhausted);
      serverExhaustedRef.current = nextExhausted;
      setLoadingMore(false);
      loadingMoreRef.current = false;
      setLoadedSlug(slug);
      setLoadedRequestKey(`${activeCacheKeyRef.current}|${reloadTick}`);

      // Notify sibling views/tabs while suppressing redundant reload of this workspace
      suppressSelfVaultReloadRef.current = true;
      try {
        emitVaultMutation({
          kind: "sync-completed",
          channelId: nextChannel.id,
          channelSlug: nextChannel.slug,
        });
      } finally {
        suppressSelfVaultReloadRef.current = false;
      }

      setCachedRoute(activeCacheKeyRef.current, {
        channel: nextChannel,
        totalConnections: nextTotal,
        page: nextPage,
        per: payload.per ?? CHANNEL_PAGE_SIZE,
      });

      emitArenaSyncToast({
        status: "synced",
        action: "updated",
        channelTitle: nextChannel.title,
        reason:
          payload.refreshSummary?.message ?? "Board refreshed from Are.na.",
      });
    } catch {
      const message = "Network error while refreshing from Are.na.";
      setRefreshError(message);
      emitArenaSyncToast({
        status: "error",
        action: "updated",
        channelTitle: channelRef.current?.title,
        reason: message,
      });
    } finally {
      refreshingFromArenaRef.current = false;
      setRefreshingFromArena(false);
    }
  }, [effectiveDir, effectiveSort, promptSignIn, reloadTick, slug, username]);

  useEffect(() => {
    activeCacheKeyRef.current = cacheKey;
  }, [cacheKey]);

  useEffect(() => {
    serverExhaustedRef.current = serverExhausted;
  }, [serverExhausted]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const key = `${channelRouteKey(slug)}?page=1&per=${CHANNEL_PAGE_SIZE}&sort=${effectiveSort}&dir=${effectiveDir}${ownerParam}`;
    const currentReqKey = `${key}|${reloadTick}`;
    activeCacheKeyRef.current = key;
    loadedPageRef.current = 1;
    loadingMoreRef.current = false;

    const applyPayload = (data: ChannelPayload) => {
      if (cancelled || !data.channel) return;
      const nextTotal =
        typeof data.totalConnections === "number"
          ? data.totalConnections
          : Math.max(data.channel.blockCount, data.channel.connections.length);
      const nextPage = typeof data.page === "number" ? data.page : 1;
      const nextExhausted =
        data.channel.source === "arena_remote"
          ? !data.channel.hasMoreRemotePages
          : data.channel.connections.length >= nextTotal;
      setDbUnavailable(false);
      setError(null);
      setChannel(data.channel);
      setTotalConnections(nextTotal);
      totalConnectionsRef.current = nextTotal;
      setLoadedPage(nextPage);
      loadedPageRef.current = nextPage;
      setServerExhausted(nextExhausted);
      serverExhaustedRef.current = nextExhausted;
      setLoadingMore(false);
      loadingMoreRef.current = false;
      setLoadedSlug(slug);
      setLoadedRequestKey(currentReqKey);
    };

    const fetcher = async (): Promise<ChannelPayload> => {
      const data = await fetchJsonRoute<ChannelPayload>(key);
      if (!data.channel) {
        throw new RouteFetchError(data.error ?? "Channel not found.", {
          status: 404,
        });
      }
      return data;
    };

    const cached = getCachedRoute<ChannelPayload>(key, { touch: true });
    if (cached?.data.channel && reloadTick === 0) {
      if (Date.now() - cached.fetchedAt >= ROUTE_CACHE_DEFAULT_STALE_MS) {
        void fetchRouteSWR<ChannelPayload>(key, fetcher, {
          signal: controller.signal,
          onUpdate: applyPayload,
        }).catch(() => undefined);
      }

      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    fetchRouteSWR<ChannelPayload>(key, fetcher, {
      force: reloadTick > 0,
      signal: controller.signal,
      onUpdate: applyPayload,
    })
      .then((data) => {
        applyPayload(data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof RouteFetchError) {
          setDbUnavailable(err.dbUnavailable);
          setError(err.message);
        } else {
          setDbUnavailable(false);
          setError("Unable to load channel.");
        }
        setChannel(null);
        setLoadedSlug(slug);
        setLoadedRequestKey(currentReqKey);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [slug, ownerParam, effectiveSort, effectiveDir, reloadTick]);

  // Automatic silent single-board live refresh on full page load / browser reload
  // so mirrored channels (including collaborative boards) are never stale after refresh.
  useEffect(() => {
    if (
      !authenticated ||
      !arenaConnection?.connected ||
      !channel ||
      channel.source === "arena_remote"
    ) {
      return;
    }
    const isArenaLinked =
      typeof channel.arenaChannelId === "number" || Boolean(channel.arenaSlug);
    if (!isArenaLinked) {
      return;
    }
    const targetSlug = channel.slug || slug;
    if (
      !consumeInitialDocumentRefresh(
        `channel:${targetSlug.toLowerCase()}`,
        pathname
      )
    ) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const capturedCacheKey = activeCacheKeyRef.current;

    void runChannelPageRefreshSync({
      slug: targetSlug,
      ownerHint: username || undefined,
      sort: effectiveSort,
      dir: effectiveDir,
      per: CHANNEL_PAGE_SIZE,
      authenticated,
      arenaConnected: Boolean(arenaConnection?.connected),
      isArenaLinked: true,
      signal: controller.signal,
    }).then((result) => {
      if (cancelled || !result.payload?.channel) return;
      const payload = result.payload;
      const nextChannel = payload.channel;
      if (!nextChannel) return;

      const nextTotal =
        typeof payload.totalConnections === "number"
          ? payload.totalConnections
          : Math.max(nextChannel.blockCount, nextChannel.connections.length);
      const nextPage = typeof payload.page === "number" ? payload.page : 1;
      const nextExhausted =
        nextChannel.source === "arena_remote"
          ? !nextChannel.hasMoreRemotePages
          : nextChannel.connections.length >= nextTotal;

      setChannel(nextChannel);
      setTotalConnections(nextTotal);
      totalConnectionsRef.current = nextTotal;
      setLoadedPage(nextPage);
      loadedPageRef.current = nextPage;
      setServerExhausted(nextExhausted);
      serverExhaustedRef.current = nextExhausted;
      setLoadedSlug(slug);
      setLoadedRequestKey(`${capturedCacheKey}|${reloadTick}`);

      suppressSelfVaultReloadRef.current = true;
      try {
        emitVaultMutation({
          kind: "sync-completed",
          channelId: nextChannel.id,
          channelSlug: nextChannel.slug,
        });
      } finally {
        suppressSelfVaultReloadRef.current = false;
      }

      setCachedRoute(capturedCacheKey, {
        channel: nextChannel,
        totalConnections: nextTotal,
        page: nextPage,
        per: payload.per ?? CHANNEL_PAGE_SIZE,
      });
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    arenaConnection?.connected,
    authenticated,
    channel,
    effectiveDir,
    effectiveSort,
    pathname,
    reloadTick,
    slug,
    username,
  ]);

  useEffect(() => {
    const unsubCreated = subscribeBlockCreatedEvent((detail) => {
      if (!channel?.id) return;
      if (!detail.channelIds.includes(channel.id)) return;
      if (detail.connection && detail.connection.channelId === channel.id) {
        const nextConn = detail.connection;
        if (effectiveSort !== "manual" && effectiveSort !== "newest") {
          if (effectiveSort === "oldest") {
            setChannel((prev) => {
              if (!prev || prev.id !== channel.id) return prev;
              if (
                prev.connections.some(
                  (c) => c.connectionId === nextConn.connectionId
                )
              ) {
                return prev;
              }
              const nextTotal = totalConnectionsRef.current + 1;
              totalConnectionsRef.current = nextTotal;
              setTotalConnections(nextTotal);
              return {
                ...prev,
                blockCount: prev.blockCount + 1,
                connections: serverExhaustedRef.current
                  ? [...prev.connections, nextConn]
                  : prev.connections,
              };
            });
            return;
          }
          loadChannel();
          return;
        }
        setChannel((prev) => {
          if (!prev || prev.id !== channel.id) return prev;
          if (
            prev.connections.some(
              (c) => c.connectionId === nextConn.connectionId
            )
          ) {
            return prev;
          }
          const nextTotal = totalConnectionsRef.current + 1;
          totalConnectionsRef.current = nextTotal;
          setTotalConnections(nextTotal);
          return {
            ...prev,
            blockCount: prev.blockCount + 1,
            connections: [nextConn, ...prev.connections],
          };
        });
      } else {
        loadChannel();
      }
    });

    const unsubVault = subscribeVaultMutation((event) => {
      if (event.kind === "block-created") return;
      if (suppressSelfVaultReloadRef.current && event.kind === "sync-completed") {
        return;
      }
      if (
        (event.kind === "channel-deleted" || event.kind === "mirror-removed") &&
        ((event.channelId && event.channelId === channel?.id) ||
          (event.channelSlug && event.channelSlug === slug))
      ) {
        router.push("/");
        return;
      }
      if (
        event.kind === "block-updated" ||
        event.kind === "block-deleted" ||
        event.kind === "connection-changed" ||
        event.kind === "channel-updated" ||
        event.kind === "sync-completed"
      ) {
        loadChannel();
      }
    });

    return () => {
      unsubCreated();
      unsubVault();
    };
  }, [channel?.id, effectiveSort, loadChannel, router, slug]);

  // Trust server-side global ordering directly (no client-side re-sorting over partial pages)
  const connections = useMemo(
    () => channel?.connections ?? [],
    [channel?.connections]
  );

  useEffect(() => {
    if (channel?.connections?.length) {
      seedBlockPreviews(channel.connections.map((c) => c.block));
    }
  }, [channel?.connections]);

  const connectionsBatch = useInfiniteScrollBatch(
    connections.length,
    Math.max(DEFAULT_GRID_PAGE_SIZE, CHANNEL_PAGE_SIZE),
    `${slug}|${effectiveSort}|${effectiveDir}|${viewMode}|${reloadTick}`,
    viewMode !== "present" && !loading
  );

  const visibleConnections = useMemo(
    () => connections.slice(0, connectionsBatch.visibleCount),
    [connections, connectionsBatch.visibleCount]
  );

  const hasMoreServerPages =
    !loading &&
    !serverExhausted &&
    (channel?.source === "arena_remote"
      ? Boolean(channel.hasMoreRemotePages)
      : (channel?.connections.length ?? 0) < totalConnections);
  const hasMoreConnections = connectionsBatch.hasMore || hasMoreServerPages;

  const loadNextServerPage = useCallback(async () => {
    if (loadingMoreRef.current) return;
    const currentChannel = channelRef.current;
    if (!currentChannel) return;
    const isRemote = currentChannel.source === "arena_remote";
    if (!isRemote && currentChannel.connections.length >= totalConnectionsRef.current) {
      setServerExhausted(true);
      serverExhaustedRef.current = true;
      return;
    }

    const requestCacheKey = cacheKey;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const nextPage = loadedPageRef.current + 1;
    try {
      const nextUrl = `${channelRouteKey(slug)}?page=${nextPage}&per=${CHANNEL_PAGE_SIZE}&sort=${effectiveSort}&dir=${effectiveDir}${ownerParam}`;
      const data = await fetchJsonRoute<ChannelPayload>(nextUrl);
      if (activeCacheKeyRef.current !== requestCacheKey) {
        return;
      }
      const incoming = data.channel?.connections ?? [];
      const nextTotal =
        typeof data.totalConnections === "number"
          ? data.totalConnections
          : totalConnectionsRef.current;

      setTotalConnections(nextTotal);
      totalConnectionsRef.current = nextTotal;
      setLoadedPage(nextPage);
      loadedPageRef.current = nextPage;

      if (incoming.length === 0) {
        setServerExhausted(true);
        serverExhaustedRef.current = true;
        return;
      }

      setChannel((prev) => {
        if (
          !prev ||
          prev.slug !== currentChannel.slug ||
          activeCacheKeyRef.current !== requestCacheKey
        ) {
          return prev;
        }
        const existingIds = new Set(prev.connections.map((c) => c.connectionId));
        const appended = incoming.filter((c) => !existingIds.has(c.connectionId));
        if (appended.length === 0) {
          setServerExhausted(true);
          serverExhaustedRef.current = true;
          return prev;
        }
        const mergedConnections = [...prev.connections, ...appended];
        const nextHasMoreRemote =
          prev.source === "arena_remote"
            ? Boolean(data.channel?.hasMoreRemotePages)
            : undefined;
        const nextChannel: ChannelDetail = {
          ...prev,
          hasMoreRemotePages: nextHasMoreRemote,
          connections: mergedConnections,
        };
        setCachedRoute(requestCacheKey, {
          channel: nextChannel,
          totalConnections: nextTotal,
          page: nextPage,
          per: CHANNEL_PAGE_SIZE,
        });
        if (
          (prev.source === "arena_remote" && !nextHasMoreRemote) ||
          (prev.source !== "arena_remote" &&
            (incoming.length < CHANNEL_PAGE_SIZE ||
              mergedConnections.length >= nextTotal))
        ) {
          setServerExhausted(true);
          serverExhaustedRef.current = true;
        }
        return nextChannel;
      });
    } catch {
      // Allow subsequent intersection to retry
    } finally {
      if (activeCacheKeyRef.current === requestCacheKey) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [cacheKey, effectiveDir, effectiveSort, ownerParam, slug]);

  const handleLoadMoreConnections = useCallback(() => {
    if (connectionsBatch.hasMore) {
      connectionsBatch.loadMore();
      return;
    }
    if (hasMoreServerPages) {
      void loadNextServerPage().then(() => {
        connectionsBatch.loadMore();
      });
    }
  }, [connectionsBatch, hasMoreServerPages, loadNextServerPage]);

  const siblingBlockIds = useMemo(
    () =>
      connections
        .filter((c) => c.block.type !== "Channel")
        .map((c) => c.blockId),
    [connections]
  );

  const isOwnChannel =
    channel?.source !== "arena_remote" && channel?.isOwnChannel !== false;
  const canContribute =
    isOwnChannel ||
    (channel?.source !== "arena_remote" && channel?.canAddBlocks === true);
  const connectionsRef = useRef<ConnectionWithBlock[]>(connections);
  const siblingBlockIdsRef = useRef<string[]>(siblingBlockIds);
  const draggedConnectionIdRef = useRef<string | null>(draggedConnectionId);
  const dragOverConnectionIdRef = useRef<string | null>(dragOverConnectionId);

  useEffect(() => {
    connectionsRef.current = connections;
    siblingBlockIdsRef.current = siblingBlockIds;
    channelRef.current = channel;
  }, [connections, siblingBlockIds, channel]);

  useEffect(() => {
    draggedConnectionIdRef.current = draggedConnectionId;
    dragOverConnectionIdRef.current = dragOverConnectionId;
  }, [draggedConnectionId, dragOverConnectionId]);

  const handleOpenBlock = useCallback(
    (blockOrId: BlockSummary | string) => {
      const ids = siblingBlockIdsRef.current;
      if (typeof blockOrId === "string") {
        const match = connectionsRef.current.find(
          (c) => c.blockId === blockOrId
        )?.block;
        openBlockModal(blockOrId, ids, loadChannel, match);
      } else {
        openBlockModal(blockOrId.id, ids, loadChannel, blockOrId);
      }
    },
    [loadChannel, openBlockModal]
  );

  const handleNavigateChannel = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router]
  );

  const handleChannelUpdated = (updated: ChannelSummary) => {
    invalidateRouteCache("/api/channels");
    invalidateRouteCache("/api/feed");
    invalidateRouteCache("/api/users");
    setChannel((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...updated };
      setCachedRoute(
        `${channelRouteKey(updated.slug)}?page=1&per=${CHANNEL_PAGE_SIZE}&sort=${effectiveSort}&dir=${effectiveDir}`,
        {
          channel: next,
          totalConnections: totalConnectionsRef.current,
          page: loadedPageRef.current,
          per: CHANNEL_PAGE_SIZE,
        }
      );
      return next;
    });
    if (updated.slug !== slug) {
      router.replace(`/${updated.ownerUsername}/${updated.slug}`);
    }
  };

  const handleBlockAdded = useCallback(
    (
      conn: ConnectionWithBlock,
      options?: { skipCacheInvalidation?: boolean }
    ) => {
      if (!options?.skipCacheInvalidation) {
        emitVaultMutation({
          kind: "block-created",
          channelId: conn.channelId,
          channelSlug: slug,
          blockId: conn.blockId,
        });
      }
      if (effectiveSort === "oldest") {
        setChannel((prev) => {
          if (!prev) return prev;
          if (
            prev.connections.some(
              (existing) => existing.connectionId === conn.connectionId
            )
          ) {
            return prev;
          }
          const nextTotal = totalConnectionsRef.current + 1;
          totalConnectionsRef.current = nextTotal;
          setTotalConnections(nextTotal);
          const next = {
            ...prev,
            blockCount: prev.blockCount + 1,
            connections: serverExhaustedRef.current
              ? [...prev.connections, conn]
              : prev.connections,
          };
          setCachedRoute(cacheKey, {
            channel: next,
            totalConnections: nextTotal,
            page: loadedPageRef.current,
            per: CHANNEL_PAGE_SIZE,
          });
          return next;
        });
        return;
      }
      if (effectiveSort !== "manual" && effectiveSort !== "newest") {
        loadChannel();
        return;
      }
      setChannel((prev) => {
        if (!prev) return prev;
        if (
          prev.connections.some(
            (existing) => existing.connectionId === conn.connectionId
          )
        ) {
          return prev;
        }
        const nextTotal = totalConnectionsRef.current + 1;
        totalConnectionsRef.current = nextTotal;
        setTotalConnections(nextTotal);
        const next = {
          ...prev,
          blockCount: prev.blockCount + 1,
          connections: [conn, ...prev.connections],
        };
        setCachedRoute(cacheKey, {
          channel: next,
          totalConnections: nextTotal,
          page: loadedPageRef.current,
          per: CHANNEL_PAGE_SIZE,
        });
        return next;
      });
    },
    [cacheKey, effectiveSort, loadChannel, slug]
  );

  const handleDisconnect = useCallback(
    async (connectionId: string) => {
      if (!isOwnChannel) return;
      if (!authenticated) {
        promptSignIn("disconnect blocks from this channel");
        return;
      }
      const res = await fetch(
        `/api/connections?connectionId=${encodeURIComponent(connectionId)}`,
        { method: "DELETE" }
      );
      if (res.status === 401) {
        promptSignIn("disconnect blocks from this channel");
        return;
      }
      if (res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          arenaSync?: ArenaSyncFeedback;
        };
        emitArenaSyncToast(payload.arenaSync);
        const disconnectedBlockId =
          connectionsRef.current.find((c) => c.connectionId === connectionId)
            ?.blockId ?? null;
        emitVaultMutation({
          kind: "connection-changed",
          channelId: channelRef.current?.id ?? null,
          channelSlug: slug,
          blockId: disconnectedBlockId,
        });
        setChannel((prev) => {
          if (!prev) return prev;
          const nextTotal = Math.max(0, totalConnectionsRef.current - 1);
          totalConnectionsRef.current = nextTotal;
          setTotalConnections(nextTotal);
          const next = {
            ...prev,
            blockCount: Math.max(0, prev.blockCount - 1),
            connections: prev.connections.filter(
              (c) => c.connectionId !== connectionId
            ),
          };
          setCachedRoute(cacheKey, {
            channel: next,
            totalConnections: nextTotal,
            page: loadedPageRef.current,
            per: CHANNEL_PAGE_SIZE,
          });
          return next;
        });
      }
    },
    [authenticated, cacheKey, isOwnChannel, promptSignIn, slug]
  );

  const handleTogglePin = useCallback(
    async (conn: ConnectionWithBlock) => {
      if (!isOwnChannel) return;
      if (!authenticated) {
        promptSignIn("pin or unpin blocks");
        return;
      }
      const res = await fetch("/api/connections", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connectionId: conn.connectionId,
          isPinned: !conn.isPinned,
        }),
      });
      if (res.status === 401) {
        promptSignIn("pin or unpin blocks");
        return;
      }
      if (res.ok) {
        emitVaultMutation({
          kind: "connection-changed",
          channelId: conn.channelId,
          channelSlug: slug,
          blockId: conn.blockId,
        });
        loadChannel();
      }
    },
    [authenticated, isOwnChannel, loadChannel, promptSignIn, slug]
  );

  const handleCardTogglePin = useCallback(
    (connectionId: string) => {
      const match = connectionsRef.current.find(
        (c) => c.connectionId === connectionId
      );
      if (match) {
        void handleTogglePin(match);
      }
    },
    [handleTogglePin]
  );

  const handleCardDisconnect = useCallback(
    (connectionId: string) => {
      void handleDisconnect(connectionId);
    },
    [handleDisconnect]
  );

  const handleReorderDrop = useCallback(
    async (targetConnectionId: string) => {
      const currentDraggedId = draggedConnectionIdRef.current;
      const currentChannel = channelRef.current;
      if (!isOwnChannel) {
        setDraggedConnectionId(null);
        setDragOverConnectionId(null);
        return;
      }
      if (!authenticated) {
        setDraggedConnectionId(null);
        setDragOverConnectionId(null);
        promptSignIn("reorder blocks in this channel");
        return;
      }
      if (
        effectiveSort !== "manual" ||
        !currentChannel ||
        !currentDraggedId ||
        currentDraggedId === targetConnectionId
      ) {
        setDraggedConnectionId(null);
        setDragOverConnectionId(null);
        return;
      }

      const list = [...currentChannel.connections];
      const fromIndex = list.findIndex(
        (c) => c.connectionId === currentDraggedId
      );
      const toIndex = list.findIndex(
        (c) => c.connectionId === targetConnectionId
      );
      if (fromIndex === -1 || toIndex === -1) {
        setDraggedConnectionId(null);
        setDragOverConnectionId(null);
        return;
      }

      const [moved] = list.splice(fromIndex, 1);
      list.splice(toIndex, 0, moved);

      const prevItem = list[toIndex - 1];
      const nextItem = list[toIndex + 1];
      let newPosition: number;
      if (prevItem && nextItem) {
        newPosition = (prevItem.position + nextItem.position) / 2;
      } else if (nextItem) {
        newPosition = nextItem.position - 1000;
      } else if (prevItem) {
        newPosition = prevItem.position + 1000;
      } else {
        newPosition = 1000;
      }

      const updatedMoved = { ...moved, position: newPosition };
      list[toIndex] = updatedMoved;

      setChannel({ ...currentChannel, connections: list });
      setDraggedConnectionId(null);
      setDragOverConnectionId(null);

      try {
        const res = await fetch("/api/connections", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            connectionId: moved.connectionId,
            position: newPosition,
          }),
        });
        if (!res.ok) {
          loadChannel();
          return;
        }
        setCachedRoute(cacheKey, {
          channel: { ...currentChannel, connections: list },
          totalConnections: totalConnectionsRef.current,
          page: loadedPageRef.current,
          per: CHANNEL_PAGE_SIZE,
        });
      } catch {
        loadChannel();
      }
    },
    [
      authenticated,
      cacheKey,
      effectiveSort,
      isOwnChannel,
      loadChannel,
      promptSignIn,
    ]
  );

  const handleCardDragStart = useCallback(
    (e: React.DragEvent, connectionId: string) => {
      if (!isOwnChannel || effectiveSort !== "manual") return;
      e.dataTransfer.effectAllowed = "move";
      draggedConnectionIdRef.current = connectionId;
      setDraggedConnectionId(connectionId);
    },
    [effectiveSort, isOwnChannel]
  );

  const handleCardDragOver = useCallback(
    (e: React.DragEvent, connectionId: string) => {
      if (
        isOwnChannel &&
        effectiveSort === "manual" &&
        draggedConnectionIdRef.current
      ) {
        e.preventDefault();
        if (dragOverConnectionIdRef.current !== connectionId) {
          dragOverConnectionIdRef.current = connectionId;
          setDragOverConnectionId(connectionId);
        }
      }
    },
    [effectiveSort, isOwnChannel]
  );

  const handleCardDragLeave = useCallback((connectionId: string) => {
    if (dragOverConnectionIdRef.current === connectionId) {
      dragOverConnectionIdRef.current = null;
      setDragOverConnectionId(null);
    }
  }, []);

  const handleCardDrop = useCallback(
    (e: React.DragEvent, connectionId: string) => {
      if (
        isOwnChannel &&
        effectiveSort === "manual" &&
        draggedConnectionIdRef.current
      ) {
        e.preventDefault();
        e.stopPropagation();
        void handleReorderDrop(connectionId);
      }
    },
    [effectiveSort, handleReorderDrop, isOwnChannel]
  );

  // Guarantee the full-screen drop veil never gets stuck on drop/dragend/blur
  useEffect(() => {
    const resetDragState = () => {
      dragDepthRef.current = 0;
      setIsFileDragging(false);
    };
    window.addEventListener("drop", resetDragState);
    window.addEventListener("dragend", resetDragState);
    window.addEventListener("blur", resetDragState);
    return () => {
      window.removeEventListener("drop", resetDragState);
      window.removeEventListener("dragend", resetDragState);
      window.removeEventListener("blur", resetDragState);
    };
  }, []);

  const handleUploadFiles = useCallback(
    async (files: FileList | File[]) => {
      dragDepthRef.current = 0;
      setIsFileDragging(false);

      const currentChannel = channelRef.current;
      const droppedFiles = Array.from(files);
      if (!canContribute || droppedFiles.length === 0 || !currentChannel) {
        return;
      }

      if (!authenticated) {
        promptSignIn("upload files to this channel");
        return;
      }

      const batch = activeUploadRef.current;
      cancelUploadToastDismiss();

      const batchBytes = droppedFiles.reduce(
        (sum, f) => sum + Math.max(0, f.size),
        0
      );
      if (batch.inFlight === 0) {
        batch.total = droppedFiles.length;
        batch.completed = 0;
        batch.failed = 0;
        batch.bytesTotal = batchBytes;
        batch.bytesLoadedByFile.clear();
        batch.firstError = null;
        batch.createdBlockIds = [];
        batch.lastArenaSync = null;
        batch.authRequired = false;
      } else {
        batch.total += droppedFiles.length;
        batch.bytesTotal += batchBytes;
      }
      batch.inFlight += 1;

      const sumLoadedBytes = () => {
        let total = 0;
        for (const v of batch.bytesLoadedByFile.values()) {
          total += v;
        }
        return total;
      };

      const batchSeed = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      let lastToastEmitAt = 0;

      publishUploadToast({
        active: true,
        total: batch.total,
        completed: batch.completed,
        failed: batch.failed,
        bytesLoaded: sumLoadedBytes(),
        bytesTotal: batch.bytesTotal,
        currentFileName: droppedFiles[0]?.name ?? null,
        errorMessage: batch.firstError,
      });

      try {
        const results = await runBoundedQueue(
          droppedFiles,
          DEFAULT_UPLOAD_CONCURRENCY,
          async (file, fileIndex) => {
            const fileKey = `${batchSeed}:${fileIndex}:${file.name}:${file.size}`;
            const validationError = validateUploadFile(file);
            if (validationError) {
              batch.failed += 1;
              batch.bytesLoadedByFile.set(fileKey, Math.max(0, file.size));
              if (!batch.firstError) batch.firstError = validationError;
              publishUploadToast({
                active: true,
                total: batch.total,
                completed: batch.completed,
                failed: batch.failed,
                bytesLoaded: sumLoadedBytes(),
                bytesTotal: batch.bytesTotal,
                currentFileName: file.name,
                errorMessage: batch.firstError,
              });
              return;
            }

            try {
              const parsed = await streamUploadFileWithProgress<{
                connection?: ConnectionWithBlock;
                arenaSync?: ArenaSyncFeedback;
                error?: string;
              }>({
                file,
                channelId: currentChannel.id,
                onProgress: (loaded) => {
                  batch.bytesLoadedByFile.set(fileKey, loaded);
                  const now = Date.now();
                  if (now - lastToastEmitAt >= 90) {
                    lastToastEmitAt = now;
                    publishUploadToast({
                      active: true,
                      total: batch.total,
                      completed: batch.completed,
                      failed: batch.failed,
                      bytesLoaded: sumLoadedBytes(),
                      bytesTotal: batch.bytesTotal,
                      currentFileName: file.name,
                      errorMessage: batch.firstError,
                    });
                  }
                },
              });

              if (parsed.status === 401) {
                batch.authRequired = true;
                batch.failed += 1;
                return;
              }
              if (parsed.ok && parsed.data?.connection) {
                batch.completed += 1;
                batch.bytesLoadedByFile.set(fileKey, Math.max(0, file.size));
                batch.createdBlockIds.push(parsed.data.connection.block.id);
                if (parsed.data.arenaSync) {
                  batch.lastArenaSync = parsed.data.arenaSync;
                }
                handleBlockAdded(parsed.data.connection, {
                  skipCacheInvalidation: true,
                });
                publishUploadToast({
                  active: true,
                  total: batch.total,
                  completed: batch.completed,
                  failed: batch.failed,
                  bytesLoaded: sumLoadedBytes(),
                  bytesTotal: batch.bytesTotal,
                  currentFileName: file.name,
                  errorMessage: batch.firstError,
                });
              } else {
                batch.failed += 1;
                batch.bytesLoadedByFile.set(fileKey, Math.max(0, file.size));
                if (!batch.firstError) {
                  batch.firstError =
                    parsed.error ?? `Failed to upload ${file.name}.`;
                }
                publishUploadToast({
                  active: true,
                  total: batch.total,
                  completed: batch.completed,
                  failed: batch.failed,
                  bytesLoaded: sumLoadedBytes(),
                  bytesTotal: batch.bytesTotal,
                  currentFileName: file.name,
                  errorMessage: batch.firstError,
                });
              }
            } catch {
              batch.failed += 1;
              batch.bytesLoadedByFile.set(fileKey, Math.max(0, file.size));
              if (!batch.firstError) {
                batch.firstError = `Network error uploading ${file.name}.`;
              }
              publishUploadToast({
                active: true,
                total: batch.total,
                completed: batch.completed,
                failed: batch.failed,
                bytesLoaded: sumLoadedBytes(),
                bytesTotal: batch.bytesTotal,
                currentFileName: file.name,
                errorMessage: batch.firstError,
              });
            }
          }
        );

        for (const item of results) {
          if (!item.ok) {
            batch.failed += 1;
            if (!batch.firstError) {
              batch.firstError =
                item.error instanceof Error
                  ? item.error.message
                  : "Unexpected error uploading file.";
            }
          }
        }
      } finally {
        batch.inFlight = Math.max(0, batch.inFlight - 1);
      }

      if (batch.inFlight > 0) {
        return;
      }

      const finalTotal = batch.total;
      const finalCompleted = batch.completed;
      const finalFailed = batch.failed;
      const finalError = batch.firstError;
      const finalBlockIds = [...batch.createdBlockIds];
      const finalArenaSync = batch.lastArenaSync;
      const finalAuthRequired = batch.authRequired;

      batch.total = 0;
      batch.completed = 0;
      batch.failed = 0;
      batch.bytesTotal = 0;
      batch.bytesLoadedByFile.clear();
      batch.firstError = null;
      batch.createdBlockIds = [];
      batch.lastArenaSync = null;
      batch.authRequired = false;

      if (finalAuthRequired) {
        dismissUploadToast();
        promptSignIn("upload files to this channel");
        return;
      }

      if (finalBlockIds.length > 0) {
        emitVaultMutation({
          kind: "block-created",
          channelId: currentChannel.id,
          channelSlug: slug,
          blockIds: finalBlockIds,
        });
        emitArenaSyncToast(finalArenaSync);
      }

      publishUploadToast({
        active: false,
        total: finalTotal,
        completed: finalCompleted,
        failed: finalFailed,
        currentFileName: null,
        errorMessage: finalError,
      });

      if (finalFailed === 0 && finalCompleted > 0) {
        scheduleUploadToastDismiss(2200);
      }
    },
    [authenticated, canContribute, handleBlockAdded, promptSignIn, slug]
  );

  // Full-channel drag-and-drop file upload handlers (zero 60Hz setState in dragover)
  const handleCanvasDragEnter = (e: React.DragEvent) => {
    if (!canContribute || !hasDraggedFiles(e.dataTransfer)) return;
    dragDepthRef.current += 1;
    if (dragDepthRef.current === 1) {
      setIsFileDragging(true);
    }
  };

  const handleCanvasDragOver = (e: React.DragEvent) => {
    if (!canContribute || !hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleCanvasDragLeave = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsFileDragging(false);
    }
  };

  const handleCanvasDrop = (e: React.DragEvent) => {
    dragDepthRef.current = 0;
    setIsFileDragging(false);
    if (
      !canContribute ||
      !e.dataTransfer.files ||
      e.dataTransfer.files.length === 0 ||
      !channel
    ) {
      return;
    }
    e.preventDefault();
    void handleUploadFiles(e.dataTransfer.files);
  };

  return (
    <div
      className="relative min-h-screen bg-arena-bg text-arena-fg"
      onDragEnter={handleCanvasDragEnter}
      onDragOver={handleCanvasDragOver}
      onDragLeave={handleCanvasDragLeave}
      onDrop={handleCanvasDrop}
    >
      {/* Drag-and-drop Upload Veil — Portaled at z-[58], clears desktop header */}
      {isClient &&
        createPortal(
          <AnimatePresence>
            {isFileDragging && (
              <motion.div
                key="channel-drag-upload-veil"
                variants={backdropVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
                className="pointer-events-none fixed inset-4 z-[58] flex items-center justify-center rounded-[var(--arena-radius-2)] border-2 border-dashed border-arena-fg bg-arena-bg/92 min-[521px]:top-[67px]"
              >
                <div className="flex max-w-md flex-col items-center gap-2 px-6 text-center">
                  <Upload className="h-6 w-6 text-arena-fg" aria-hidden="true" />
                  <p className="text-sm font-medium text-arena-fg">
                    Drop files to upload to {channel?.title ?? "this channel"}
                  </p>
                  <p className="text-xs text-arena-fg-muted">
                    Images (PNG, JPEG, WebP, GIF, AVIF, JXL, TIFF, PSD, HEIC, SVG), Video, Audio, PDF, 3D, Fonts, Data &amp; Archives · up to 500 MB
                  </p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}

      <main className="arena-page-shell">
        {loading ? (
          <p className="py-16 text-center text-sm text-arena-fg-muted">
            Loading channel...
          </p>
        ) : dbUnavailable || error || !channel ? (
          <div className="mx-auto my-12 max-w-lg rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-8">
            <h1 className="text-lg font-medium text-arena-fg">
              {dbUnavailable ? "PostgreSQL not connected" : "Channel unavailable"}
            </h1>
            <p className="mt-2 text-sm text-arena-fg-secondary">
              {error ?? "Channel could not be found."}
            </p>
            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={loadChannel}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
              <Link
                href="/"
                className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg"
              >
                Back to Feed
              </Link>
            </div>
          </div>
        ) : (
          <>
            <ChannelHeader
              channel={channel}
              viewMode={viewMode}
              sortMode={sortMode}
              onViewModeChange={handleViewModeChange}
              onSortModeChange={handleSortModeChange}
              onChannelUpdated={handleChannelUpdated}
              onChannelMirrored={loadChannel}
              onRefreshFromArena={handleRefreshFromArena}
              refreshingFromArena={refreshingFromArena}
              refreshError={refreshError}
              onChannelDeleted={() => {
                invalidateRouteCache(channelRouteKey(slug));
                invalidateRouteCache("/api/channels");
                invalidateRouteCache("/api/feed");
                invalidateRouteCache("/api/users");
                invalidateRouteCache("/api/sync/status");
                invalidateRouteCache("/api/sync/quota");
                router.push("/");
              }}
            />

            {/* VIEW 1 & 2: GRID / TABLE */}
            {viewMode !== "present" && (
              <SmoothViewStage
                viewKey={viewMode}
                dimmed={isRefreshing}
                className={cn(isRefreshing && "opacity-65")}
              >
                {viewMode === "grid" ? (
                  <section
                    className="pt-8"
                    aria-label="Channel block grid"
                    aria-busy={isRefreshing || undefined}
                  >
                    <div className="arena-block-grid">
                      {canContribute && (
                        <AddBlockCard
                          channelId={channel.id}
                          onBlockAdded={handleBlockAdded}
                          onUploadFiles={(files) => void handleUploadFiles(files)}
                        />
                      )}

                      {visibleConnections.map((conn, idx) => {
                        const linkedChannel =
                          conn.block.type === "Channel"
                            ? conn.block.linkedChannel
                            : null;
                        const linkedPrefetchKey = linkedChannel
                          ? `${channelRouteKey(linkedChannel.slug)}?page=1&per=${CHANNEL_PAGE_SIZE}&sort=manual&dir=asc&owner=${encodeURIComponent(linkedChannel.ownerUsername)}`
                          : null;

                        return (
                          <BlockCard
                            key={conn.connectionId}
                            connectionId={conn.connectionId}
                            block={conn.block}
                            connectedAt={conn.connectedAt}
                            priority={idx < 12}
                            isPinned={conn.isPinned}
                            draggable={isOwnChannel && effectiveSort === "manual"}
                            isDragTarget={dragOverConnectionId === conn.connectionId}
                            onOpen={handleOpenBlock}
                            onNavigateChannel={handleNavigateChannel}
                            channelPrefetchHandlers={
                              linkedPrefetchKey
                                ? createRoutePrefetchHandlers(linkedPrefetchKey)
                                : undefined
                            }
                            onTogglePin={
                              isOwnChannel ? handleCardTogglePin : undefined
                            }
                            onDisconnect={
                              isOwnChannel ? handleCardDisconnect : undefined
                            }
                            onConnectionsChanged={loadChannel}
                            onDragStart={handleCardDragStart}
                            onDragOver={handleCardDragOver}
                            onDragLeave={handleCardDragLeave}
                            onDrop={handleCardDrop}
                          />
                        );
                      })}
                    </div>

                    {hasMoreConnections && (
                      <InfiniteScrollSentinel
                        className="mt-6"
                        onIntersect={handleLoadMoreConnections}
                        disabled={loadingMore}
                        triggerKey={`${connectionsBatch.visibleCount}|${connections.length}|${loadedPage}|${effectiveSort}|${effectiveDir}`}
                      />
                    )}
                  </section>
                ) : (
                  <div
                    className="space-y-6"
                    aria-busy={isRefreshing || undefined}
                  >
                    <ChannelTableView
                      connections={visibleConnections}
                      readOnly={!isOwnChannel}
                      sortField={activeTableSortField}
                      sortDir={activeTableSortDir}
                      onSortChange={handleTableSortChange}
                      onOpenBlock={handleOpenBlock}
                      onTogglePin={(conn) => void handleTogglePin(conn)}
                      onDisconnect={(connectionId) =>
                        void handleDisconnect(connectionId)
                      }
                      onConnectionsChanged={loadChannel}
                    />
                    {hasMoreConnections && (
                      <InfiniteScrollSentinel
                        onIntersect={handleLoadMoreConnections}
                        disabled={loadingMore}
                        triggerKey={`${connectionsBatch.visibleCount}|${connections.length}|${loadedPage}|${effectiveSort}|${effectiveDir}`}
                      />
                    )}
                  </div>
                )}
              </SmoothViewStage>
            )}

            {/* VIEW 3: FULLSCREEN PRESENTATION MODE */}
            {viewMode === "present" && (
              <PresentationMode
                channelTitle={channel.title}
                connections={connections}
                onExit={() =>
                  handleViewModeChange(lastNonPresentViewRef.current)
                }
                onInspectBlock={(b) => handleOpenBlock(b)}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
