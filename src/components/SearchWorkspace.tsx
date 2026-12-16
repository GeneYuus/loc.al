"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { MessageSquare, RefreshCw, Search, X } from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { BlockCard } from "@/components/BlockCard";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { useChromeSearchBinding } from "@/components/AppChrome";
import { PaginationBar } from "@/components/PaginationBar";
import { seedBlockPreviews } from "@/lib/block-cache";
import {
  buildUrlWithParams,
  DEFAULT_GRID_PAGE_SIZE,
  paginateItems,
  parsePageParam,
} from "@/lib/pagination";
import { safeReadJson } from "@/lib/route-cache";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  BlockSummary,
  SearchOriginFilter,
  SearchResponse,
  SearchTypeFilter,
} from "@/lib/types";
import { cn } from "@/lib/utils";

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
  const urlPage = parsePageParam(searchParams.get("page"));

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
      page?: number;
    }) => {
      const nextQ = next.q !== undefined ? next.q : urlQuery;
      const nextType = next.type !== undefined ? next.type : urlType;
      const nextOrigin = next.origin !== undefined ? next.origin : urlOrigin;
      const nextPage = next.page !== undefined ? next.page : 1;

      return buildUrlWithParams("/search", {
        q: nextQ.trim() || undefined,
        type: nextType !== "All" ? nextType : undefined,
        origin: nextOrigin !== "All" ? nextOrigin : undefined,
        page: nextPage > 1 ? String(nextPage) : undefined,
      });
    },
    [urlOrigin, urlQuery, urlType]
  );

  const updateUrl = useCallback(
    (next: {
      q?: string;
      type?: SearchTypeFilter;
      origin?: SearchOriginFilter;
      page?: number;
    }) => {
      router.push(buildSearchHref(next), { scroll: false });
    },
    [buildSearchHref, router]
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

  const paginatedSearchBlocks = useMemo(
    () => paginateItems(data?.blocks ?? [], urlPage, DEFAULT_GRID_PAGE_SIZE),
    [data?.blocks, urlPage]
  );

  const searchPageBlockIds = useMemo(
    () => paginatedSearchBlocks.items.map((b) => b.id),
    [paginatedSearchBlocks.items]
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
      <main className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 sm:py-10">
        {/* Search Header & Query Form */}
        <section className="border-b border-arena-border pb-8">
          <div className="flex flex-wrap items-baseline justify-between gap-4">
            <div>
              <h1 className="text-2xl font-medium tracking-tight text-arena-fg md:text-3xl">
                Search
              </h1>
              <p className="mt-1 text-xs text-arena-fg-muted">
                Unified full-text and fuzzy search across local and Are.na
                bridged channels, blocks, and comments.
              </p>
            </div>
            {data && !loading && (
              <span className="arena-mono-axis text-xs text-arena-fg-muted">
                {data.counts.total}{" "}
                {data.counts.total === 1 ? "result" : "results"}
                {data.trigramEnabled ? " · FTS + trigram" : " · FTS"}
              </span>
            )}
          </div>

          <form
            onSubmit={handleSubmit}
            className="mt-5 flex flex-wrap items-center gap-2.5"
            role="search"
          >
            <div className="relative min-w-[260px] flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-arena-fg-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                placeholder="Search titles, notes, URLs, channels, or comments..."
                aria-label="Search query"
                className="w-full rounded-[3px] border border-arena-border bg-arena-surface py-2.5 pr-9 pl-10 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
              />
              {inputValue && (
                <button
                  type="button"
                  onClick={() => {
                    setInputValue("");
                    updateUrl({ q: "" });
                  }}
                  aria-label="Clear query"
                  className="absolute top-1/2 right-3 -translate-y-1/2 cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>

            <button
              type="submit"
              className="cursor-pointer rounded-[3px] border border-arena-fg bg-arena-fg px-5 py-2.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90"
            >
              Search
            </button>
          </form>

          {/* Filter Controls */}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
            <div
              role="group"
              aria-label="Filter by block type"
              className="flex flex-wrap items-center gap-1.5"
            >
              <span className="mr-1 text-[11px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                Type
              </span>
              {TYPE_OPTIONS.map((option) => {
                const active = urlType === option;
                return (
                  <button
                    key={option}
                    type="button"
                    onClick={() => updateUrl({ type: option })}
                    className={cn(
                      "cursor-pointer rounded-[3px] border px-2.5 py-1 text-xs font-medium transition-colors",
                      active
                        ? "border-arena-fg bg-arena-fg text-arena-bg"
                        : "border-arena-border bg-arena-bg text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                    )}
                  >
                    {option}
                  </button>
                );
              })}
            </div>

            <div
              role="group"
              aria-label="Filter by origin"
              className="flex flex-wrap items-center gap-1.5"
            >
              <span className="mr-1 text-[11px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                Origin
              </span>
              {ORIGIN_OPTIONS.map((option) => {
                const active = urlOrigin === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => updateUrl({ origin: option.value })}
                    className={cn(
                      "cursor-pointer rounded-[3px] border px-2.5 py-1 text-xs font-medium transition-colors",
                      active
                        ? "border-arena-fg bg-arena-fg text-arena-bg"
                        : "border-arena-border bg-arena-bg text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Results Region */}
        {loading ? (
          <p className="py-16 text-center text-sm text-arena-fg-muted">
            Searching loc.al...
          </p>
        ) : dbUnavailable || error ? (
          <div className="mx-auto my-12 max-w-lg rounded-[3px] border border-arena-border bg-arena-surface p-8">
            <h2 className="text-lg font-medium text-arena-fg">
              {dbUnavailable
                ? "PostgreSQL not connected"
                : "Search unavailable"}
            </h2>
            <p className="mt-2 text-sm text-arena-fg-secondary">{error}</p>
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="mt-5 inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry</span>
            </button>
          </div>
        ) : !data || data.counts.total === 0 ? (
          <div className="my-12 rounded-[3px] border border-arena-border bg-arena-surface p-12 text-center">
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
                className="mt-4 cursor-pointer rounded-[3px] border border-arena-border bg-arena-bg px-3.5 py-1.5 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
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

                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {data.channels.map((ch) => (
                    <Link
                      key={ch.id}
                      href={`/${encodeURIComponent(ch.ownerUsername)}/${encodeURIComponent(ch.slug)}`}
                      className="group flex flex-col justify-between rounded-[3px] border border-arena-border bg-arena-surface p-5 transition-colors hover:border-arena-border-strong"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-arena-fg-muted">
                          <span className="inline-flex items-center gap-1.5">
                            <span className={VISIBILITY_TEXT[ch.visibility]}>
                              <ArenaIcon
                                name={VISIBILITY_ICON[ch.visibility]}
                                size={11}
                              />
                            </span>
                            <span className="capitalize">{ch.visibility}</span>
                          </span>
                          {ch.arenaChannelId && (
                            <span className="font-medium text-arena-fg">
                              ↗ Are.na
                            </span>
                          )}
                        </div>
                        <h3
                          className={cn(
                            "mt-2 text-base font-medium tracking-tight group-hover:underline",
                            VISIBILITY_TEXT[ch.visibility]
                          )}
                        >
                          {ch.title}
                        </h3>
                        {ch.descriptionMd && (
                          <p className="mt-1.5 line-clamp-2 text-xs text-arena-fg-secondary">
                            {ch.descriptionMd}
                          </p>
                        )}
                      </div>

                      <div className="mt-4 flex items-center justify-between border-t border-arena-border pt-3 text-[11px] text-arena-fg-muted">
                        <span>@{ch.ownerUsername}</span>
                        <span className="arena-mono-axis">
                          {ch.blockCount}{" "}
                          {ch.blockCount === 1 ? "block" : "blocks"}
                        </span>
                      </div>
                    </Link>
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
                  {paginatedSearchBlocks.items.map((block) => (
                    <BlockCard
                      key={block.id}
                      block={block}
                      onOpen={handleOpenSearchBlock}
                      onConnectionsChanged={triggerReload}
                    />
                  ))}
                </div>

                {paginatedSearchBlocks.totalPages > 1 && (
                  <PaginationBar
                    page={paginatedSearchBlocks.page}
                    totalPages={paginatedSearchBlocks.totalPages}
                    totalItems={paginatedSearchBlocks.totalItems}
                    itemLabel="blocks"
                    onPageChange={(nextPage) =>
                      updateUrl({ page: nextPage })
                    }
                    getPageHref={(page) => buildSearchHref({ page })}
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

                <div className="divide-y divide-arena-border rounded-[3px] border border-arena-border bg-arena-bg">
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
                      className="flex w-full cursor-pointer items-start justify-between gap-4 px-4 py-3.5 text-left transition-colors hover:bg-arena-surface"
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
                            <span className="font-medium text-arena-fg">
                              ↗ Are.na
                            </span>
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
