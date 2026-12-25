"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  RefreshCw,
  Trash2,
  Users,
} from "lucide-react";
import { ArenaChannelTile } from "@/components/ArenaChannelTile";
import {
  ArenaFilterRail,
  type ArenaFilterRailOption,
} from "@/components/ArenaFilterRail";
import { ArenaIcon } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { BridgeConnectPopover } from "@/components/BridgeConnectPopover";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { MarkdownProse } from "@/components/MarkdownProse";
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
import {
  consumeInitialDocumentRefresh,
  runMirroredGroupPageRefreshSync,
} from "@/lib/page-refresh-sync";
import { buildCanonicalBlockId, buildUrlWithParams } from "@/lib/pagination";
import {
  channelRouteKey,
  createRoutePrefetchHandlers,
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  groupDetailRouteKey,
  invalidateRouteCache,
  safeReadJson,
  scheduleRoutePrefetch,
} from "@/lib/route-cache";
import type {
  ArenaGroupDetailResponse,
  ArenaGroupInviteSummary,
  BlockSummary,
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

type GroupTab = "contents" | "members" | "invite";
type ContentFilter = "all" | "Channel" | "Block";

const PAGE_SIZE = 36;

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

export interface GroupDetailWorkspaceProps {
  slug: string;
}

export function GroupDetailWorkspace({ slug }: GroupDetailWorkspaceProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const { authenticated, arenaConnection, promptSignIn } = useAuth();

  const rawTab = searchParams.get("tab");
  const urlTab: GroupTab =
    rawTab === "members" || rawTab === "invite" ? rawTab : "contents";
  const rawType = searchParams.get("type");
  const urlType: ContentFilter =
    rawType === "Channel" || rawType === "Block" ? rawType : "all";

  const [activeTab, setActiveTab] = useState<GroupTab>(urlTab);
  const [contentFilter, setContentFilter] = useState<ContentFilter>(urlType);
  const urlStateKey = `${urlTab}|${urlType}`;
  const [prevUrlStateKey, setPrevUrlStateKey] = useState(urlStateKey);
  if (prevUrlStateKey !== urlStateKey) {
    setPrevUrlStateKey(urlStateKey);
    setActiveTab(urlTab);
    setContentFilter(urlType);
  }

  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      const nextRawTab = params.get("tab");
      const nextRawType = params.get("type");
      setActiveTab(
        nextRawTab === "members" || nextRawTab === "invite"
          ? nextRawTab
          : "contents"
      );
      setContentFilter(
        nextRawType === "Channel" || nextRawType === "Block"
          ? nextRawType
          : "all"
      );
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const buildGroupHref = useCallback(
    (overrides: { tab?: GroupTab; type?: ContentFilter }) => {
      const nextTab = overrides.tab ?? activeTab;
      const nextType = overrides.type ?? contentFilter;
      return buildUrlWithParams(`/groups/${encodeURIComponent(slug)}`, {
        tab: nextTab !== "contents" ? nextTab : undefined,
        type:
          nextTab === "contents" && nextType !== "all" ? nextType : undefined,
      });
    },
    [activeTab, contentFilter, slug]
  );

  const navigateGroup = useCallback(
    (overrides: { tab?: GroupTab; type?: ContentFilter }) => {
      const nextTab = overrides.tab ?? activeTab;
      const nextType = overrides.type ?? contentFilter;
      setActiveTab(nextTab);
      setContentFilter(nextType);
      syncUrlInPlace(buildGroupHref({ tab: nextTab, type: nextType }), "push");
    },
    [activeTab, buildGroupHref, contentFilter]
  );

  const buildApiParams = useCallback(
    (page: number, filterOverride: ContentFilter = contentFilter) => {
      const params = new URLSearchParams({
        page: String(page),
        per: String(PAGE_SIZE),
      });
      if (filterOverride !== "all") {
        params.set("type", filterOverride);
      }
      return params;
    },
    [contentFilter]
  );

  const routeKey = groupDetailRouteKey(slug, buildApiParams(1).toString());
  const warmEntry = getCachedRoute<ArenaGroupDetailResponse>(routeKey, {
    touch: false,
  });

  const [data, setData] = useState<ArenaGroupDetailResponse | null>(
    warmEntry?.data ?? null
  );
  const [loadedKey, setLoadedKey] = useState<string | null>(
    warmEntry?.data ? `${slug}|${contentFilter}|0` : null
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [loadedPage, setLoadedPage] = useState(1);
  const [hasMoreRemote, setHasMoreRemote] = useState(() => {
    const d = warmEntry?.data;
    if (!d) return false;
    return Boolean(d.meta?.hasMorePages) && d.channels.length + d.blocks.length > 0;
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [invite, setInvite] = useState<ArenaGroupInviteSummary | null>(
    warmEntry?.data?.invite ?? null
  );
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteCopied, setInviteCopied] = useState(false);

  const [mirroringChannelSlug, setMirroringChannelSlug] = useState<
    string | null
  >(null);
  const [mirroredChannelIds, setMirroredChannelIds] = useState<
    Record<number, boolean>
  >({});
  const [mirroringGroup, setMirroringGroup] = useState(false);
  const [optimisticGroupImport, setOptimisticGroupImport] =
    useState<LocalGroupImportStatus | null>(null);
  const connectTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [openConnectBlockId, setOpenConnectBlockId] = useState<number | null>(
    null
  );

  const requestKey = `${slug}|${contentFilter}|${reloadTick}`;
  const [prevRouteKey, setPrevRouteKey] = useState(routeKey);
  if (prevRouteKey !== routeKey) {
    setPrevRouteKey(routeKey);
    const cached = getCachedRoute<ArenaGroupDetailResponse>(routeKey, {
      touch: false,
    });
    if (cached?.data) {
      setData(cached.data);
      setInvite(cached.data.invite ?? null);
      setOptimisticGroupImport(null);
      setLoadedPage(1);
      setHasMoreRemote(
        Boolean(cached.data.meta?.hasMorePages) &&
          cached.data.channels.length + cached.data.blocks.length > 0
      );
      setLoadedKey(requestKey);
      setError(null);
    }
  }

  const loading = loadedKey !== requestKey;
  const isRefreshing = Boolean(data) && loading;

  const activeKeyRef = useRef(requestKey);
  const loadingMoreRef = useRef(false);
  const moreControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeKeyRef.current = requestKey;
  }, [requestKey]);

  const prefetchContentFilter = useCallback(
    (nextFilter: ContentFilter) => {
      const key = groupDetailRouteKey(
        slug,
        buildApiParams(1, nextFilter).toString()
      );
      scheduleRoutePrefetch(key, () =>
        fetchJsonRoute<ArenaGroupDetailResponse>(key)
      );
    },
    [buildApiParams, slug]
  );

  useEffect(() => {
    let cancelled = false;
    moreControllerRef.current?.abort();
    moreControllerRef.current = null;
    loadingMoreRef.current = false;

    const currentKey = requestKey;
    const force = reloadTick > 0;
    if (force) {
      invalidateRouteCache(`/api/arena/groups/${encodeURIComponent(slug)}`);
    }

    const applyDetail = (detail: ArenaGroupDetailResponse) => {
      if (cancelled || activeKeyRef.current !== currentKey) return;
      if (!detail?.group) {
        setError("Unable to load Are.na group.");
        setHasMoreRemote(false);
        return;
      }
      setError(null);
      setData(detail);
      setOptimisticGroupImport(null);
      setInvite(detail.invite ?? null);
      setLoadedPage(1);
      const pageCount = detail.channels.length + detail.blocks.length;
      setHasMoreRemote(Boolean(detail.meta?.hasMorePages) && pageCount > 0);
    };

    void fetchRouteSWR<ArenaGroupDetailResponse>(
      routeKey,
      () => fetchJsonRoute<ArenaGroupDetailResponse>(routeKey),
      {
        force,
        onUpdate: applyDetail,
      }
    )
      .then((detail) => {
        applyDetail(detail);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : "Unable to reach Are.na group API."
        );
        setHasMoreRemote(false);
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingMore(false);
          setLoadedKey(currentKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [reloadTick, requestKey, routeKey, slug]);

  useEffect(() => {
    return subscribeVaultMutation((detail) => {
      if (
        detail.kind === "mirror-updated" ||
        detail.kind === "mirror-removed" ||
        detail.kind === "sync-completed"
      ) {
        invalidateRouteCache(`/api/arena/groups/${encodeURIComponent(slug)}`);
        setReloadTick((t) => t + 1);
      }
    });
  }, [slug]);

  useEffect(() => {
    if (
      !authenticated ||
      !arenaConnection?.connected ||
      !data?.group?.localImport?.imported
    ) {
      return;
    }
    if (
      !consumeInitialDocumentRefresh(`group:${slug.toLowerCase()}`, pathname)
    ) {
      return;
    }
    const controller = new AbortController();
    void runMirroredGroupPageRefreshSync({
      slug,
      isMirrored: true,
      authenticated,
      arenaConnected: Boolean(arenaConnection?.connected),
      signal: controller.signal,
    });
    return () => {
      controller.abort();
    };
  }, [
    arenaConnection?.connected,
    authenticated,
    data?.group?.localImport?.imported,
    pathname,
    slug,
  ]);

  const groupTabOptions = useMemo<Array<ArenaFilterRailOption<GroupTab>>>(
    () => [
      {
        id: "contents",
        label: "Contents",
        count: data
          ? Math.max(
              data.meta?.totalCount ?? 0,
              data.channels.length + data.blocks.length
            )
          : undefined,
        subOptions: [
          {
            id: "all",
            label: "All",
            onPrefetch: () => prefetchContentFilter("all"),
          },
          {
            id: "Channel",
            label: "Channels",
            onPrefetch: () => prefetchContentFilter("Channel"),
          },
          {
            id: "Block",
            label: "Blocks",
            onPrefetch: () => prefetchContentFilter("Block"),
          },
        ],
        subValue: contentFilter,
        onSubChange: (nextType) =>
          navigateGroup({
            tab: "contents",
            type: nextType as ContentFilter,
          }),
        subAriaLabel: "Filter group contents",
      },
      {
        id: "members",
        label: "Members",
        count: data
          ? Math.max(data.group.memberCount ?? 0, data.members.length)
          : undefined,
      },
      {
        id: "invite",
        label: "Invite Link",
      },
    ],
    [contentFilter, data, navigateGroup, prefetchContentFilter]
  );

  const totalLoadedContents =
    (data?.channels.length ?? 0) + (data?.blocks.length ?? 0);
  const contentsBatch = useInfiniteScrollBatch(
    totalLoadedContents,
    PAGE_SIZE,
    requestKey,
    !loading && activeTab === "contents"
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
      const res = await fetch(
        `/api/arena/groups/${encodeURIComponent(slug)}?${params.toString()}`,
        {
          cache: "no-store",
          signal: controller.signal,
        }
      );
      const json = await safeReadJson<
        ArenaGroupDetailResponse & {
          error?: string;
        }
      >(res);
      if (controller.signal.aborted || activeKeyRef.current !== requestSnapshot) {
        return;
      }
      if (!res.ok || !json?.group) {
        setHasMoreRemote(false);
        return;
      }

      const incomingChannels = json.channels ?? [];
      const incomingBlocks = json.blocks ?? [];
      const incomingCount = incomingChannels.length + incomingBlocks.length;

      setData((prev) => {
        if (!prev) return json as ArenaGroupDetailResponse;
        return {
          ...prev,
          meta: json.meta ?? prev.meta,
          channels: appendUniqueByKey(
            prev.channels,
            incomingChannels,
            (ch) => ch.arenaChannelId
          ),
          blocks: appendUniqueByKey(
            prev.blocks,
            incomingBlocks,
            (b) => b.arenaBlockId
          ),
        };
      });
      setLoadedPage(nextPage);
      setHasMoreRemote(Boolean(json.meta?.hasMorePages) && incomingCount > 0);
      if (incomingCount > 0) {
        contentsBatch.loadMore();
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
    contentsBatch,
    hasMoreRemote,
    loadedPage,
    loading,
    requestKey,
    slug,
  ]);

  const handleLoadMoreContents = useCallback(() => {
    if (contentsBatch.hasMore) {
      contentsBatch.loadMore();
      return;
    }
    if (hasMoreRemote && !loadingMoreRef.current) {
      void loadNextPage();
    }
  }, [contentsBatch, hasMoreRemote, loadNextPage]);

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
    setMirroringChannelSlug(channel.slug);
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
        invalidateRouteCache(`/api/arena/groups/${encodeURIComponent(slug)}`);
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
      invalidateRouteCache(`/api/arena/groups/${encodeURIComponent(slug)}`);
      invalidateRouteCache("/api/arena/groups");
      invalidateRouteCache("/api/arena/following");
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/search");
      setBanner(`Mirrored “${channel.title}” from Are.na.`);
    } catch {
      setError("Network error while mirroring channel.");
    } finally {
      setMirroringChannelSlug(null);
    }
  };

  const effectiveGroupImport =
    optimisticGroupImport ?? data?.group.localImport ?? null;

  const handleMirrorGroup = async (isRefresh = false) => {
    if (!data?.group) return;
    if (!authenticated) {
      promptSignIn(
        isRefresh
          ? "refresh a mirrored Are.na group"
          : "mirror an Are.na group locally"
      );
      return;
    }
    setMirroringGroup(true);
    setError(null);
    try {
      const res = await fetch("/api/bridge/mirror-group", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groupInput: data.group.slug,
          syncMode: "pull_mirror",
        }),
      });
      const json = await safeReadJson<{
        jobId?: string;
        status?: string;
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
      if (json?.group) {
        setOptimisticGroupImport({
          imported: true,
          mirroredGroupId: json.group.id,
          bridgeSyncMode: json.group.bridgeSyncMode,
          mirroredChannelCount: json.group.mirroredChannelCount,
          totalChannelCount: json.group.channelCount,
          lastSyncedAt: json.group.lastSyncedAt,
        });
        setBanner(
          isRefresh
            ? `Refreshed “${data.group.name}” (${json.group.mirroredChannelCount}/${json.group.channelCount} channels).`
            : `Mirrored “${data.group.name}” (${json.group.mirroredChannelCount}/${json.group.channelCount} channels · auto-refreshes via Autopilot).`
        );
      } else {
        setOptimisticGroupImport({
          imported: true,
          mirroredGroupId: effectiveGroupImport?.mirroredGroupId ?? "",
          bridgeSyncMode: "pull_mirror",
          mirroredChannelCount: effectiveGroupImport?.mirroredChannelCount ?? 0,
          totalChannelCount: Math.max(
            data.group.channelCount,
            effectiveGroupImport?.totalChannelCount ?? 0
          ),
          lastSyncedAt: new Date().toISOString(),
        });
        setBanner(
          isRefresh
            ? `Queued refresh for “${data.group.name}” from Are.na.`
            : `Queued mirroring for “${data.group.name}” (auto-refreshes via Autopilot).`
        );
      }
      invalidateRouteCache(`/api/arena/groups/${encodeURIComponent(slug)}`);
      invalidateRouteCache("/api/arena/groups");
      invalidateRouteCache("/api/arena/following");
      invalidateRouteCache("/api/sync/status");
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/search");
      emitVaultMutation({ kind: "mirror-updated" });
    } catch {
      setError("Network error while mirroring Are.na group.");
    } finally {
      setMirroringGroup(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!invite?.url) return;
    try {
      await navigator.clipboard.writeText(invite.url);
      setInviteCopied(true);
      window.setTimeout(() => setInviteCopied(false), 2000);
    } catch {
      setBanner(`Invite link: ${invite.url}`);
    }
  };

  const handleGenerateInvite = async () => {
    if (!authenticated) {
      promptSignIn("generate a group invite code");
      return;
    }
    setInviteBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/arena/groups/${encodeURIComponent(slug)}/invite`,
        { method: "POST" }
      );
      const json = await safeReadJson<{
        invite?: ArenaGroupInviteSummary;
        error?: string;
      }>(res);
      if (!res.ok || !json?.invite) {
        setError(json?.error ?? "Unable to generate a new invite code.");
        return;
      }
      setInvite(json.invite);
      setBanner("Generated a fresh Are.na group invite code.");
    } catch {
      setError("Network error while generating invite code.");
    } finally {
      setInviteBusy(false);
    }
  };

  const handleRevokeInvite = async () => {
    if (!authenticated) {
      promptSignIn("revoke a group invite code");
      return;
    }
    setInviteBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/arena/groups/${encodeURIComponent(slug)}/invite`,
        { method: "DELETE" }
      );
      const json = await safeReadJson<{
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(json?.error ?? "Unable to revoke invite code.");
        return;
      }
      setInvite(null);
      setBanner("Revoked the active group invite code.");
    } catch {
      setError("Network error while revoking invite code.");
    } finally {
      setInviteBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">

      <main className="arena-page-shell">
        <div className="mb-5">
          <Link
            href="/groups"
            className="inline-flex items-center gap-1.5 text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Groups</span>
          </Link>
        </div>

        {loading && !data ? (
          <p className="py-16 text-center text-sm text-arena-fg-muted">
            Loading Are.na group...
          </p>
        ) : error && !data ? (
          <section className="mx-auto max-w-lg rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg p-6 text-sm text-arena-private-fg">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </section>
        ) : data ? (
          <>
            {/* Group Header */}
            <header className="border-b border-arena-border pb-6">
              <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start">
                <div className="flex min-w-0 items-start gap-4">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-sm font-medium text-arena-fg-muted">
                    {data.group.avatarUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={data.group.avatarUrl}
                        alt={data.group.name}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      data.group.initials
                    )}
                  </div>

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-arena-fg-muted">
                      <ArenaIcon name="Team" size={12} />
                      <span>Are.na Group</span>
                      <span>·</span>
                      <Link
                        href={`/${encodeURIComponent(data.group.ownerSlug)}`}
                        className="arena-mono-axis hover:text-arena-fg hover:underline"
                      >
                        @{data.group.ownerSlug}
                      </Link>
                    </div>

                    <h1 className="arena-wrap-anywhere text-2xl font-medium tracking-tight text-arena-fg md:text-4xl">
                      {data.group.name}
                    </h1>

                    <p className="arena-mono-axis text-[13px] text-arena-fg-muted">
                      {data.group.channelCount}{" "}
                      {data.group.channelCount === 1 ? "channel" : "channels"} ·{" "}
                      {data.group.memberCount}{" "}
                      {data.group.memberCount === 1 ? "member" : "members"}
                    </p>

                    {data.group.descriptionMd && (
                      <div className="max-w-2xl pt-2">
                        <MarkdownProse content={data.group.descriptionMd} />
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {effectiveGroupImport?.imported ? (
                    <>
                      <MirroredStatusBadge
                        mode={effectiveGroupImport.bridgeSyncMode}
                        countLabel={`· ${effectiveGroupImport.mirroredChannelCount}/${effectiveGroupImport.totalChannelCount} channels`}
                        className="border border-arena-border bg-arena-surface px-2.5 py-1.5"
                      />
                      {!data.servedFromLocalCache && (
                        <button
                          type="button"
                          disabled={mirroringGroup}
                          onClick={() => void handleMirrorGroup(true)}
                          className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                        >
                          <RefreshCw
                            className={cn(
                              "h-3.5 w-3.5",
                              mirroringGroup &&
                                "animate-spin motion-reduce:animate-none"
                            )}
                            aria-hidden="true"
                          />
                          <span>{mirroringGroup ? "Refreshing…" : "Refresh"}</span>
                        </button>
                      )}
                    </>
                  ) : (
                    !data.servedFromLocalCache && (
                      <button
                        type="button"
                        disabled={mirroringGroup}
                        onClick={() => void handleMirrorGroup(false)}
                        className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {mirroringGroup ? "Mirroring…" : "Mirror Group"}
                        </span>
                      </button>
                    )
                  )}
                  <a
                    href={data.group.arenaUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
                  >
                    <span>Open on Are.na</span>
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </div>
              </div>

              {/* Group View Rail with Inline Slide-Down Content Filter */}
              <div className="mt-7">
                <ArenaFilterRail<GroupTab>
                  label="View"
                  ariaLabel="Group sections"
                  options={groupTabOptions}
                  value={activeTab}
                  onChange={(nextTab) => navigateGroup({ tab: nextTab })}
                  className="min-[521px]:max-w-[260px]"
                />
              </div>
            </header>

            {data.servedFromLocalCache && (
              <div
                role="status"
                className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-4 py-2.5 text-xs text-arena-fg-muted"
              >
                <span>
                  {data.notice ||
                    "Are.na is unreachable — showing locally mirrored group and channels."}
                </span>
                <button
                  type="button"
                  onClick={() => setReloadTick((t) => t + 1)}
                  className="cursor-pointer font-medium text-arena-fg hover:underline"
                >
                  Retry live
                </button>
              </div>
            )}

            <SmoothBanner show={Boolean(banner)} bannerKey={banner ?? "banner"}>
              <div className="mt-5 flex items-center justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-open-border bg-arena-open-bg px-4 py-2.5 text-xs text-arena-open-fg">
                <span className="arena-wrap-anywhere">{banner}</span>
                <Link
                  href="/bridge"
                  className="shrink-0 font-medium underline underline-offset-2"
                >
                  Bridge Jobs
                </Link>
              </div>
            </SmoothBanner>

            <SmoothBanner show={Boolean(error)} bannerKey={error ?? "error"}>
              <div className="mt-5 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-4 py-2.5 text-xs text-arena-private-fg">
                {error}
              </div>
            </SmoothBanner>

            <SmoothViewStage
              viewKey={`${activeTab}:${activeTab === "contents" ? contentFilter : ""}`}
              dimmed={activeTab === "contents" && isRefreshing}
            >
              {/* TAB 1: CONTENTS */}
              {activeTab === "contents" && (
                <div className="space-y-10 pt-8">
                {data.channels.length === 0 && data.blocks.length === 0 ? (
                  <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-6 py-12 text-center text-xs text-arena-fg-muted">
                    No group contents match this filter.
                  </div>
                ) : (
                  <>
                    {(() => {
                      const visibleChannels = data.channels.slice(
                        0,
                        contentsBatch.visibleCount
                      );
                      if (visibleChannels.length === 0) return null;
                      return (
                      <section aria-label="Group channels" className="space-y-4">
                        <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                          Channels (
                          {hasMoreRemote &&
                          data.group.channelCount > data.channels.length
                            ? `${data.channels.length} of ${data.group.channelCount}`
                            : Math.max(
                                data.group.channelCount,
                                data.channels.length
                              )}
                          )
                        </h2>
                        <div className="arena-block-grid">
                          {visibleChannels.map((ch) => {
                            const ownerSlug =
                              ch.ownerSlug || data.group.ownerSlug || "are.na";
                            const isMirrored = Boolean(
                              ch.localImport?.imported ||
                                mirroredChannelIds[ch.arenaChannelId]
                            );
                            const tileHref = ch.localImport?.imported
                              ? `/${encodeURIComponent(ch.localImport.localOwnerUsername)}/${encodeURIComponent(ch.localImport.localChannelSlug)}`
                              : `/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(ch.slug)}`;
                            const prefetchSlug = ch.localImport?.imported
                              ? ch.localImport.localChannelSlug
                              : ch.slug;
                            return (
                              <article
                                key={ch.arenaChannelId}
                                className="arena-block-cell group flex min-w-0 flex-col"
                              >
                                <ArenaChannelTile
                                  title={ch.title}
                                  ownerLabel={ownerSlug}
                                  blockCount={ch.blockCount}
                                  visibility={ch.visibility}
                                  subtitle={ch.descriptionMd || undefined}
                                  href={tileHref}
                                  prefetchHandlers={createRoutePrefetchHandlers(
                                    channelRouteKey(prefetchSlug)
                                  )}
                                />
                                <div className="mt-[10px] flex min-h-[36px] items-center justify-center px-1">
                                  <MirrorChannelButton
                                    isMirrored={isMirrored}
                                    syncMode={
                                      ch.localImport?.bridgeSyncMode ??
                                      (mirroredChannelIds[ch.arenaChannelId]
                                        ? "pull_mirror"
                                        : null)
                                    }
                                    busy={mirroringChannelSlug === ch.slug}
                                    size="compact"
                                    label="Mirror Locally"
                                    onClick={() =>
                                      void handleMirrorChannel(ch, isMirrored)
                                    }
                                  />
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      </section>
                      );
                    })()}

                    {(() => {
                      const remainingForBlocks = Math.max(
                        0,
                        contentsBatch.visibleCount - data.channels.length
                      );
                      const visibleBlocks = data.blocks.slice(
                        0,
                        remainingForBlocks
                      );
                      if (visibleBlocks.length === 0) return null;
                      return (
                      <section aria-label="Group blocks" className="space-y-4">
                        <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                          Blocks (
                          {contentFilter === "Block" &&
                          (data.meta?.totalCount ?? 0) > data.blocks.length
                            ? `${data.blocks.length} of ${data.meta?.totalCount}`
                            : contentFilter === "Block"
                              ? Math.max(
                                  data.meta?.totalCount ?? 0,
                                  data.blocks.length
                                )
                              : hasMoreRemote
                                ? `${data.blocks.length}+`
                                : data.blocks.length}
                          )
                        </h2>
                        <div className="arena-block-grid">
                          {visibleBlocks.map((block) => {
                            const isConnectOpen =
                              openConnectBlockId === block.arenaBlockId;
                            const canonicalId =
                              buildCanonicalBlockId({
                                localBlockId: null,
                                arenaBlockId: block.arenaBlockId,
                              }) ?? `arena-${block.arenaBlockId}`;
                            const siblingIds = data.blocks.map(
                              (b) => `arena-${b.arenaBlockId}`
                            );
                            const openRemoteBlock = () => {
                              const seedBlock: BlockSummary = {
                                id: canonicalId,
                                authorId: `arena-remote-${block.authorSlug || "arena"}`,
                                type: block.type,
                                title: block.title,
                                descriptionMd: block.descriptionMd,
                                contentMd: block.contentMd,
                                sourceUrl: block.sourceUrl,
                                embedHtml: block.embedHtml,
                                localFilePath:
                                  block.previewImageUrl || block.thumbnailUrl,
                                thumbFilePath:
                                  block.thumbnailUrl || block.previewImageUrl,
                                mimeType: block.attachmentContentType,
                                fileSizeBytes: block.attachmentFileSize,
                                width: null,
                                height: null,
                                linkedChannelId: null,
                                linkedChannel: null,
                                altText: block.title,
                                origin: "arena_bridged",
                                arenaBlockId: block.arenaBlockId,
                                authorUsername: block.authorSlug || "are.na",
                                authorFullName: block.authorName,
                                ownership: "external_arena",
                                commentCount: 0,
                                createdAt:
                                  block.updatedAt || new Date().toISOString(),
                                updatedAt:
                                  block.updatedAt || new Date().toISOString(),
                              };
                              openBlockModal(
                                canonicalId,
                                siblingIds,
                                undefined,
                                seedBlock
                              );
                            };
                            return (
                              <article
                                key={block.arenaBlockId}
                                className="relative flex min-w-0 flex-col justify-between rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-3"
                              >
                                <button
                                  type="button"
                                  onClick={openRemoteBlock}
                                  className="aspect-square w-full cursor-pointer overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-left"
                                >
                                  {block.thumbnailUrl ||
                                  block.previewImageUrl ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                      src={
                                        block.thumbnailUrl ||
                                        block.previewImageUrl ||
                                        ""
                                      }
                                      alt={block.title || block.type}
                                      referrerPolicy="no-referrer"
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    <div className="flex h-full w-full items-center justify-center p-3">
                                      <p className="arena-wrap-anywhere line-clamp-6 text-xs leading-relaxed text-arena-fg-secondary">
                                        {block.contentMd ||
                                          block.title ||
                                          block.type}
                                      </p>
                                    </div>
                                  )}
                                </button>

                                <div className="mt-3 flex min-w-0 items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={openRemoteBlock}
                                    className="min-w-0 cursor-pointer truncate text-left text-xs font-medium text-arena-fg hover:underline"
                                  >
                                    {block.title || `Untitled ${block.type}`}
                                  </button>
                                  <button
                                    type="button"
                                    data-connect-trigger="true"
                                    onClick={(e) => {
                                      connectTriggerRef.current = e.currentTarget;
                                      setOpenConnectBlockId(
                                        isConnectOpen
                                          ? null
                                          : block.arenaBlockId
                                      );
                                    }}
                                    className="shrink-0 cursor-pointer rounded-[2px] border border-arena-border bg-arena-surface px-2 py-1 text-[11px] font-medium text-arena-fg hover:border-arena-border-strong"
                                  >
                                    Connect &rarr;
                                  </button>
                                </div>

                                {isConnectOpen && (
                                  <BridgeConnectPopover
                                    arenaBlockId={block.arenaBlockId}
                                    blockTitle={block.title}
                                    open={isConnectOpen}
                                    triggerRef={connectTriggerRef}
                                    align="end"
                                    onClose={() =>
                                      setOpenConnectBlockId(null)
                                    }
                                    onJobQueued={(job) =>
                                      setBanner(
                                        `Queued “${job.name}” to mirror and connect locally.`
                                      )
                                    }
                                  />
                                )}
                              </article>
                            );
                          })}
                        </div>
                      </section>
                      );
                    })()}

                    {(contentsBatch.hasMore || hasMoreRemote) && (
                      <InfiniteScrollSentinel
                        onIntersect={handleLoadMoreContents}
                        disabled={loading || loadingMore}
                        triggerKey={`${contentsBatch.visibleCount}|${totalLoadedContents}|${loadedPage}`}
                      />
                    )}

                    {loadingMore && (
                      <p className="py-4 text-center text-xs text-arena-fg-muted">
                        Loading more…
                      </p>
                    )}
                  </>
                )}
              </div>
            )}

            {/* TAB 2: MEMBERS */}
            {activeTab === "members" && (
              <section aria-label="Group members" className="pt-8">
                {data.members.length === 0 ? (
                  <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-6 py-12 text-center text-xs text-arena-fg-muted">
                    No members returned for this group.
                  </div>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {data.members.map((member) => (
                      <div
                        key={member.id}
                        className="flex min-w-0 items-center justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-4"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-xs font-medium text-arena-fg-muted">
                            {member.avatarUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={member.avatarUrl}
                                alt={member.name}
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              member.initials
                            )}
                          </div>
                          <div className="min-w-0">
                            <Link
                              href={`/${encodeURIComponent(member.slug)}`}
                              className="block truncate text-sm font-medium text-arena-fg hover:underline"
                            >
                              {member.name}
                            </Link>
                            <p className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                              @{member.slug}
                            </p>
                          </div>
                        </div>

                        <span className="arena-mono-axis shrink-0 text-[11px] capitalize text-arena-fg-muted">
                          {member.role}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* TAB 3: INVITE LINK (Copy link, Generate new code, Revoke code) */}
            {activeTab === "invite" && (
              <section
                aria-label="Group invite link management"
                className="max-w-2xl space-y-5 pt-8"
              >
                <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface/60 p-5 sm:p-6">
                  <div className="flex items-center gap-2 text-xs font-medium text-arena-fg">
                    <KeyRound
                      className="h-3.5 w-3.5 text-arena-fg-muted"
                      aria-hidden="true"
                    />
                    <span>Are.na Group Invite Link</span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-arena-fg-muted">
                    Share this invite link to add collaborators to{" "}
                    <span className="font-medium text-arena-fg">
                      {data.group.name}
                    </span>
                    . Generating a new code or revoking immediately invalidates
                    the previous code on Are.na.
                  </p>

                  {invite ? (
                    <div className="mt-4 space-y-3">
                      <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 py-2.5">
                        <p className="text-[10px] uppercase tracking-wider text-arena-fg-subtle">
                          Active Invite URL
                        </p>
                        <p className="arena-mono-axis arena-wrap-anywhere mt-1 text-xs text-arena-fg">
                          {invite.url}
                        </p>
                        <p className="arena-mono-axis mt-1.5 text-[11px] text-arena-fg-muted">
                          Code: {invite.code}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyInvite()}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90"
                        >
                          {inviteCopied ? (
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>
                            {inviteCopied ? "Copied link" : "Copy link"}
                          </span>
                        </button>

                        {data.writeEnabled && (
                          <>
                            <button
                              type="button"
                              disabled={inviteBusy}
                              onClick={() => void handleGenerateInvite()}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                            >
                              <RefreshCw
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              <span>Generate new code</span>
                            </button>

                            <button
                              type="button"
                              disabled={inviteBusy}
                              onClick={() => void handleRevokeInvite()}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3 py-1.5 text-xs font-medium text-arena-private-fg transition-opacity hover:opacity-90 disabled:opacity-50"
                            >
                              <Trash2
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              <span>Revoke code</span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 space-y-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-4">
                      <div className="flex items-center gap-2 text-xs text-arena-fg-secondary">
                        <Users
                          className="h-3.5 w-3.5 text-arena-fg-muted"
                          aria-hidden="true"
                        />
                        <span>
                          No active invite code visible for this group.
                        </span>
                      </div>

                      {data.writeEnabled ? (
                        <button
                          type="button"
                          disabled={inviteBusy}
                          onClick={() => void handleGenerateInvite()}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3.5 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                          <RefreshCw
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                          <span>
                            {inviteBusy
                              ? "Generating..."
                              : "Generate new code"}
                          </span>
                        </button>
                      ) : (
                        <p className="text-[11px] text-arena-fg-muted">
                          Connect a Write-scoped Are.na token (and hold group
                          admin permissions) to generate or revoke invite links.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </section>
            )}
            </SmoothViewStage>
          </>
        ) : null}
      </main>
    </div>
  );
}
