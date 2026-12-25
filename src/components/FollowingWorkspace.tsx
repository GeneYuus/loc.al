"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Download,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { ArenaChannelTile } from "@/components/ArenaChannelTile";
import { ArenaFilterRail } from "@/components/ArenaFilterRail";
import { ArenaIcon } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import {
  MirrorChannelButton,
  refreshMirroredChannelFromArena,
} from "@/components/MirrorChannelButton";
import { MirroredStatusBadge } from "@/components/MirroredStatusBadge";
import {
  SmoothBanner,
  SmoothViewStage,
  syncUrlInPlace,
} from "@/components/SmoothTransitions";
import { formatRelativeTime } from "@/components/settings/settings-types";
import { buildUrlWithParams } from "@/lib/pagination";
import {
  fetchJsonRoute,
  fetchRouteSWR,
  followingRouteKey,
  getCachedRoute,
  invalidateRouteCache,
  ROUTE_CACHE_DEFAULT_STALE_MS,
  RouteFetchError,
  safeReadJson,
  scheduleRoutePrefetch,
} from "@/lib/route-cache";
import type {
  ArenaFollowingResponse,
  ArenaGroupSummary,
  ArenaRemoteUserProfile,
  ArenaSocialRelation,
  BridgeJobStatus,
  BridgeRemoteChannelPreview,
  LocalGroupImportStatus,
  MirroredGroupSummary,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  emitVaultMutation,
  subscribeVaultMutation,
} from "@/lib/vault-events";

export type FollowingFilter = "all" | "User" | "Channel" | "Group";

const PAGE_SIZE = 24;

function appendUniqueByKey<T>(
  prev: T[],
  incoming: T[],
  getKey: (item: T) => string | number
): T[] {
  if (incoming.length === 0) return prev;
  const seen = new Set(prev.map(getKey));
  const additions: T[] = [];
  for (const item of incoming) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      additions.push(item);
    }
  }
  return additions.length > 0 ? [...prev, ...additions] : prev;
}

function parseRelationFromParams(
  searchParams: { get(name: string): string | null }
): ArenaSocialRelation {
  const rawTab = searchParams.get("tab")?.trim().toLowerCase();
  const rawRelation = searchParams.get("relation")?.trim().toLowerCase();
  return rawTab === "followers" || rawRelation === "followers"
    ? "followers"
    : "following";
}

function parseTypeFromParams(
  searchParams: { get(name: string): string | null },
  relation: ArenaSocialRelation
): FollowingFilter {
  if (relation === "followers") return "User";
  const rawType = searchParams.get("type");
  return rawType === "User" || rawType === "Channel" || rawType === "Group"
    ? rawType
    : "all";
}

export interface FollowingWorkspaceProps {
  username: string;
  /** When true, omits outer page shell/header/rail so ProfileWorkspace hosts Following & Followers inline. */
  embedded?: boolean;
  controlledRelation?: ArenaSocialRelation;
  controlledType?: FollowingFilter;
  onCountsLoaded?: (counts: { following: number; followers: number }) => void;
}

export function FollowingWorkspace({
  username,
  embedded = false,
  controlledRelation,
  controlledType,
  onCountsLoaded,
}: FollowingWorkspaceProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    authenticated,
    user: authUser,
    arenaConnection,
    promptSignIn,
    loading: authLoading,
  } = useAuth();

  const urlRelation = parseRelationFromParams(searchParams);
  const urlFilter = parseTypeFromParams(searchParams, urlRelation);

  const [localRelation, setLocalRelation] =
    useState<ArenaSocialRelation>(urlRelation);
  const [localFilter, setLocalFilter] = useState<FollowingFilter>(urlFilter);

  const relation: ArenaSocialRelation = embedded
    ? (controlledRelation ?? "following")
    : localRelation;
  const filter: FollowingFilter =
    relation === "followers"
      ? "User"
      : embedded
        ? (controlledType ?? "all")
        : localFilter;

  // Keep standalone local state synchronized with Back/Forward browser history
  useEffect(() => {
    if (embedded) return;
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      const nextRel = parseRelationFromParams(params);
      setLocalRelation(nextRel);
      setLocalFilter(parseTypeFromParams(params, nextRel));
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [embedded]);

  const buildFollowingHref = useCallback(
    (overrides: { relation?: ArenaSocialRelation; type?: FollowingFilter }) => {
      const nextRelation = overrides.relation ?? relation;
      const nextType =
        nextRelation === "followers"
          ? "all"
          : overrides.type ?? (overrides.relation ? "all" : filter);
      return buildUrlWithParams(`/${encodeURIComponent(username)}/following`, {
        tab: nextRelation === "followers" ? "followers" : undefined,
        type: nextType !== "all" ? nextType : undefined,
      });
    },
    [filter, relation, username]
  );

  const arenaConnected = Boolean(arenaConnection?.connected);
  const isOwnLocalProfile = Boolean(
    authenticated &&
      authUser &&
      authUser.username.toLowerCase() === username.toLowerCase()
  );

  const buildApiParams = useCallback(
    (
      page: number,
      targetRelation: ArenaSocialRelation = relation,
      targetFilter: FollowingFilter = filter
    ) => {
      const params = new URLSearchParams({
        page: String(page),
        per: String(PAGE_SIZE),
        relation: targetRelation,
      });
      if (targetRelation === "following" && targetFilter !== "all") {
        params.set("type", targetFilter);
      }
      if (!isOwnLocalProfile || !arenaConnected) {
        params.set("username", username);
      }
      return params;
    },
    [arenaConnected, filter, isOwnLocalProfile, relation, username]
  );

  const routeKey = useMemo(
    () => followingRouteKey(buildApiParams(1).toString()),
    [buildApiParams]
  );

  const initialCached = getCachedRoute<ArenaFollowingResponse>(routeKey, {
    touch: false,
  })?.data;

  const [loadedPage, setLoadedPage] = useState(1);
  const [metaTotalCount, setMetaTotalCount] = useState<number | null>(
    typeof initialCached?.meta?.totalCount === "number"
      ? initialCached.meta.totalCount
      : null
  );
  const [hasMoreRemote, setHasMoreRemote] = useState(
    Boolean(initialCached?.meta?.hasMorePages)
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(
    initialCached ? `${routeKey}|0` : null
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [syncingGraph, setSyncingGraph] = useState(false);
  const [syncedAt, setSyncedAt] = useState<string | null>(
    initialCached?.syncedAt ?? null
  );
  const [socialCounts, setSocialCounts] = useState<{
    following: number;
    followers: number;
  } | null>(initialCached?.counts ?? null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(
    initialCached?.notice ?? null
  );
  const [banner, setBanner] = useState<string | null>(null);

  const [targetArenaUsername, setTargetArenaUsername] = useState<string | null>(
    initialCached?.targetArenaUsername ?? null
  );
  const [users, setUsers] = useState<ArenaRemoteUserProfile[]>(
    initialCached?.users ?? []
  );
  const [channels, setChannels] = useState<BridgeRemoteChannelPreview[]>(
    initialCached?.channels ?? []
  );
  const [groups, setGroups] = useState<ArenaGroupSummary[]>(
    initialCached?.groups ?? []
  );
  const [mirroringSlug, setMirroringSlug] = useState<string | null>(null);
  const [mirroredChannelIds, setMirroredChannelIds] = useState<
    Record<number, boolean>
  >({});
  const [mirroringGroupSlug, setMirroringGroupSlug] = useState<string | null>(
    null
  );
  const [mirroredGroupMap, setMirroredGroupMap] = useState<
    Record<number, LocalGroupImportStatus>
  >({});

  const requestKey = `${routeKey}|${reloadTick}`;
  const loading = authLoading || loadedKey !== requestKey;
  const totalLoaded = channels.length + users.length + groups.length;
  const isRefreshing = loading && totalLoaded > 0;

  const activeKeyRef = useRef(requestKey);
  const loadingMoreRef = useRef(false);
  const moreControllerRef = useRef<AbortController | null>(null);
  const onCountsLoadedRef = useRef(onCountsLoaded);

  useEffect(() => {
    activeKeyRef.current = requestKey;
  }, [requestKey]);

  useEffect(() => {
    onCountsLoadedRef.current = onCountsLoaded;
  }, [onCountsLoaded]);

  const prefetchFollowingView = useCallback(
    (targetRelation: ArenaSocialRelation, targetFilter: FollowingFilter = "all") => {
      const key = followingRouteKey(
        buildApiParams(1, targetRelation, targetFilter).toString()
      );
      scheduleRoutePrefetch(key, () => fetchJsonRoute<ArenaFollowingResponse>(key));
    },
    [buildApiParams]
  );

  const [prevRouteKey, setPrevRouteKey] = useState(routeKey);
  if (prevRouteKey !== routeKey) {
    setPrevRouteKey(routeKey);
    const nextCached = getCachedRoute<ArenaFollowingResponse>(routeKey, {
      touch: false,
    })?.data;
    if (nextCached) {
      const nextUsers = nextCached.users ?? [];
      const nextChannels = nextCached.channels ?? [];
      const nextGroups = nextCached.groups ?? [];
      const pageCount =
        nextUsers.length + nextChannels.length + nextGroups.length;
      setError(null);
      setTargetArenaUsername(nextCached.targetArenaUsername ?? null);
      setNotice(nextCached.notice ?? null);
      setSyncedAt(nextCached.syncedAt ?? null);
      setSocialCounts(nextCached.counts ?? null);
      setLoadedPage(1);
      setMetaTotalCount(
        typeof nextCached.meta?.totalCount === "number"
          ? nextCached.meta.totalCount
          : null
      );
      setHasMoreRemote(Boolean(nextCached.meta?.hasMorePages) && pageCount > 0);
      setUsers(nextUsers);
      setChannels(nextChannels);
      setGroups(nextGroups);
      setLoadingMore(false);
      setLoadedKey(`${routeKey}|${reloadTick}`);
    }
  }

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    const controller = new AbortController();
    moreControllerRef.current?.abort();
    moreControllerRef.current = null;
    loadingMoreRef.current = false;

    const currentKey = requestKey;

    const applyPayload = (data: ArenaFollowingResponse) => {
      if (cancelled) return;
      setError(null);
      setTargetArenaUsername(data.targetArenaUsername ?? null);
      setNotice(data.notice ?? null);
      setSyncedAt(data.syncedAt ?? null);
      setSocialCounts(data.counts ?? null);
      if (data.counts) {
        onCountsLoadedRef.current?.(data.counts);
      }
      const nextUsers = data.users ?? [];
      const nextChannels = data.channels ?? [];
      const nextGroups = data.groups ?? [];
      const hasNext = Boolean(data.meta?.hasMorePages);
      const pageCount =
        nextUsers.length + nextChannels.length + nextGroups.length;
      setLoadedPage(1);
      setMetaTotalCount(
        typeof data.meta?.totalCount === "number" ? data.meta.totalCount : null
      );
      setHasMoreRemote(hasNext && pageCount > 0);
      setUsers(nextUsers);
      setChannels(nextChannels);
      setGroups(nextGroups);
      setLoadingMore(false);
      setLoadedKey(currentKey);
    };

    const fetcher = () =>
      fetchJsonRoute<ArenaFollowingResponse>(routeKey, {
        signal: controller.signal,
      });

    const cached = getCachedRoute<ArenaFollowingResponse>(routeKey, {
      touch: true,
    });
    if (cached?.data && reloadTick === 0) {
      if (cached.data.counts) {
        onCountsLoadedRef.current?.(cached.data.counts);
      }
      if (Date.now() - cached.fetchedAt >= ROUTE_CACHE_DEFAULT_STALE_MS) {
        void fetchRouteSWR<ArenaFollowingResponse>(routeKey, fetcher, {
          signal: controller.signal,
          onUpdate: applyPayload,
        }).catch(() => undefined);
      }
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    fetchRouteSWR<ArenaFollowingResponse>(routeKey, fetcher, {
      force: reloadTick > 0,
      signal: controller.signal,
      onUpdate: applyPayload,
    })
      .then((data) => {
        applyPayload(data);
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        if (err instanceof RouteFetchError) {
          setError(err.message || "Unable to load Are.na following list.");
        } else {
          setError("Unable to reach /api/arena/following.");
        }
        setHasMoreRemote(false);
        setLoadingMore(false);
        setLoadedKey(currentKey);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [authLoading, reloadTick, requestKey, routeKey]);

  useEffect(() => {
    return subscribeVaultMutation((event) => {
      if (
        event.kind === "mirror-removed" ||
        event.kind === "mirror-updated" ||
        event.kind === "channel-deleted" ||
        event.kind === "sync-completed"
      ) {
        invalidateRouteCache("/api/arena/following");
        setReloadTick((t) => t + 1);
      }
    });
  }, []);

  const itemsBatch = useInfiniteScrollBatch(
    totalLoaded,
    PAGE_SIZE,
    requestKey,
    !loading
  );

  const loadNextPage = useCallback(async () => {
    if (loading || loadingMoreRef.current || !hasMoreRemote) return;
    const requestSnapshot = requestKey;
    const nextPage = loadedPage + 1;

    moreControllerRef.current?.abort();
    const controller = new AbortController();
    moreControllerRef.current = controller;
    loadingMoreRef.current = true;
    setLoadingMore(true);

    try {
      const params = buildApiParams(nextPage);
      const res = await fetch(`/api/arena/following?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const data = await safeReadJson<
        ArenaFollowingResponse & {
          error?: string;
        }
      >(res);
      if (controller.signal.aborted || activeKeyRef.current !== requestSnapshot) {
        return;
      }
      if (!res.ok || !data) {
        setHasMoreRemote(false);
        return;
      }

      const nextUsers = data.users ?? [];
      const nextChannels = data.channels ?? [];
      const nextGroups = data.groups ?? [];
      const incomingCount =
        nextUsers.length + nextChannels.length + nextGroups.length;

      setUsers((prev) =>
        appendUniqueByKey(prev, nextUsers, (u) => u.arenaUserId)
      );
      setChannels((prev) =>
        appendUniqueByKey(prev, nextChannels, (ch) => ch.arenaChannelId)
      );
      setGroups((prev) => appendUniqueByKey(prev, nextGroups, (g) => g.id));
      setLoadedPage(nextPage);
      setHasMoreRemote(Boolean(data.meta?.hasMorePages) && incomingCount > 0);
      if (incomingCount > 0) {
        itemsBatch.loadMore();
      }
    } catch {
      if (!controller.signal.aborted) {
        setHasMoreRemote(false);
      }
    } finally {
      if (activeKeyRef.current === requestSnapshot) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [
    buildApiParams,
    hasMoreRemote,
    itemsBatch,
    loadedPage,
    loading,
    requestKey,
  ]);

  const handleLoadMore = useCallback(() => {
    if (itemsBatch.hasMore) {
      itemsBatch.loadMore();
      return;
    }
    if (hasMoreRemote && !loadingMoreRef.current) {
      void loadNextPage();
    }
  }, [hasMoreRemote, itemsBatch, loadNextPage]);

  const handleSyncOrRefresh = async () => {
    if (loading || syncingGraph) return;
    if (!isOwnLocalProfile || !arenaConnected) {
      invalidateRouteCache("/api/arena/following");
      setReloadTick((t) => t + 1);
      return;
    }

    setSyncingGraph(true);
    setError(null);
    setBanner(null);
    try {
      const res = await fetch("/api/arena/following", { method: "POST" });
      const data = await safeReadJson<{
        ok?: boolean;
        followingCount?: number;
        followersCount?: number;
        syncedAt?: string;
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to sync Following & Followers.");
        return;
      }
      if (data?.syncedAt) {
        setSyncedAt(data.syncedAt);
      }
      invalidateRouteCache("/api/arena/following");
      invalidateRouteCache("/api/users");
      setBanner(
        `Synced ${data?.followingCount ?? 0} following and ${data?.followersCount ?? 0} followers locally.`
      );
      setReloadTick((t) => t + 1);
    } catch {
      setError("Network error while syncing Following & Followers.");
    } finally {
      setSyncingGraph(false);
    }
  };

  const handleMirrorChannel = async (
    channel: BridgeRemoteChannelPreview,
    alreadyMirrored = false
  ) => {
    if (!authenticated) {
      promptSignIn(
        alreadyMirrored
          ? "refresh a mirrored Are.na channel"
          : "mirror an Are.na channel locally"
      );
      return;
    }
    setMirroringSlug(channel.slug);
    setError(null);
    try {
      if (alreadyMirrored) {
        const refreshed = await refreshMirroredChannelFromArena({
          localSlug: channel.localImport?.localChannelSlug,
          arenaSlug: channel.slug,
          ownerUsername: channel.ownerSlug,
          title: channel.title,
        });
        if (refreshed.status === 401) {
          promptSignIn("refresh a mirrored Are.na channel");
          return;
        }
        if (!refreshed.ok) {
          setError(refreshed.error ?? "Failed to refresh mirrored channel.");
          return;
        }
        setBanner(
          refreshed.message ?? `Refreshed “${channel.title}” from Are.na.`
        );
        return;
      }

      const res = await fetch("/api/bridge/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelInput: channel.slug,
          syncMode: "pull_mirror",
        }),
      });
      const json = await safeReadJson<{
        job?: BridgeJobStatus;
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(json?.error ?? "Failed to queue channel mirror.");
        return;
      }
      setMirroredChannelIds((prev) => ({
        ...prev,
        [channel.arenaChannelId]: true,
      }));
      invalidateRouteCache("/api/arena/following");
      invalidateRouteCache("/api/arena/groups");
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/search");
      setBanner(`Mirrored “${channel.title}” from Are.na.`);
    } catch {
      setError("Network error while mirroring channel.");
    } finally {
      setMirroringSlug(null);
    }
  };

  const handleMirrorGroup = async (group: ArenaGroupSummary) => {
    if (!authenticated) {
      promptSignIn("mirror an Are.na group locally");
      return;
    }
    setMirroringGroupSlug(group.slug);
    setError(null);
    try {
      const res = await fetch("/api/bridge/mirror-group", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groupInput: group.slug,
          syncMode: "pull_mirror",
        }),
      });
      const json = await safeReadJson<{
        group?: MirroredGroupSummary;
        error?: string;
      }>(res);
      if (res.status === 401) {
        promptSignIn("mirror an Are.na group locally");
        return;
      }
      if (!res.ok) {
        setError(json?.error ?? "Failed to mirror Are.na group.");
        return;
      }
      setMirroredGroupMap((prev) => ({
        ...prev,
        [group.id]: {
          imported: true,
          mirroredGroupId: json?.group?.id ?? "",
          bridgeSyncMode: json?.group?.bridgeSyncMode ?? "pull_mirror",
          mirroredChannelCount: json?.group?.mirroredChannelCount ?? 0,
          totalChannelCount: Math.max(
            json?.group?.channelCount ?? 0,
            group.channelCount
          ),
          lastSyncedAt: json?.group?.lastSyncedAt ?? new Date().toISOString(),
        },
      }));
      invalidateRouteCache("/api/arena/following");
      invalidateRouteCache("/api/arena/groups");
      invalidateRouteCache("/api/sync/status");
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/search");
      emitVaultMutation({ kind: "mirror-updated" });
      setBanner(
        json?.group
          ? `Mirrored “${group.name}” (${json.group.mirroredChannelCount}/${json.group.channelCount} channels).`
          : `Queued mirroring for “${group.name}” from Are.na.`
      );
    } catch {
      setError("Network error while mirroring Are.na group.");
    } finally {
      setMirroringGroupSlug(null);
    }
  };

  const handleStandaloneRelationChange = (nextRelation: ArenaSocialRelation) => {
    setLocalRelation(nextRelation);
    if (nextRelation === "followers") {
      setLocalFilter("User");
    } else if (localRelation === "followers") {
      setLocalFilter("all");
    }
    const nextHref = buildFollowingHref({ relation: nextRelation });
    syncUrlInPlace(nextHref, "replace");
    if (typeof window === "undefined") {
      router.replace(nextHref, { scroll: false });
    }
  };

  const handleStandaloneFilterChange = (nextType: string) => {
    const typed: FollowingFilter =
      nextType === "User" || nextType === "Channel" || nextType === "Group"
        ? nextType
        : "all";
    setLocalFilter(typed);
    const nextHref = buildFollowingHref({ type: typed });
    syncUrlInPlace(nextHref, "replace");
    if (typeof window === "undefined") {
      router.replace(nextHref, { scroll: false });
    }
  };

  let remainingSlots = itemsBatch.visibleCount;
  const visibleChannels = channels.slice(0, remainingSlots);
  remainingSlots = Math.max(0, remainingSlots - visibleChannels.length);
  const visibleUsers = users.slice(0, remainingSlots);
  remainingSlots = Math.max(0, remainingSlots - visibleUsers.length);
  const visibleGroups = groups.slice(0, remainingSlots);

  const totalShown = totalLoaded;
  const viewKey = `${relation}:${filter}`;

  const bodyContent = (
    <>
      {embedded && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-arena-border pb-3">
          <p className="arena-mono-axis text-xs text-arena-fg-muted">
            {relation === "followers" ? "Followers" : "Following"}
            {syncedAt ? ` · Synced ${formatRelativeTime(syncedAt)}` : ""}
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Link
              href="/groups"
              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 text-[13px] font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:bg-arena-surface hover:text-arena-fg"
            >
              <ArenaIcon name="Team" size={14} />
              <span>Are.na Groups</span>
            </Link>
            <button
              type="button"
              disabled={loading || syncingGraph}
              onClick={() => void handleSyncOrRefresh()}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  (loading || syncingGraph) &&
                    "animate-spin motion-reduce:animate-none"
                )}
                aria-hidden="true"
              />
              <span>
                {syncingGraph
                  ? "Syncing..."
                  : isOwnLocalProfile && arenaConnected
                    ? "Sync People"
                    : "Refresh"}
              </span>
            </button>
          </div>
        </div>
      )}

      <SmoothBanner show={Boolean(banner)} bannerKey="following-banner">
        {banner && (
          <div className="mt-4 flex items-center justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-open-border bg-arena-open-bg px-4 py-2.5 text-xs text-arena-open-fg">
            <span className="arena-wrap-anywhere">{banner}</span>
            <Link
              href="/bridge"
              className="shrink-0 font-medium underline underline-offset-2"
            >
              View Bridge
            </Link>
          </div>
        )}
      </SmoothBanner>

      <SmoothBanner show={Boolean(error)} bannerKey="following-error">
        {error && (
          <div className="mt-4 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg">
            {error}
          </div>
        )}
      </SmoothBanner>

      <SmoothBanner show={Boolean(notice && !error)} bannerKey="following-notice">
        {notice && !error && (
          <div className="mt-4 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-4 py-3 text-xs text-arena-fg-muted">
            {notice}
          </div>
        )}
      </SmoothBanner>

      <SmoothViewStage
        viewKey={viewKey}
        dimmed={isRefreshing}
        className={embedded ? "pt-2" : "pt-6"}
      >
        {loading && totalShown === 0 ? (
          <p className="py-16 text-center text-sm text-arena-fg-muted">
            {relation === "followers"
              ? "Loading followers..."
              : "Loading following..."}
          </p>
        ) : totalShown === 0 ? (
          <div className="my-8 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-6 py-12 text-center">
            <p className="text-sm font-medium text-arena-fg">
              Nothing found for this filter
            </p>
            <p className="mt-1.5 text-xs text-arena-fg-muted">
              Connect your Are.na account in Settings to browse the channels,
              people, and groups you follow.
            </p>
          </div>
        ) : (
          <div className="space-y-12 pt-2">
            {/* Followed Channels — quiet 1:1 archival tiles */}
            {visibleChannels.length > 0 && (
              <section aria-label="Followed channels" className="space-y-4">
                <div className="flex items-baseline justify-between border-b border-arena-border pb-2">
                  <h2 className="text-sm font-medium text-arena-fg">
                    Channels
                  </h2>
                  <span className="arena-mono-axis text-xs text-arena-fg-muted">
                    {filter === "Channel" &&
                    typeof metaTotalCount === "number" &&
                    metaTotalCount > channels.length
                      ? `${channels.length} of ${metaTotalCount}`
                      : filter === "Channel" && typeof metaTotalCount === "number"
                        ? Math.max(metaTotalCount, channels.length)
                        : hasMoreRemote
                          ? `${channels.length}+`
                          : channels.length}
                  </span>
                </div>
                <div className="arena-block-grid">
                  {visibleChannels.map((ch) => {
                    const isMirrored = Boolean(
                      ch.localImport?.imported ||
                        mirroredChannelIds[ch.arenaChannelId]
                    );
                    return (
                    <article
                      key={ch.arenaChannelId}
                      className="group flex min-w-0 flex-col"
                    >
                      <ArenaChannelTile
                        href={
                          ch.localImport?.imported
                            ? `/${encodeURIComponent(ch.localImport.localOwnerUsername)}/${encodeURIComponent(ch.localImport.localChannelSlug)}`
                            : `/${encodeURIComponent(ch.ownerSlug || "are.na")}/${encodeURIComponent(ch.slug)}`
                        }
                        title={ch.title}
                        ownerLabel={ch.ownerName || ch.ownerSlug}
                        blockCount={ch.blockCount}
                        visibility={ch.visibility}
                      />

                      <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-1 text-xs text-arena-fg-muted">
                        <MirrorChannelButton
                          isMirrored={isMirrored}
                          syncMode={
                            ch.localImport?.bridgeSyncMode ??
                            (mirroredChannelIds[ch.arenaChannelId]
                              ? "pull_mirror"
                              : null)
                          }
                          busy={mirroringSlug === ch.slug}
                          size="inline"
                          label="Mirror"
                          onClick={() =>
                            void handleMirrorChannel(ch, isMirrored)
                          }
                        />
                        <span aria-hidden="true" className="text-arena-fg-subtle">
                          ·
                        </span>
                        <Link
                          href={
                            ch.localImport?.imported
                              ? `/${encodeURIComponent(ch.localImport.localOwnerUsername)}/${encodeURIComponent(ch.localImport.localChannelSlug)}`
                              : `/${encodeURIComponent(ch.ownerSlug || "are.na")}/${encodeURIComponent(ch.slug)}`
                          }
                          className="transition-colors hover:text-arena-fg hover:underline"
                        >
                          Open
                        </Link>
                      </div>
                    </article>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Followed Users — clean horizontal hairline rows */}
            {visibleUsers.length > 0 && (
              <section aria-label="Followed users" className="space-y-2">
                <div className="flex items-baseline justify-between border-b border-arena-border pb-2">
                  <h2 className="text-sm font-medium text-arena-fg">Users</h2>
                  <span className="arena-mono-axis text-xs text-arena-fg-muted">
                    {(filter === "User" || relation === "followers") &&
                    typeof metaTotalCount === "number" &&
                    metaTotalCount > users.length
                      ? `${users.length} of ${metaTotalCount}`
                      : (filter === "User" || relation === "followers") &&
                          typeof metaTotalCount === "number"
                        ? Math.max(metaTotalCount, users.length)
                        : hasMoreRemote
                          ? `${users.length}+`
                          : users.length}
                  </span>
                </div>
                <div className="divide-y divide-arena-border border-b border-arena-border">
                  {visibleUsers.map((u) => (
                    <div
                      key={u.arenaUserId}
                      className="flex flex-wrap items-center justify-between gap-4 py-3.5"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface text-xs font-medium text-arena-fg-muted">
                          {u.avatarUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={u.avatarUrl}
                              alt={u.name}
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            u.initials
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <Link
                              href={`/${encodeURIComponent(u.slug)}`}
                              className="truncate text-sm font-medium text-arena-fg hover:underline"
                            >
                              {u.name}
                            </Link>
                            <span className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                              @{u.slug}
                            </span>
                          </div>
                          {u.bioPlain && (
                            <p className="mt-0.5 line-clamp-1 text-xs text-arena-fg-secondary">
                              {u.bioPlain}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-3 text-xs text-arena-fg-muted">
                        <span className="arena-mono-axis">
                          {u.channelCount} ch · {u.followerCount} followers
                        </span>
                        <span aria-hidden="true" className="text-arena-fg-subtle">
                          ·
                        </span>
                        <Link
                          href={`/${encodeURIComponent(u.slug)}`}
                          className="inline-flex items-center gap-1 font-medium text-arena-fg hover:underline"
                        >
                          <span>View profile</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                        <a
                          href={u.arenaUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open ${u.name} on Are.na`}
                          className="p-1 text-arena-fg-muted transition-colors hover:text-arena-fg"
                        >
                          <ExternalLink
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Followed Groups — clean horizontal hairline rows */}
            {visibleGroups.length > 0 && (
              <section aria-label="Followed groups" className="space-y-2">
                <div className="flex items-baseline justify-between border-b border-arena-border pb-2">
                  <h2 className="text-sm font-medium text-arena-fg">Groups</h2>
                  <span className="arena-mono-axis text-xs text-arena-fg-muted">
                    {filter === "Group" &&
                    typeof metaTotalCount === "number" &&
                    metaTotalCount > groups.length
                      ? `${groups.length} of ${metaTotalCount}`
                      : filter === "Group" && typeof metaTotalCount === "number"
                        ? Math.max(metaTotalCount, groups.length)
                        : hasMoreRemote
                          ? `${groups.length}+`
                          : groups.length}
                  </span>
                </div>
                <div className="divide-y divide-arena-border border-b border-arena-border">
                  {visibleGroups.map((g) => (
                    <div
                      key={g.id}
                      className="flex flex-wrap items-center justify-between gap-4 py-3.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/groups/${encodeURIComponent(g.slug)}`}
                            className="truncate text-sm font-medium text-arena-fg hover:underline"
                          >
                            {g.name}
                          </Link>
                          <span className="arena-mono-axis inline-flex items-center gap-1 text-xs text-arena-fg-muted">
                            <ArenaIcon name="Team" size={11} />
                            <span>@{g.ownerSlug}</span>
                          </span>
                        </div>
                        {g.descriptionMd && (
                          <p className="mt-0.5 line-clamp-1 text-xs text-arena-fg-secondary">
                            {g.descriptionMd}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-3 text-xs text-arena-fg-muted">
                        <span className="arena-mono-axis">
                          {g.channelCount} ch · {g.memberCount} members
                        </span>
                        <span aria-hidden="true" className="text-arena-fg-subtle">
                          ·
                        </span>
                        {(() => {
                          const effectiveImport =
                            mirroredGroupMap[g.id] ?? g.localImport ?? null;
                          if (effectiveImport?.imported) {
                            return (
                              <MirroredStatusBadge
                                mode={effectiveImport.bridgeSyncMode}
                                compact
                                countLabel={`· ${effectiveImport.mirroredChannelCount}/${effectiveImport.totalChannelCount} ch`}
                              />
                            );
                          }
                          return (
                            <button
                              type="button"
                              disabled={mirroringGroupSlug === g.slug}
                              onClick={() => void handleMirrorGroup(g)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2 py-0.5 text-[11px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                            >
                              <Download className="h-3 w-3" aria-hidden="true" />
                              <span>
                                {mirroringGroupSlug === g.slug
                                  ? "Mirroring…"
                                  : "Mirror"}
                              </span>
                            </button>
                          );
                        })()}
                        <span aria-hidden="true" className="text-arena-fg-subtle">
                          ·
                        </span>
                        <Link
                          href={`/groups/${encodeURIComponent(g.slug)}`}
                          className="inline-flex items-center gap-1 font-medium text-arena-fg hover:underline"
                        >
                          <span>Open group</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {(itemsBatch.hasMore || hasMoreRemote) && (
              <InfiniteScrollSentinel
                onIntersect={handleLoadMore}
                disabled={loading || loadingMore}
                triggerKey={`${itemsBatch.visibleCount}|${totalLoaded}|${loadedPage}`}
              />
            )}

            {loadingMore && (
              <p className="py-4 text-center text-xs text-arena-fg-muted">
                Loading more…
              </p>
            )}
          </div>
        )}
      </SmoothViewStage>
    </>
  );

  if (embedded) {
    return (
      <section aria-label={relation === "followers" ? "Profile followers" : "Profile following"} className="pt-4">
        {bodyContent}
      </section>
    );
  }

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-page-shell">
        <div className="mb-5">
          <Link
            href={`/${encodeURIComponent(username)}`}
            className="inline-flex items-center gap-1.5 text-[13px] text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to @{username}</span>
          </Link>
        </div>

        <header className="pb-4">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="min-w-0 space-y-1">
              <p className="arena-mono-axis text-sm text-arena-fg-muted">
                @{targetArenaUsername || username}
                {syncedAt ? ` · Synced ${formatRelativeTime(syncedAt)}` : ""}
              </p>
              <h1 className="text-2xl font-medium tracking-tight text-arena-fg md:text-4xl">
                {relation === "followers" ? "Followers" : "Following"}
              </h1>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              <Link
                href="/groups"
                className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:bg-arena-surface hover:text-arena-fg"
              >
                <ArenaIcon name="Team" size={14} />
                <span>Are.na Groups</span>
              </Link>
              <button
                type="button"
                disabled={loading || syncingGraph}
                onClick={() => void handleSyncOrRefresh()}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
              >
                <RefreshCw
                  className={cn(
                    "h-3.5 w-3.5",
                    (loading || syncingGraph) &&
                      "animate-spin motion-reduce:animate-none"
                  )}
                  aria-hidden="true"
                />
                <span>
                  {syncingGraph
                    ? "Syncing..."
                    : isOwnLocalProfile && arenaConnected
                      ? "Sync People"
                      : "Refresh"}
                </span>
              </button>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-5 min-[521px]:grid-cols-[minmax(180px,240px)]">
            <ArenaFilterRail<ArenaSocialRelation>
              label="Graph"
              ariaLabel="Switch between following and followers"
              value={relation}
              onChange={handleStandaloneRelationChange}
              options={[
                {
                  id: "following",
                  label: socialCounts
                    ? `Following (${socialCounts.following})`
                    : "Following",
                  onPrefetch: () => prefetchFollowingView("following", "all"),
                  subAriaLabel: "Filter following by type",
                  subValue: filter,
                  onSubChange: handleStandaloneFilterChange,
                  subOptions: [
                    {
                      id: "all",
                      label: "All",
                      onPrefetch: () => prefetchFollowingView("following", "all"),
                    },
                    {
                      id: "User",
                      label: "Users",
                      onPrefetch: () => prefetchFollowingView("following", "User"),
                    },
                    {
                      id: "Channel",
                      label: "Channels",
                      onPrefetch: () => prefetchFollowingView("following", "Channel"),
                    },
                    {
                      id: "Group",
                      label: "Groups",
                      onPrefetch: () => prefetchFollowingView("following", "Group"),
                    },
                  ],
                },
                {
                  id: "followers",
                  label: socialCounts
                    ? `Followers (${socialCounts.followers})`
                    : "Followers",
                  onPrefetch: () => prefetchFollowingView("followers", "User"),
                },
              ]}
            />
          </div>
        </header>

        {bodyContent}
      </main>
    </div>
  );
}
