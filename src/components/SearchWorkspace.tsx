"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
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
import { useChromeSearchBinding } from "@/components/AppChrome";
import { seedBlockPreviews } from "@/lib/block-cache";
import {
  buildUrlWithParams,
  DEFAULT_GRID_PAGE_SIZE,
} from "@/lib/pagination";
import { safeReadJson } from "@/lib/route-cache";
import type {
  BlockSummary,
  SearchOriginFilter,
  SearchResponse,
  SearchTypeFilter,
} from "@/lib/types";
import { subscribeVaultMutation } from "@/lib/vault-events";

const TYPE_OPTIONS: readonly SearchTypeFilter[] = [
  "All",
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

export function SearchWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();

  const urlQuery = searchParams.get("q") ?? "";
  const urlType = normalizeType(searchParams.get("type"));
  const urlOrigin = normalizeOrigin(searchParams.get("origin"));

  const [draftInput, setDraftInput] = useState<{
    baseUrlQuery: string;
    value: string;
  } | null>(null);
  const inputValue =
    draftInput && draftInput.baseUrlQuery === urlQuery
      ? draftInput.value
      : urlQuery;
  const setInputValue = useCallback(
    (nextValue: string) => {
      setDraftInput({ baseUrlQuery: urlQuery, value: nextValue });
    },
    [urlQuery]
  );

  const [data, setData] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const requestKey = `${urlQuery}|${urlType}|${urlOrigin}|${reloadTick}`;
  const loading = loadedKey !== requestKey;

  const buildSearchHref = useCallback(
    (next: {
      q?: string;
      type?: SearchTypeFilter;
      origin?: SearchOriginFilter;
    }) => {
      const nextQ = next.q !== undefined ? next.q : urlQuery;
      const nextType = next.type !== undefined ? next.type : urlType;
      const nextOrigin = next.origin !== undefined ? next.origin : urlOrigin;

      return buildUrlWithParams("/search", {
        q: nextQ.trim() || undefined,
        type: nextType !== "All" ? nextType : undefined,
        origin: nextOrigin !== "All" ? nextOrigin : undefined,
      });
    },
    [urlOrigin, urlQuery, urlType]
  );

  const updateUrl = useCallback(
    (next: {
      q?: string;
      type?: SearchTypeFilter;
      origin?: SearchOriginFilter;
    }) => {
      router.push(buildSearchHref(next), { scroll: false });
    },
    [buildSearchHref, router]
  );

  const handleNavigateChannel = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router]
  );

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (urlQuery.trim()) params.set("q", urlQuery.trim());
    if (urlType !== "All") params.set("type", urlType);
    if (urlOrigin !== "All") params.set("origin", urlOrigin);

    fetch(`/api/search?${params.toString()}`, { cache: "no-store" })
      .then(async (res) => {
        const json = await safeReadJson<
          SearchResponse & {
            error?: string;
            dbUnavailable?: boolean;
          }
        >(res);
        if (cancelled) return;

        if (res.status === 503 || json?.dbUnavailable) {
          setDbUnavailable(true);
          setError(
            json?.error ??
              "PostgreSQL 17 is not connected. Start PostgreSQL to run full-text search."
          );
          setData(null);
          return;
        }

        if (!res.ok || !json.counts) {
          setDbUnavailable(false);
          setError(json.error ?? "Search request failed.");
          setData(null);
          return;
        }

        const typedSearch = json as SearchResponse;
        setDbUnavailable(false);
        setError(null);
        setData(typedSearch);
        if (typedSearch.blocks?.length) {
          seedBlockPreviews(typedSearch.blocks);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to reach /api/search.");
          setData(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedKey(requestKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [requestKey, urlOrigin, urlQuery, urlType]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    updateUrl({ q: inputValue });
  };

  const triggerReload = useCallback(() => {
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
            {data && !loading && (
              <span className="arena-mono-axis text-[13px] text-arena-fg-muted">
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
                placeholder="Search titles, notes, URLs, channels, or comments..."
                aria-label="Search query"
                className="w-full min-h-[44px] border-b border-arena-border bg-transparent py-2.5 pr-8 pl-7 text-[15px] text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
              />
              {inputValue && (
                <button
                  type="button"
                  onClick={() => {
                    setInputValue("");
                    updateUrl({ q: "" });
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
              value={urlType}
              onChange={(nextType) => updateUrl({ type: nextType })}
              options={TYPE_OPTIONS.map((option) => ({
                id: option,
                label: option,
              }))}
            />

            <ArenaFilterRail<SearchOriginFilter>
              label="Origin"
              ariaLabel="Filter by origin"
              value={urlOrigin}
              onChange={(nextOrigin) => updateUrl({ origin: nextOrigin })}
              options={ORIGIN_OPTIONS.map((option) => ({
                id: option.value,
                label: option.label,
              }))}
            />
          </div>
        </section>

        {/* Results Region */}
        {loading ? (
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
              onClick={() => setReloadTick((t) => t + 1)}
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
            <p className="mt-1.5 text-xs text-arena-fg-muted">
              {urlQuery
                ? `No channels, blocks, or comments matched "${urlQuery}".`
                : "Try entering a keyword or clearing active filters."}
            </p>
            {(urlQuery || urlType !== "All" || urlOrigin !== "All") && (
              <button
                type="button"
                onClick={() => {
                  setInputValue("");
                  updateUrl({ q: "", type: "All", origin: "All" });
                }}
                className="mt-4 cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 py-1.5 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-12 pt-8">
            {/* Channels Group */}
            {data.channels.length > 0 && (
              <section aria-label="Matching channels">
                <div className="mb-4 flex items-baseline justify-between border-b border-arena-border pb-2">
                  <h2 className="text-sm font-medium text-arena-fg">
                    Channels
                  </h2>
                  <span className="arena-mono-axis text-xs text-arena-fg-muted">
                    {data.channels.length}
                  </span>
                </div>

                <div className="arena-block-grid">
                  {data.channels.map((ch) => (
                    <div key={ch.id} className="arena-block-cell">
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
                        href={`/${encodeURIComponent(ch.ownerUsername)}/${encodeURIComponent(ch.slug)}`}
                      />
                    </div>
                  ))}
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
                    {data.blocks.length}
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
                    {data.comments.length}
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
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-arena-fg-muted">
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

                      <span className="arena-mono-axis shrink-0 text-[11px] text-arena-fg-subtle">
                        {new Date(comment.createdAt).toLocaleDateString()}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
