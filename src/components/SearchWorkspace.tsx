"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { MessageSquare, RefreshCw, Search, X } from "lucide-react";
import { ArenaChannelTile } from "@/components/ArenaChannelTile";
import { ArenaFilterRail } from "@/components/ArenaFilterRail";
import { ArenaOriginMark } from "@/components/ArenaOriginMark";
import { BlockCard } from "@/components/BlockCard";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { MirroredStatusBadge } from "@/components/MirroredStatusBadge";
import { useChromeSearchBinding } from "@/components/AppChrome";
import {
  SmoothViewStage,
  syncUrlInPlace,
} from "@/components/SmoothTransitions";
import { seedBlockPreviews } from "@/lib/block-cache";
import { formatStableDate } from "@/lib/count-utils";
import { toMediaUrl } from "@/lib/media-url";
import {
  buildUrlWithParams,
  DEFAULT_GRID_PAGE_SIZE,
} from "@/lib/pagination";
import {
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  ROUTE_CACHE_DEFAULT_STALE_MS,
  RouteFetchError,
  scheduleRoutePrefetch,
  searchRouteKey,
} from "@/lib/route-cache";
import type {
  BlockSummary,
  SearchOriginFilter,
  SearchResponse,
  SearchTypeFilter,
} from "@/lib/types";
import { subscribeVaultMutation } from "@/lib/vault-events";

const TYPE_OPTIONS: readonly SearchTypeFilter[] = [
  "All",
  "User",
  "Image",
  "Text",
  "Link",
  "Attachment",
  "Media",
  "Channel",
];

const ORIGIN_OPTIONS: ReadonlyArray<{
  value: SearchOriginFilter;
  label: string;
}> = [
  { value: "All", label: "All Origins" },
  { value: "local", label: "Local" },
  { value: "arena_bridged", label: "Are.na Bridged" },
];

function normalizeType(raw: string | null): SearchTypeFilter {
  if (raw && (TYPE_OPTIONS as readonly string[]).includes(raw)) {
    return raw as SearchTypeFilter;
  }
  return "All";
}

function normalizeOrigin(raw: string | null): SearchOriginFilter {
  if (raw === "local" || raw === "arena_bridged") {
    return raw;
  }
  return "All";
}

function buildSearchApiKey(
  q: string,
  type: SearchTypeFilter,
  origin: SearchOriginFilter
): string {
  const params = new URLSearchParams();
  if (q.trim()) params.set("q", q.trim());
  if (type !== "All") params.set("type", type);
  if (origin !== "All") params.set("origin", origin);
  return searchRouteKey(params.toString());
}

export function SearchWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();

  const urlQuery = searchParams.get("q") ?? "";
  const urlType = normalizeType(searchParams.get("type"));
  const urlOrigin = normalizeOrigin(searchParams.get("origin"));
  const urlSignature = `${urlQuery}|${urlType}|${urlOrigin}`;

  const [activeQuery, setActiveQuery] = useState(urlQuery);
  const [activeType, setActiveType] = useState<SearchTypeFilter>(urlType);
  const [activeOrigin, setActiveOrigin] =
    useState<SearchOriginFilter>(urlOrigin);
  const [prevUrlSignature, setPrevUrlSignature] = useState(urlSignature);

  if (prevUrlSignature !== urlSignature) {
    setPrevUrlSignature(urlSignature);
    setActiveQuery(urlQuery);
    setActiveType(urlType);
    setActiveOrigin(urlOrigin);
  }

  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      setActiveQuery(params.get("q") ?? "");
      setActiveType(normalizeType(params.get("type")));
      setActiveOrigin(normalizeOrigin(params.get("origin")));
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const [draftInput, setDraftInput] = useState<{
    baseQuery: string;
    value: string;
  } | null>(null);
  const inputValue =
    draftInput && draftInput.baseQuery === activeQuery
      ? draftInput.value
      : activeQuery;
  const setInputValue = useCallback(
    (nextValue: string) => {
      setDraftInput({ baseQuery: activeQuery, value: nextValue });
    },
    [activeQuery]
  );

  const routeKey = useMemo(
    () => buildSearchApiKey(activeQuery, activeType, activeOrigin),
    [activeOrigin, activeQuery, activeType]
  );

  const initialCached = getCachedRoute<SearchResponse>(routeKey, {
    touch: false,
  })?.data;

  const [data, setData] = useState<SearchResponse | null>(initialCached ?? null);
  const [error, setError] = useState<string | null>(null);
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(
    initialCached ? `${routeKey}|0` : null
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [prevRouteKey, setPrevRouteKey] = useState(routeKey);

  if (prevRouteKey !== routeKey) {
    setPrevRouteKey(routeKey);
    const nextCached = getCachedRoute<SearchResponse>(routeKey, {
      touch: false,
    })?.data;
    if (nextCached && nextCached.counts) {
      setData(nextCached);
      setError(null);
      setDbUnavailable(false);
      setLoadedKey(`${routeKey}|${reloadTick}`);
    }
  }

  const requestKey = `${routeKey}|${reloadTick}`;
  const loading = loadedKey !== requestKey;
  const isRefreshing = loading && Boolean(data);

  const buildSearchHref = useCallback(
    (next: {
      q?: string;
      type?: SearchTypeFilter;
      origin?: SearchOriginFilter;
    }) => {
      const nextQ = next.q !== undefined ? next.q : activeQuery;
      const nextType = next.type !== undefined ? next.type : activeType;
      const nextOrigin = next.origin !== undefined ? next.origin : activeOrigin;

      return buildUrlWithParams("/search", {
        q: nextQ.trim() || undefined,
        type: nextType !== "All" ? nextType : undefined,
        origin: nextOrigin !== "All" ? nextOrigin : undefined,
      });
    },
    [activeOrigin, activeQuery, activeType]
  );

  const updateSearchState = useCallback(
    (next: {
      q?: string;
      type?: SearchTypeFilter;
      origin?: SearchOriginFilter;
    }) => {
      if (next.q !== undefined) setActiveQuery(next.q);
      if (next.type !== undefined) setActiveType(next.type);
      if (next.origin !== undefined) setActiveOrigin(next.origin);
      syncUrlInPlace(buildSearchHref(next), "replace");
    },
    [buildSearchHref]
  );

  const prefetchSearchFilter = useCallback(
    (overrides: { type?: SearchTypeFilter; origin?: SearchOriginFilter }) => {
      const key = buildSearchApiKey(
        activeQuery,
        overrides.type ?? activeType,
        overrides.origin ?? activeOrigin
      );
      scheduleRoutePrefetch(key, () => fetchJsonRoute<SearchResponse>(key));
    },
    [activeOrigin, activeQuery, activeType]
  );

  const handleNavigateChannel = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router]
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const currentKey = requestKey;

    const applySearch = (payload: SearchResponse) => {
      if (cancelled || !payload?.counts) return;
      setDbUnavailable(false);
      setError(null);
      setData(payload);
      setLoadedKey(currentKey);
      if (payload.blocks?.length) {
        seedBlockPreviews(payload.blocks);
      }
    };

    const fetcher = async (): Promise<SearchResponse> => {
      const payload = await fetchJsonRoute<SearchResponse>(routeKey, {
        signal: controller.signal,
      });
      if (!payload || !payload.counts) {
        throw new RouteFetchError("Search request failed.", { status: 500 });
      }
      return payload;
    };

    const cached = getCachedRoute<SearchResponse>(routeKey, { touch: true });
    if (cached?.data?.counts && reloadTick === 0) {
      if (Date.now() - cached.fetchedAt >= ROUTE_CACHE_DEFAULT_STALE_MS) {
        void fetchRouteSWR<SearchResponse>(routeKey, fetcher, {
          signal: controller.signal,
          onUpdate: applySearch,
        }).catch(() => undefined);
      }
      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    fetchRouteSWR<SearchResponse>(routeKey, fetcher, {
      force: reloadTick > 0,
      signal: controller.signal,
      onUpdate: applySearch,
    })
      .then((payload) => {
        applySearch(payload);
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        if (err instanceof RouteFetchError) {
          setDbUnavailable(err.dbUnavailable);
          setError(
            err.dbUnavailable
              ? err.message ||
                  "PostgreSQL 17 is not connected. Start PostgreSQL to run full-text search."
              : err.message || "Search request failed."
          );
        } else {
          setDbUnavailable(false);
          setError("Unable to reach /api/search.");
        }
        setData(null);
        setLoadedKey(currentKey);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [reloadTick, requestKey, routeKey]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    updateSearchState({ q: inputValue });
  };

  const triggerReload = useCallback(() => {
    invalidateRouteCache("/api/search");
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    return subscribeVaultMutation(() => {
      triggerReload();
    });
  }, [triggerReload]);

  const searchBlocksBatch = useInfiniteScrollBatch(
    data?.blocks.length ?? 0,
    DEFAULT_GRID_PAGE_SIZE,
    requestKey,
    !loading
  );

  const visibleSearchBlocks = useMemo(
    () => (data?.blocks ?? []).slice(0, searchBlocksBatch.visibleCount),
    [data?.blocks, searchBlocksBatch.visibleCount]
  );

  const searchPageBlockIds = useMemo(
    () => (data?.blocks ?? []).map((b) => b.id),
    [data?.blocks]
  );

  const handleOpenSearchBlock = useCallback(
    (b: BlockSummary) => {
      openBlockModal(b.id, searchPageBlockIds, triggerReload, b);
    },
    [openBlockModal, searchPageBlockIds, triggerReload]
  );

  useChromeSearchBinding(inputValue, setInputValue);

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-page-shell">
        {/* Search Header & Query Form */}
        <section className="pb-4">
          <div className="flex flex-wrap items-baseline justify-between gap-4">
            <h1 className="text-2xl font-medium tracking-tight text-arena-fg md:text-4xl">
              Search
            </h1>
            {data && (
              <span className="arena-mono-axis text-[13px] text-arena-fg-muted transition-opacity duration-[180ms]">
                {data.counts.total}{" "}
                {data.counts.total === 1 ? "result" : "results"}
              </span>
            )}
          </div>

          <form
            onSubmit={handleSubmit}
            className="mt-4 min-[521px]:hidden"
            role="search"
          >
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-0.5 h-4 w-4 -translate-y-1/2 text-arena-fg-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                placeholder="Search users, channels, blocks, or comments..."
                aria-label="Search query"
                className="w-full min-h-[44px] border-b border-arena-border bg-transparent py-2.5 pr-8 pl-7 text-[15px] text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
              />
              {inputValue && (
                <button
                  type="button"
                  onClick={() => {
                    setInputValue("");
                    updateSearchState({ q: "" });
                  }}
                  aria-label="Clear query"
                  className="absolute top-1/2 right-0.5 flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center text-arena-fg-muted hover:text-arena-fg"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </form>

          {/* Filter Controls */}
          <div className="mt-6 grid grid-cols-1 gap-5 min-[521px]:grid-cols-[minmax(140px,220px)_minmax(140px,220px)] min-[521px]:gap-6">
            <ArenaFilterRail<SearchTypeFilter>
              label="Type"
              ariaLabel="Filter by block type"
              value={activeType}
              onChange={(nextType) => updateSearchState({ type: nextType })}
              options={TYPE_OPTIONS.map((option) => ({
                id: option,
                label: option,
                onPrefetch: () => prefetchSearchFilter({ type: option }),
              }))}
            />

            <ArenaFilterRail<SearchOriginFilter>
              label="Origin"
              ariaLabel="Filter by origin"
              value={activeOrigin}
              onChange={(nextOrigin) =>
                updateSearchState({ origin: nextOrigin })
              }
              options={ORIGIN_OPTIONS.map((option) => ({
                id: option.value,
                label: option.label,
                onPrefetch: () =>
                  prefetchSearchFilter({ origin: option.value }),
              }))}
            />
          </div>
        </section>

        {/* Results Region — smooth cross-fade & non-blanking refresh */}
        <SmoothViewStage
          viewKey={`${activeType}:${activeOrigin}`}
          dimmed={isRefreshing}
        >
          {loading && !data ? (
            <p className="py-16 text-center text-sm text-arena-fg-muted">
              Searching loc.al...
            </p>
          ) : dbUnavailable || error ? (
            <div className="mx-auto my-12 max-w-lg rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-8">
              <h2 className="text-lg font-medium text-arena-fg">
                {dbUnavailable
                  ? "PostgreSQL not connected"
                  : "Search unavailable"}
              </h2>
              <p className="mt-2 text-sm text-arena-fg-secondary">{error}</p>
              <button
                type="button"
                onClick={triggerReload}
                className="mt-5 inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3.5 text-[13px] font-medium text-arena-bg"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
            </div>
          ) : !data || data.counts.total === 0 ? (
            <div className="my-12 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-12 text-center">
              <p className="text-sm font-medium text-arena-fg">
                No matching results found
              </p>
              <p className="mt-1.5 text-[13px] text-arena-fg-muted">
                {activeQuery
                  ? `No users, channels, blocks, or comments matched "${activeQuery}".`
                  : "Try entering a keyword or clearing active filters."}
              </p>
              {data?.remoteUsersRestricted && activeQuery && (
                <p className="mt-2 text-xs text-arena-fg-subtle">
                  Live Are.na directory search requires Are.na Premium — enter an exact Are.na @handle to look up any profile directly.
                </p>
              )}
              {(activeQuery ||
                activeType !== "All" ||
                activeOrigin !== "All") && (
                <button
                  type="button"
                  onClick={() => {
                    setInputValue("");
                    updateSearchState({ q: "", type: "All", origin: "All" });
                  }}
                  className="mt-4 cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 py-1.5 text-[13px] font-medium text-arena-fg hover:border-arena-border-strong"
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-12 pt-8">
              {/* Users Group */}
              {(data.users?.length ?? 0) > 0 && (
                <section aria-label="Matching users">
                  <div className="mb-4 flex items-baseline justify-between border-b border-arena-border pb-2">
                    <h2 className="text-sm font-medium text-arena-fg">Users</h2>
                    <span className="arena-mono-axis text-xs text-arena-fg-muted">
                      {data.counts.users > data.users.length
                        ? `${data.users.length} of ${data.counts.users}`
                        : data.counts.users}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-4 min-[521px]:grid-cols-2 lg:grid-cols-3">
                    {data.users.map((u) => {
                      const avatar =
                        toMediaUrl(u.avatarPath) || u.avatarUrl || null;
                      const displayName = u.fullName || u.username;
                      const initials = displayName
                        .trim()
                        .slice(0, 2)
                        .toUpperCase();
                      const metaParts: string[] = [];
                      if (typeof u.channelCount === "number") {
                        metaParts.push(
                          `${u.channelCount} ${u.channelCount === 1 ? "channel" : "channels"}`
                        );
                      }
                      if (
                        typeof u.blockCount === "number" &&
                        u.source === "local"
                      ) {
                        metaParts.push(
                          `${u.blockCount} ${u.blockCount === 1 ? "block" : "blocks"}`
                        );
                      }
                      if (typeof u.followerCount === "number") {
                        metaParts.push(
                          `${u.followerCount} ${u.followerCount === 1 ? "follower" : "followers"}`
                        );
                      }

                      return (
                        <Link
                          key={u.id}
                          href={`/${encodeURIComponent(u.username)}`}
                          className="group flex flex-col justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-4 transition-colors duration-[180ms] hover:border-arena-border-strong"
                        >
                          <div className="flex items-start gap-3">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-arena-border bg-arena-surface text-[13px] font-medium text-arena-fg-muted">
                              {avatar ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={avatar}
                                  alt=""
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                initials
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[15px] font-medium text-arena-fg">
                                  {displayName}
                                </span>
                                {(u.source === "arena_remote" ||
                                  u.arenaUserId != null) && (
                                  <ArenaOriginMark />
                                )}
                              </div>
                              <p className="arena-mono-axis truncate text-[13px] text-arena-fg-muted">
                                @{u.username}
                              </p>
                              {u.bio && (
                                <p className="mt-1.5 line-clamp-2 text-[13px] leading-relaxed text-arena-fg-secondary">
                                  {u.bio}
                                </p>
                              )}
                            </div>
                          </div>

                          {metaParts.length > 0 && (
                            <div className="arena-mono-axis flex flex-wrap items-center gap-x-2 text-xs text-arena-fg-muted">
                              <span>{metaParts.join(" · ")}</span>
                            </div>
                          )}
                        </Link>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Channels Group */}
              {data.channels.length > 0 && (
                <section aria-label="Matching channels">
                  <div className="mb-4 flex items-baseline justify-between border-b border-arena-border pb-2">
                    <h2 className="text-sm font-medium text-arena-fg">
                      Channels
                    </h2>
                    <span className="arena-mono-axis text-xs text-arena-fg-muted">
                      {data.counts.channels > data.channels.length
                        ? `${data.channels.length} of ${data.counts.channels}`
                        : data.counts.channels}
                    </span>
                  </div>

                  <div className="arena-block-grid">
                    {data.channels.map((ch) => {
                      const channelHref = `/${encodeURIComponent(ch.ownerUsername)}/${encodeURIComponent(ch.slug)}`;
                      const isMirrored = Boolean(
                        ch.arenaChannelId && ch.bridgeSyncMode !== "none"
                      );
                      return (
                        <div
                          key={ch.id}
                          className="arena-block-cell flex min-w-0 flex-col"
                        >
                          <ArenaChannelTile
                            title={ch.title}
                            ownerLabel={ch.ownerUsername}
                            blockCount={ch.blockCount}
                            visibility={ch.visibility}
                            subtitle={
                              ch.arenaChannelId
                                ? "Are.na"
                                : ch.descriptionMd || undefined
                            }
                            href={channelHref}
                          />
                          {isMirrored && (
                            <div className="mt-2 flex items-center justify-center px-1">
                              <MirroredStatusBadge
                                mode={ch.bridgeSyncMode}
                                href={channelHref}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Blocks Group */}
              {data.blocks.length > 0 && (
                <section aria-label="Matching blocks">
                  <div className="mb-4 flex items-baseline justify-between border-b border-arena-border pb-2">
                    <h2 className="text-sm font-medium text-arena-fg">
                      Blocks
                    </h2>
                    <span className="arena-mono-axis text-xs text-arena-fg-muted">
                      {data.counts.blocks > data.blocks.length
                        ? `${data.blocks.length} of ${data.counts.blocks}`
                        : data.counts.blocks}
                    </span>
                  </div>

                  <div className="arena-block-grid">
                    {visibleSearchBlocks.map((block) => (
                      <BlockCard
                        key={block.id}
                        block={block}
                        onOpen={handleOpenSearchBlock}
                        onNavigateChannel={handleNavigateChannel}
                        onConnectionsChanged={triggerReload}
                      />
                    ))}
                  </div>

                  {searchBlocksBatch.hasMore && (
                    <InfiniteScrollSentinel
                      className="mt-6"
                      onIntersect={searchBlocksBatch.loadMore}
                      triggerKey={searchBlocksBatch.visibleCount}
                    />
                  )}
                </section>
              )}

              {/* Comments Group */}
              {data.comments.length > 0 && (
                <section aria-label="Matching comments">
                  <div className="mb-4 flex items-baseline justify-between border-b border-arena-border pb-2">
                    <h2 className="text-sm font-medium text-arena-fg">
                      Comments
                    </h2>
                    <span className="arena-mono-axis text-xs text-arena-fg-muted">
                      {data.counts.comments > data.comments.length
                        ? `${data.comments.length} of ${data.counts.comments}`
                        : data.counts.comments}
                    </span>
                  </div>

                  <div className="divide-y divide-arena-border border-b border-arena-border">
                    {data.comments.map((comment) => (
                      <button
                        key={comment.id}
                        type="button"
                        onClick={() =>
                          openBlockModal(
                            comment.blockId,
                            [comment.blockId],
                            triggerReload
                          )
                        }
                        className="flex w-full cursor-pointer items-start justify-between gap-4 px-1 py-3.5 text-left transition-colors hover:bg-arena-surface/50"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-arena-fg-muted">
                            <MessageSquare
                              className="h-3 w-3 shrink-0"
                              aria-hidden="true"
                            />
                            <span className="font-medium text-arena-fg">
                              @{comment.authorUsername}
                            </span>
                            <span>on</span>
                            <span className="truncate font-medium text-arena-fg-secondary">
                              {comment.blockTitle ||
                                `Untitled ${comment.blockType}`}
                            </span>
                            <span>· {comment.blockType}</span>
                            {comment.blockOrigin === "arena_bridged" && (
                              <ArenaOriginMark />
                            )}
                          </div>
                          <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-arena-fg-secondary">
                            {comment.bodyMd}
                          </p>
                        </div>

                        <span className="arena-mono-axis shrink-0 text-xs text-arena-fg-subtle">
                          {formatStableDate(comment.createdAt)}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </SmoothViewStage>
      </main>
    </div>
  );
}
