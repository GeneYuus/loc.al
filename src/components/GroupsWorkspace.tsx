"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ExternalLink, RefreshCw, Search } from "lucide-react";
import { ArenaIcon } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { safeReadJson } from "@/lib/route-cache";
import type { ArenaGroupsListResponse, ArenaGroupSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 24;

function appendUniqueGroups(
  prev: ArenaGroupSummary[],
  incoming: ArenaGroupSummary[]
): ArenaGroupSummary[] {
  if (incoming.length === 0) return prev;
  const seen = new Set(prev.map((g) => g.id));
  const additions = incoming.filter((g) => !seen.has(g.id));
  return additions.length > 0 ? [...prev, ...additions] : prev;
}

export function GroupsWorkspace() {
  const router = useRouter();
  const { authenticated, loading: authLoading } = useAuth();

  const [groups, setGroups] = useState<ArenaGroupSummary[]>([]);
  const [connected, setConnected] = useState(false);
  const [arenaUsername, setArenaUsername] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [loadedPage, setLoadedPage] = useState(1);
  const [hasMoreRemote, setHasMoreRemote] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [slugLookup, setSlugLookup] = useState("");

  const requestKey = `${authenticated}|${reloadTick}`;
  const loading = authLoading || loadedKey !== requestKey;

  const activeKeyRef = useRef(requestKey);
  const loadingMoreRef = useRef(false);
  const moreControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeKeyRef.current = requestKey;
  }, [requestKey]);

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    const controller = new AbortController();
    moreControllerRef.current?.abort();
    moreControllerRef.current = null;
    loadingMoreRef.current = false;

    const currentKey = requestKey;

    fetch(`/api/arena/groups?page=1&per=${PAGE_SIZE}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = await safeReadJson<
          ArenaGroupsListResponse & {
            error?: string;
          }
        >(res);
        if (cancelled) return;
        if (!res.ok || !data) {
          setError(data?.error ?? "Unable to load Are.na groups.");
          setHasMoreRemote(false);
          return;
        }
        setError(null);
        setConnected(Boolean(data.connected));
        setArenaUsername(data.arenaUsername ?? null);
        setNotice(data.notice ?? null);
        const list = data.groups ?? [];
        setGroups(list);
        setLoadedPage(1);
        setHasMoreRemote(Boolean(data.meta?.hasMorePages) && list.length > 0);
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          setError("Unable to reach /api/arena/groups.");
          setHasMoreRemote(false);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingMore(false);
          setLoadedKey(currentKey);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [authLoading, requestKey]);

  const groupsBatch = useInfiniteScrollBatch(
    groups.length,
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
      const res = await fetch(
        `/api/arena/groups?page=${nextPage}&per=${PAGE_SIZE}`,
        {
          cache: "no-store",
          signal: controller.signal,
        }
      );
      const data = await safeReadJson<
        ArenaGroupsListResponse & {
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
      const list = data.groups ?? [];
      setGroups((prev) => appendUniqueGroups(prev, list));
      setLoadedPage(nextPage);
      setHasMoreRemote(Boolean(data.meta?.hasMorePages) && list.length > 0);
      if (list.length > 0) {
        groupsBatch.loadMore();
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
  }, [groupsBatch, hasMoreRemote, loadedPage, loading, requestKey]);

  const handleLoadMore = useCallback(() => {
    if (groupsBatch.hasMore) {
      groupsBatch.loadMore();
      return;
    }
    if (hasMoreRemote && !loadingMoreRef.current) {
      void loadNextPage();
    }
  }, [groupsBatch, hasMoreRemote, loadNextPage]);

  const handleOpenGroupSlug = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = slugLookup
      .trim()
      .replace(/^https?:\/\/(www\.)?are\.na\/group\//i, "")
      .replace(/^\/+|\/+$/g, "");
    if (!cleaned) return;
    router.push(`/groups/${encodeURIComponent(cleaned)}`);
  };

  const visibleGroups = groups.slice(0, groupsBatch.visibleCount);

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-page-shell">
        <header className="flex flex-col justify-between gap-4 border-b border-arena-border pb-6 md:flex-row md:items-end">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 text-[13px] text-arena-fg-muted">
              <ArenaIcon name="Team" size={14} />
              <span>Are.na Groups</span>
              {arenaUsername && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="arena-mono-axis text-arena-fg">
                    @{arenaUsername}
                  </span>
                </>
              )}
            </div>
            <h1 className="text-2xl font-medium tracking-tight text-arena-fg md:text-4xl">
              Groups
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <form
              onSubmit={handleOpenGroupSlug}
              className="flex min-w-0 items-center gap-1.5"
            >
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-arena-fg-muted"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={slugLookup}
                  onChange={(e) => setSlugLookup(e.target.value)}
                  placeholder="Open group slug or URL..."
                  aria-label="Open Are.na group by slug or URL"
                  className="h-9 w-48 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface pr-2.5 pl-8 text-[13px] text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none sm:w-56"
                />
              </div>
              <button
                type="submit"
                className="inline-flex h-9 cursor-pointer items-center whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
              >
                Open
              </button>
            </form>

            {connected && (
              <button
                type="button"
                disabled={loading}
                onClick={() => setReloadTick((t) => t + 1)}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
              >
                <RefreshCw
                  className={cn(
                    "h-3.5 w-3.5",
                    loading && "animate-spin motion-reduce:animate-none"
                  )}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </button>
            )}
          </div>
        </header>

        {error && (
          <div className="mt-6 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg">
            {error}
          </div>
        )}

        {loading && groups.length === 0 ? (
          <p className="py-16 text-center text-sm text-arena-fg-muted">
            Loading Are.na groups...
          </p>
        ) : !connected ? (
          <section className="mx-auto my-12 max-w-lg rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-6 text-center sm:p-8">
            <h2 className="text-base font-medium text-arena-fg">
              Connect Are.na to list groups
            </h2>
            {notice && (
              <p className="mt-2 text-xs text-arena-fg-muted">{notice}</p>
            )}
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <Link
                href={authenticated ? "/setup?step=2" : "/login"}
                className="inline-flex items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
              >
                <span>
                  {authenticated ? "Connect Are.na" : "Sign in"}
                </span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
              <Link
                href="/bridge"
                className="inline-flex items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
              >
                <span>Open Bridge</span>
              </Link>
            </div>
          </section>
        ) : groups.length === 0 ? (
          <section className="my-12 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-6 py-10 text-center">
            <p className="text-sm font-medium text-arena-fg">
              No Are.na groups found.
            </p>
          </section>
        ) : (
          <div className="space-y-6 pt-8">
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {visibleGroups.map((group) => (
                <article
                  key={group.id}
                  className="flex min-w-0 flex-col justify-between rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-5 transition-colors hover:border-arena-border-strong hover:bg-arena-surface/60"
                >
                  <div className="min-w-0 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-xs font-medium text-arena-fg-muted">
                          {group.avatarUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={group.avatarUrl}
                              alt={group.name}
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            group.initials
                          )}
                        </div>
                        <div className="min-w-0">
                          <Link
                            href={`/groups/${encodeURIComponent(group.slug)}`}
                            className="block truncate text-base font-medium text-arena-fg hover:underline"
                          >
                            {group.name}
                          </Link>
                          <p className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                            by @{group.ownerSlug}
                          </p>
                        </div>
                      </div>
                      <a
                        href={group.arenaUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Open ${group.name} on Are.na`}
                        className="shrink-0 rounded-[2px] p-1 text-arena-fg-muted hover:text-arena-fg"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                    </div>

                    {group.descriptionMd && (
                      <p className="arena-wrap-anywhere line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-arena-fg-secondary">
                        {group.descriptionMd}
                      </p>
                    )}
                  </div>

                  <div className="mt-5 flex items-center justify-between gap-3 border-t border-arena-border pt-3 text-xs text-arena-fg-muted">
                    <span className="arena-mono-axis">
                      {group.channelCount}{" "}
                      {group.channelCount === 1 ? "channel" : "channels"} ·{" "}
                      {group.memberCount}{" "}
                      {group.memberCount === 1 ? "member" : "members"}
                    </span>
                    <Link
                      href={`/groups/${encodeURIComponent(group.slug)}`}
                      className="inline-flex shrink-0 items-center gap-1 font-medium text-arena-fg hover:underline"
                    >
                      <span>Open</span>
                      <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  </div>
                </article>
              ))}
            </div>

            {(groupsBatch.hasMore || hasMoreRemote) && (
              <InfiniteScrollSentinel
                onIntersect={handleLoadMore}
                disabled={loading || loadingMore}
                triggerKey={`${groupsBatch.visibleCount}|${groups.length}|${loadedPage}`}
              />
            )}

            {loadingMore && (
              <p className="py-4 text-center text-xs text-arena-fg-muted">
                Loading more…
              </p>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
