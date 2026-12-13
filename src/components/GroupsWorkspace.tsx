"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ExternalLink, RefreshCw, Search } from "lucide-react";
import { ArenaIcon } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { TopBar } from "@/components/TopBar";
import type { ArenaGroupsListResponse, ArenaGroupSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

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
  const [loadingMore, setLoadingMore] = useState(false);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [slugLookup, setSlugLookup] = useState("");

  const requestKey = `${authenticated}|${reloadTick}`;
  const loading = authLoading || loadedKey !== requestKey;

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    const currentKey = `${authenticated}|${reloadTick}`;

    fetch("/api/arena/groups?page=1&per=24", {
      cache: "no-store",
    })
      .then(async (res) => {
        const data = (await res.json()) as ArenaGroupsListResponse & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error ?? "Unable to load Are.na groups.");
          return;
        }
        setError(null);
        setConnected(Boolean(data.connected));
        setArenaUsername(data.arenaUsername ?? null);
        setNotice(data.notice ?? null);
        setPage(data.meta?.page ?? 1);
        setHasMore(Boolean(data.meta?.hasMorePages));
        setGroups(data.groups ?? []);
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to reach /api/arena/groups.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedKey(currentKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [authLoading, authenticated, reloadTick]);

  const handleLoadMore = async () => {
    if (loading || loadingMore || !hasMore) return;
    setLoadingMore(true);
    setError(null);
    const targetPage = page + 1;
    try {
      const res = await fetch(`/api/arena/groups?page=${targetPage}&per=24`, {
        cache: "no-store",
      });
      const data = (await res.json()) as ArenaGroupsListResponse & {
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Unable to load Are.na groups.");
        return;
      }
      setConnected(Boolean(data.connected));
      setArenaUsername(data.arenaUsername ?? null);
      setNotice(data.notice ?? null);
      setPage(data.meta?.page ?? targetPage);
      setHasMore(Boolean(data.meta?.hasMorePages));
      setGroups((prev) => {
        const seen = new Set(prev.map((g) => g.id));
        const merged = [...prev];
        for (const item of data.groups ?? []) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
    } catch {
      setError("Unable to reach /api/arena/groups.");
    } finally {
      setLoadingMore(false);
    }
  };

  const handleOpenGroupSlug = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = slugLookup
      .trim()
      .replace(/^https?:\/\/(www\.)?are\.na\/group\//i, "")
      .replace(/^\/+|\/+$/g, "");
    if (!cleaned) return;
    router.push(`/groups/${encodeURIComponent(cleaned)}`);
  };

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <TopBar />

      <main className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 sm:py-10">
        <header className="flex flex-col justify-between gap-4 border-b border-arena-border pb-6 md:flex-row md:items-end">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 text-xs text-arena-fg-muted">
              <ArenaIcon name="Team" size={13} />
              <span>Are.na Groups</span>
            </div>
            <h1 className="text-2xl font-medium tracking-tight text-arena-fg md:text-3xl">
              Groups
            </h1>
            <p className="arena-wrap-anywhere text-xs text-arena-fg-muted">
              Browse shared Are.na groups, inspect channels &amp; members,
              mirror group channels locally, and manage invite links.
              {arenaUsername && (
                <>
                  {" "}
                  · Connected as{" "}
                  <span className="arena-mono-axis text-arena-fg">
                    @{arenaUsername}
                  </span>
                </>
              )}
            </p>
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
                  className="w-48 rounded-[3px] border border-arena-border bg-arena-surface py-1.5 pr-2.5 pl-8 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none sm:w-56"
                />
              </div>
              <button
                type="submit"
                className="cursor-pointer whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
              >
                Open
              </button>
            </form>

            {connected && (
              <button
                type="button"
                disabled={loading}
                onClick={() => setReloadTick((t) => t + 1)}
                className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
              >
                <RefreshCw
                  className={cn("h-3.5 w-3.5", loading && "animate-spin")}
                  aria-hidden="true"
                />
                <span>Refresh</span>
              </button>
            )}
          </div>
        </header>

        {error && (
          <div className="mt-6 rounded-[3px] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg">
            {error}
          </div>
        )}

        {loading && groups.length === 0 ? (
          <p className="py-16 text-center text-sm text-arena-fg-muted">
            Loading Are.na groups...
          </p>
        ) : !connected ? (
          <section className="mx-auto my-12 max-w-lg rounded-[3px] border border-arena-border bg-arena-surface p-6 text-center sm:p-8">
            <h2 className="text-base font-medium text-arena-fg">
              Connect Are.na to list your groups
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-arena-fg-muted">
              {notice ??
                "Sign in and connect your Are.na token to automatically load all groups you belong to — or enter any public group slug above."}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <Link
                href={authenticated ? "/setup?step=2" : "/login"}
                className="inline-flex items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
              >
                <span>
                  {authenticated ? "Connect Are.na Account" : "Sign in"}
                </span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
              <Link
                href="/bridge"
                className="inline-flex items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
              >
                <span>Open Bridge</span>
              </Link>
            </div>
          </section>
        ) : groups.length === 0 ? (
          <section className="my-12 rounded-[3px] border border-arena-border bg-arena-surface px-6 py-12 text-center">
            <p className="text-sm font-medium text-arena-fg">
              No Are.na groups found
            </p>
            <p className="mt-1.5 text-xs text-arena-fg-muted">
              Groups you create or join on Are.na appear here automatically. You
              can also enter any group slug in the field above.
            </p>
          </section>
        ) : (
          <div className="space-y-6 pt-8">
            <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
              {groups.map((group) => (
                <article
                  key={group.id}
                  className="flex min-w-0 flex-col justify-between rounded-[3px] border border-arena-border bg-arena-bg p-5 transition-colors hover:border-arena-border-strong hover:bg-arena-surface/60"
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

            {hasMore && (
              <div className="text-center">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleLoadMore()}
                  className="cursor-pointer rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                >
                  {loading ? "Loading..." : "Load more groups"}
                </button>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
