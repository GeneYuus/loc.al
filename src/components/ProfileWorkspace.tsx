"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useChromeChannelCreated } from "@/components/AppChrome";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { BlockCard } from "@/components/BlockCard";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { PaginationBar } from "@/components/PaginationBar";
import { seedBlockPreviews } from "@/lib/block-cache";
import { subscribeBlockCreatedEvent } from "@/lib/create-flow";
import { toMediaUrl } from "@/lib/media-url";
import {
  buildUrlWithParams,
  DEFAULT_GRID_PAGE_SIZE,
  paginateItems,
  parsePageParam,
} from "@/lib/pagination";
import {
  channelRouteKey,
  createRoutePrefetchHandlers,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  profileRouteKey,
} from "@/lib/route-cache";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  BlockOrigin,
  ChannelSummary,
  ProfileResponse,
  ProfileSortMode,
} from "@/lib/types";
import { cn } from "@/lib/utils";

import { useAuth } from "@/components/AuthProvider";

type ProfileTab = "channels" | "blocks" | "collected";
type VisibilityFilter = "all" | ChannelVisibility;
type OriginFilter = "all" | BlockOrigin;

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

const VISIBILITY_BORDER: Record<ChannelVisibility, string> = {
  open: "border-arena-open-border",
  closed: "border-arena-closed-border",
  private: "border-arena-private-border",
};

const NewChannelModal = dynamic(
  () => import("@/components/NewChannelModal").then((m) => m.NewChannelModal),
  { ssr: false }
);

interface ProfileFetchResult {
  profile?: ProfileResponse;
  error?: string;
  dbUnavailable?: boolean;
}

export interface ProfileWorkspaceProps {
  username: string;
}

export function ProfileWorkspace({ username }: ProfileWorkspaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const { user: authUser, authenticated } = useAuth();

  const rawTab = searchParams.get("tab");
  const activeTab: ProfileTab =
    rawTab === "blocks" || rawTab === "collected" ? rawTab : "channels";

  const rawSort = searchParams.get("sort");
  const sort: ProfileSortMode =
    rawSort === "alpha" || rawSort === "connections" ? rawSort : "updated";

  const rawVis = searchParams.get("visibility");
  const visibility: VisibilityFilter =
    rawVis === "open" || rawVis === "closed" || rawVis === "private"
      ? rawVis
      : "all";

  const rawOrigin = searchParams.get("origin");
  const origin: OriginFilter =
    rawOrigin === "local" || rawOrigin === "arena_bridged" ? rawOrigin : "all";

  const currentPage = parsePageParam(searchParams.get("page"));

  const updateUrlParams = useCallback(
    (
      updates: Record<string, string | number | null | undefined>,
      scroll = false
    ) => {
      const nextUrl = buildUrlWithParams(pathname, searchParams, updates);
      router.push(nextUrl, { scroll });
    },
    [pathname, router, searchParams]
  );

  const queryString = useMemo(() => {
    const params = new URLSearchParams({
      sort,
      visibility,
      origin,
    });
    return params.toString();
  }, [sort, visibility, origin]);

  const routeKey = profileRouteKey(username, queryString);
  const initialCached = getCachedRoute<ProfileFetchResult>(routeKey);

  const [data, setData] = useState<ProfileResponse | null>(
    initialCached?.data.profile ?? null
  );
  const [loadedKey, setLoadedKey] = useState<string | null>(
    initialCached?.data.profile ? `${routeKey}|0` : null
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [confirmRemoveMirrorId, setConfirmRemoveMirrorId] = useState<string | null>(null);
  const [removingMirrorId, setRemovingMirrorId] = useState<string | null>(null);
  const [mirrorActionNotice, setMirrorActionNotice] = useState<string | null>(null);
  const [mirrorActionError, setMirrorActionError] = useState<string | null>(null);

  const requestKey = `${routeKey}|${reloadTick}`;
  const loading = loadedKey !== requestKey;

  const reload = useCallback(() => {
    invalidateRouteCache(`/api/users/${encodeURIComponent(username)}`);
    setReloadTick((t) => t + 1);
  }, [username]);

  const handleRemoveExternalMirror = useCallback(async (channel: ChannelSummary) => {
    setRemovingMirrorId(channel.id);
    setMirrorActionError(null);
    setMirrorActionNotice(null);
    try {
      const res = await fetch(
        `/api/sync/followed/${encodeURIComponent(channel.id)}`,
        { method: "DELETE" }
      );
      const payload = (await res.json().catch(() => ({}))) as {
        removed?: boolean;
        removedChannelTitle?: string;
        removedOrphanBlocks?: number;
        preservedCollectedBlocks?: number;
        removedMediaFiles?: number;
        freedBytes?: number;
        error?: string;
      };
      if (!res.ok) {
        setMirrorActionError(
          payload.error ?? "Unable to remove local channel mirror."
        );
        return;
      }
      setConfirmRemoveMirrorId(null);
      const freedLabel =
        payload.freedBytes && payload.freedBytes > 0
          ? `, ${(payload.freedBytes / (1024 * 1024)).toFixed(payload.freedBytes >= 1024 * 1024 ? 1 : 2)} MB disk freed`
          : "";
      setMirrorActionNotice(
        `Removed local mirror “${payload.removedChannelTitle || channel.title}” (${payload.removedOrphanBlocks ?? 0} uncollected blocks cleared${freedLabel}; ${payload.preservedCollectedBlocks ?? 0} collected blocks preserved; Are.na untouched).`
      );
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/blocks");
      invalidateRouteCache("/api/sync");
      reload();
    } catch {
      setMirrorActionError("Network error while removing local mirror.");
    } finally {
      setRemovingMirrorId(null);
    }
  }, [reload]);

  useEffect(() => {
    return subscribeBlockCreatedEvent(() => {
      reload();
    });
  }, [reload]);

  useEffect(() => {
    let cancelled = false;
    const currentKey = `${routeKey}|${reloadTick}`;

    const applyResult = (result: ProfileFetchResult) => {
      if (cancelled) return;
      if (result.dbUnavailable) {
        setDbUnavailable(true);
        setError(result.error ?? "PostgreSQL 17 is not connected.");
        setData(null);
      } else if (!result.profile) {
        setDbUnavailable(false);
        setError(result.error ?? "Profile not found.");
        setData(null);
      } else {
        setDbUnavailable(false);
        setError(null);
        setData(result.profile);
      }
      setLoadedKey(currentKey);
    };

    const fetcher = async (): Promise<ProfileFetchResult> => {
      const res = await fetch(routeKey, { cache: "no-store" });
      const json = (await res.json()) as Partial<ProfileResponse> & {
        error?: string;
        dbUnavailable?: boolean;
      };
      if (res.status === 503 || json.dbUnavailable) {
        return {
          dbUnavailable: true,
          error: json.error ?? "PostgreSQL 17 is not connected.",
        };
      }
      if (!res.ok || !json.user) {
        return { error: json.error ?? "Profile not found." };
      }
      return { profile: json as ProfileResponse };
    };

    const cached = getCachedRoute<ProfileFetchResult>(routeKey);
    if (cached?.data.profile && reloadTick === 0) {
      const timer = window.setTimeout(() => {
        applyResult(cached.data);
      }, 0);
      void fetchRouteSWR(routeKey, fetcher, {
        onUpdate: applyResult,
      }).catch(() => undefined);

      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    }

    fetchRouteSWR(routeKey, fetcher, {
      force: reloadTick > 0,
      onUpdate: applyResult,
    })
      .then((result) => {
        applyResult(result);
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to load user profile.");
          setData(null);
          setLoadedKey(currentKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [routeKey, reloadTick]);

  const handleChannelCreated = useCallback(
    (channel: ChannelSummary) => {
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      router.push(`/${channel.ownerUsername}/${channel.slug}`);
    },
    [router]
  );

  useChromeChannelCreated(handleChannelCreated);

  const blockIds = useMemo(
    () => (data?.blocks ?? []).map((b) => b.id),
    [data?.blocks]
  );
  const collectedBlocks = useMemo(
    () => data?.collectedBlocks ?? [],
    [data?.collectedBlocks]
  );
  const collectedBlockIds = useMemo(
    () => collectedBlocks.map((b) => b.id),
    [collectedBlocks]
  );
  const collectedCount =
    data?.counts.collectedBlocks ?? collectedBlocks.length;

  useEffect(() => {
    if (data?.blocks?.length) seedBlockPreviews(data.blocks);
    if (data?.collectedBlocks?.length) seedBlockPreviews(data.collectedBlocks);
  }, [data?.blocks, data?.collectedBlocks]);

  const paginatedChannels = useMemo(
    () => paginateItems(data?.channels ?? [], currentPage, 18),
    [data?.channels, currentPage]
  );
  const paginatedBlocks = useMemo(
    () => paginateItems(data?.blocks ?? [], currentPage, DEFAULT_GRID_PAGE_SIZE),
    [data?.blocks, currentPage]
  );
  const paginatedCollected = useMemo(
    () =>
      paginateItems(collectedBlocks, currentPage, DEFAULT_GRID_PAGE_SIZE),
    [collectedBlocks, currentPage]
  );

  const isViewingOwnProfile = Boolean(
    data &&
      (authUser
        ? authUser.username.toLowerCase() === data.user.username.toLowerCase()
        : data.user.isLocalOwner)
  );

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="mx-auto max-w-[1440px] px-[65px] py-[35px] max-[520px]:p-[15px]">
        {loading && !data ? (
          <p className="py-16 text-center text-sm text-arena-fg-muted">
            Loading profile...
          </p>
        ) : dbUnavailable || error || !data ? (
          <section className="mx-auto my-12 max-w-lg rounded-[3px] border border-arena-border bg-arena-surface p-8">
            <h1 className="text-lg font-medium text-arena-fg">
              {dbUnavailable ? "PostgreSQL not connected" : "Profile unavailable"}
            </h1>
            <p className="mt-2 text-sm text-arena-fg-secondary">
              {error ?? "This user profile could not be found."}
            </p>
            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={reload}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
              <Link
                href="/"
                className="rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
              >
                Back to Feed
              </Link>
            </div>
          </section>
        ) : (
          <>
            {/* Profile Header */}
            <section className="border-b border-arena-surface pb-8">
              <div className="flex flex-col justify-between gap-6 md:flex-row md:items-end">
                <div className="min-w-0 space-y-2">
                  <p className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                    @{data.user.username}
                  </p>
                  <h1 className="arena-wrap-anywhere text-balance text-2xl font-medium tracking-tight text-arena-fg md:text-4xl">
                    {data.user.fullName || data.user.username}
                  </h1>
                  <p className="text-xs text-arena-fg-muted">
                    <span className="arena-mono-axis">{data.counts.channels}</span>{" "}
                    {data.counts.channels === 1 ? "channel" : "channels"} ·{" "}
                    <span className="arena-mono-axis">{data.counts.blocks}</span>{" "}
                    {data.counts.blocks === 1 ? "block" : "blocks"}
                    {collectedCount > 0 && (
                      <>
                        {" "}
                        · <span className="arena-mono-axis">{collectedCount}</span>{" "}
                        collected
                      </>
                    )}
                  </p>
                </div>

                {isViewingOwnProfile && (
                  <button
                    type="button"
                    onClick={() => setNewChannelOpen(true)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 self-start rounded-[3px] border border-arena-fg bg-arena-fg px-3.5 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 md:self-auto"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>New Channel</span>
                  </button>
                )}
              </div>

              {/* Tabs, Sort, and Filters */}
              <div className="mt-7 flex flex-wrap items-center justify-between gap-4">
                {/* Channels / My Blocks / Collected Tabs */}
                <div
                  role="tablist"
                  aria-label="Profile sections"
                  className="inline-flex flex-wrap items-center gap-1 rounded-[3px] border border-arena-border bg-arena-surface p-1"
                >
                  {(
                    [
                      {
                        id: "channels",
                        label: `Channels (${data.counts.channels})`,
                      },
                      {
                        id: "blocks",
                        label: isViewingOwnProfile
                          ? `My Blocks (${data.counts.blocks})`
                          : `Blocks (${data.counts.blocks})`,
                      },
                      {
                        id: "collected",
                        label: `Collected (${collectedCount})`,
                      },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === tab.id}
                      onClick={() =>
                        updateUrlParams({
                          tab: tab.id === "channels" ? null : tab.id,
                          page: null,
                        })
                      }
                      className={cn(
                        "cursor-pointer whitespace-nowrap rounded-[2px] px-3 py-1 text-xs font-medium transition-colors",
                        activeTab === tab.id
                          ? "border border-arena-border bg-arena-bg text-arena-fg"
                          : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                      )}
                    >
                      {tab.label}
                    </button>
                  ))}
                  <Link
                    href={`/${encodeURIComponent(data.user.username)}/following`}
                    className="whitespace-nowrap rounded-[2px] border border-transparent px-3 py-1 text-xs font-medium text-arena-fg-muted transition-colors hover:text-arena-fg"
                  >
                    Following
                  </Link>
                </div>

                {/* Sort & Filter Controls */}
                <div className="flex flex-wrap items-center gap-2.5">
                  {/* Sort Selector */}
                  <label className="inline-flex items-center gap-1.5 text-xs text-arena-fg-muted">
                    <span>Sort</span>
                    <select
                      value={sort}
                      onChange={(e) => {
                        const nextSort = e.target.value as ProfileSortMode;
                        updateUrlParams({
                          sort: nextSort === "updated" ? null : nextSort,
                          page: null,
                        });
                      }}
                      aria-label="Sort profile items"
                      className="rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs font-medium text-arena-fg focus:border-arena-focus focus:outline-none"
                    >
                      <option value="updated">Recently Updated</option>
                      <option value="alpha">Alphabetical</option>
                      <option value="connections">Most Connected</option>
                    </select>
                  </label>

                  {/* Visibility Filter (Channels tab) */}
                  {activeTab === "channels" && (
                    <div
                      role="group"
                      aria-label="Filter by visibility"
                      className="inline-flex items-center gap-1 rounded-[3px] border border-arena-border bg-arena-surface p-1"
                    >
                      {(["all", "open", "closed", "private"] as const).map(
                        (vis) => (
                          <button
                            key={vis}
                            type="button"
                            onClick={() =>
                              updateUrlParams({
                                visibility: vis === "all" ? null : vis,
                                page: null,
                              })
                            }
                            className={cn(
                              "cursor-pointer whitespace-nowrap rounded-[2px] px-2.5 py-1 text-xs capitalize transition-colors",
                              visibility === vis
                                ? "border border-arena-border bg-arena-bg font-medium text-arena-fg"
                                : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                            )}
                          >
                            {vis}
                          </button>
                        )
                      )}
                    </div>
                  )}

                  {/* Origin Filter */}
                  <div
                    role="group"
                    aria-label="Filter by origin"
                    className="inline-flex items-center gap-1 rounded-[3px] border border-arena-border bg-arena-surface p-1"
                  >
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "local", label: "Local" },
                        { id: "arena_bridged", label: "Are.na" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          updateUrlParams({
                            origin: opt.id === "all" ? null : opt.id,
                            page: null,
                          })
                        }
                        className={cn(
                          "cursor-pointer whitespace-nowrap rounded-[2px] px-2.5 py-1 text-xs transition-colors",
                          origin === opt.id
                            ? "border border-arena-border bg-arena-bg font-medium text-arena-fg"
                            : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            {/* Body */}
            {activeTab === "channels" ? (
              <section aria-label="Profile channels" className="pt-8">
                {mirrorActionNotice && (
                  <p
                    role="status"
                    className="mb-4 rounded-[3px] border border-arena-open-border bg-arena-open-bg px-3.5 py-2.5 text-xs text-arena-open-fg"
                  >
                    {mirrorActionNotice}
                  </p>
                )}
                {mirrorActionError && (
                  <p
                    role="alert"
                    className="mb-4 rounded-[3px] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                  >
                    {mirrorActionError}
                  </p>
                )}
                {data.channels.length === 0 ? (
                  <div className="rounded-[3px] border border-arena-border bg-arena-surface px-6 py-12 text-center">
                    <p className="text-sm text-arena-fg-secondary">
                      No channels match these filters.
                    </p>
                  </div>
                ) : (
                  <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                    {paginatedChannels.items.map((channel) => {
                      const canRemoveMirror =
                        !data.user.isLocalOwner &&
                        channel.isOwnChannel === false &&
                        authenticated &&
                        Boolean(channel.arenaChannelId);
                      const confirming = confirmRemoveMirrorId === channel.id;
                      const busy = removingMirrorId === channel.id;

                      return (
                        <div
                          key={channel.id}
                          className={cn(
                            "group flex min-w-0 flex-col justify-between rounded-[3px] border bg-arena-bg transition-colors hover:bg-arena-surface",
                            VISIBILITY_BORDER[channel.visibility]
                          )}
                        >
                          <Link
                            href={`/${channel.ownerUsername}/${channel.slug}`}
                            {...createRoutePrefetchHandlers(
                              channelRouteKey(channel.slug)
                            )}
                            className="flex min-w-0 flex-1 flex-col justify-between p-5"
                          >
                            <div className="min-w-0 space-y-1.5">
                              <div className="flex items-center justify-between gap-2 text-xs text-arena-fg-muted">
                                <span
                                  className={cn(
                                    "inline-flex items-center gap-1.5 capitalize",
                                    VISIBILITY_TEXT[channel.visibility]
                                  )}
                                >
                                  <ArenaIcon
                                    name={VISIBILITY_ICON[channel.visibility]}
                                    size={12}
                                  />
                                  <span>{channel.visibility}</span>
                                </span>
                                <div className="flex shrink-0 items-center gap-2">
                                  {channel.arenaChannelId && (
                                    <span className="text-[11px] font-medium text-arena-fg">
                                      ↗ Are.na
                                    </span>
                                  )}
                                  <span className="arena-mono-axis">
                                    {channel.blockCount}{" "}
                                    {channel.blockCount === 1
                                      ? "block"
                                      : "blocks"}
                                  </span>
                                </div>
                              </div>

                              <h2
                                className={cn(
                                  "truncate text-lg font-medium tracking-tight",
                                  VISIBILITY_TEXT[channel.visibility]
                                )}
                              >
                                {channel.title}
                              </h2>

                              {channel.descriptionMd && (
                                <p className="arena-wrap-anywhere line-clamp-2 text-xs leading-relaxed text-arena-fg-muted">
                                  {channel.descriptionMd}
                                </p>
                              )}
                            </div>

                            {/* 4-slot preview strip */}
                            <div className="mt-4 grid grid-cols-4 gap-2">
                              {[0, 1, 2, 3].map((slot) => {
                                const preview = channel.previewBlocks?.[slot];
                                const thumbUrl = preview
                                  ? toMediaUrl(
                                      preview.thumbFilePath ||
                                        preview.localFilePath
                                    )
                                  : null;

                                return (
                                  <div
                                    key={slot}
                                    className="flex aspect-square items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface"
                                  >
                                    {preview ? (
                                      thumbUrl ? (
                                        // eslint-disable-next-line @next/next/no-img-element
                                        <img
                                          src={thumbUrl}
                                          alt={preview.title || preview.type}
                                          loading="lazy"
                                          decoding="async"
                                          referrerPolicy="no-referrer"
                                          className="h-full w-full object-cover"
                                        />
                                      ) : (
                                        <span className="line-clamp-3 p-1.5 text-[10px] leading-tight text-arena-fg-muted">
                                          {preview.title ||
                                            preview.contentMd ||
                                            preview.type}
                                        </span>
                                      )
                                    ) : (
                                      <span
                                        aria-hidden="true"
                                        className="text-arena-fg-subtle opacity-30"
                                      >
                                        ·
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </Link>

                          {canRemoveMirror && (
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-arena-border/70 px-5 py-2.5 text-[11px]">
                              {confirming ? (
                                <>
                                  <span className="text-arena-fg-muted">
                                    Local only · Are.na untouched
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        void handleRemoveExternalMirror(channel)
                                      }
                                      className="cursor-pointer font-medium text-arena-private-fg hover:underline disabled:opacity-50"
                                    >
                                      {busy ? "Removing…" : "Confirm remove"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        setConfirmRemoveMirrorId(null)
                                      }
                                      className="cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </>
                              ) : (
                                <>
                                  <span className="text-arena-fg-muted">
                                    Read-only local mirror
                                  </span>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      setConfirmRemoveMirrorId(channel.id)
                                    }
                                    className="inline-flex cursor-pointer items-center gap-1 text-arena-fg-muted transition-colors hover:text-arena-private-fg hover:underline disabled:opacity-50"
                                  >
                                    <Trash2
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    <span>Remove local mirror</span>
                                  </button>
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {data.channels.length > 0 && (
                  <PaginationBar
                    className="mt-8"
                    page={paginatedChannels.page}
                    totalPages={paginatedChannels.totalPages}
                    totalItems={paginatedChannels.totalItems}
                    itemLabel={data.channels.length === 1 ? "channel" : "channels"}
                    onPageChange={(p) =>
                      updateUrlParams({ page: p > 1 ? p : null }, true)
                    }
                    getPageHref={(p) =>
                      buildUrlWithParams(pathname, searchParams, {
                        page: p > 1 ? p : null,
                      })
                    }
                  />
                )}
              </section>
            ) : activeTab === "blocks" ? (
              <section aria-label="Profile authored blocks" className="pt-8">
                {data.blocks.length === 0 ? (
                  <div className="rounded-[3px] border border-arena-border bg-arena-surface px-6 py-12 text-center">
                    <p className="text-sm text-arena-fg-secondary">
                      No authored blocks match these filters.
                    </p>
                    <Link
                      href="/"
                      className="mt-4 inline-flex items-center gap-1 text-xs font-medium text-arena-fg hover:underline"
                    >
                      <span>Return to Feed</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                ) : (
                  <>
                    <div className="arena-block-grid">
                      {paginatedBlocks.items.map((block, idx) => (
                        <BlockCard
                          key={block.id}
                          block={block}
                          priority={idx < 4}
                          onOpen={(b) =>
                            openBlockModal(b.id, blockIds, reload, b)
                          }
                          onConnectionsChanged={reload}
                        />
                      ))}
                    </div>
                    <PaginationBar
                      className="mt-8"
                      page={paginatedBlocks.page}
                      totalPages={paginatedBlocks.totalPages}
                      totalItems={paginatedBlocks.totalItems}
                      itemLabel={data.blocks.length === 1 ? "block" : "blocks"}
                      onPageChange={(p) =>
                        updateUrlParams({ page: p > 1 ? p : null }, true)
                      }
                      getPageHref={(p) =>
                        buildUrlWithParams(pathname, searchParams, {
                          page: p > 1 ? p : null,
                        })
                      }
                    />
                  </>
                )}
              </section>
            ) : (
              <section aria-label="Collected external blocks" className="pt-8">
                {collectedBlocks.length === 0 ? (
                  <div className="rounded-[3px] border border-arena-border bg-arena-surface px-6 py-10 text-center">
                    <p className="text-sm text-arena-fg-secondary">
                      No collected blocks yet.
                    </p>
                    <Link
                      href="/?mode=explore"
                      className="mt-3.5 inline-flex items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-3.5 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
                    >
                      <span>Explore Are.na</span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                ) : (
                  <>
                    <div className="arena-block-grid">
                      {paginatedCollected.items.map((block, idx) => (
                        <BlockCard
                          key={block.id}
                          block={block}
                          priority={idx < 4}
                          onOpen={(b) =>
                            openBlockModal(b.id, collectedBlockIds, reload, b)
                          }
                          onConnectionsChanged={reload}
                        />
                      ))}
                    </div>
                    <PaginationBar
                      className="mt-8"
                      page={paginatedCollected.page}
                      totalPages={paginatedCollected.totalPages}
                      totalItems={paginatedCollected.totalItems}
                      itemLabel={
                        collectedBlocks.length === 1 ? "block" : "blocks"
                      }
                      onPageChange={(p) =>
                        updateUrlParams({ page: p > 1 ? p : null }, true)
                      }
                      getPageHref={(p) =>
                        buildUrlWithParams(pathname, searchParams, {
                          page: p > 1 ? p : null,
                        })
                      }
                    />
                  </>
                )}
              </section>
            )}
          </>
        )}
      </main>

      {newChannelOpen && (
        <NewChannelModal
          open={newChannelOpen}
          onClose={() => setNewChannelOpen(false)}
          onCreated={handleChannelCreated}
        />
      )}
    </div>
  );
}
