"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowRight,
  Download,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { TopBar } from "@/components/TopBar";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaFollowingResponse,
  ArenaGroupSummary,
  ArenaRemoteUserProfile,
  BridgeJobStatus,
  BridgeRemoteChannelPreview,
} from "@/lib/types";
import { cn } from "@/lib/utils";

type FollowingFilter = "all" | "User" | "Channel" | "Group";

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

export interface FollowingWorkspaceProps {
  username: string;
}

export function FollowingWorkspace({ username }: FollowingWorkspaceProps) {
  const {
    authenticated,
    user: authUser,
    arenaConnection,
    promptSignIn,
    loading: authLoading,
  } = useAuth();

  const [filter, setFilter] = useState<FollowingFilter>("all");
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const [targetArenaUsername, setTargetArenaUsername] = useState<string | null>(
    null
  );
  const [users, setUsers] = useState<ArenaRemoteUserProfile[]>([]);
  const [channels, setChannels] = useState<BridgeRemoteChannelPreview[]>([]);
  const [groups, setGroups] = useState<ArenaGroupSummary[]>([]);
  const [mirroringSlug, setMirroringSlug] = useState<string | null>(null);

  const arenaConnected = Boolean(arenaConnection?.connected);
  const isOwnLocalProfile = Boolean(
    authenticated &&
      authUser &&
      authUser.username.toLowerCase() === username.toLowerCase()
  );

  const requestKey = `${username}|${filter}|${isOwnLocalProfile}|${arenaConnected}|${reloadTick}`;
  const loading = authLoading || loadedKey !== requestKey;

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    const currentKey = `${username}|${filter}|${isOwnLocalProfile}|${arenaConnected}|${reloadTick}`;

    const params = new URLSearchParams({
      page: "1",
      per: "24",
    });
    if (filter !== "all") {
      params.set("type", filter);
    }
    if (!isOwnLocalProfile || !arenaConnected) {
      params.set("username", username);
    }

    fetch(`/api/arena/following?${params.toString()}`, {
      cache: "no-store",
    })
      .then(async (res) => {
        const data = (await res.json()) as ArenaFollowingResponse & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error ?? "Unable to load Are.na following list.");
          return;
        }
        setError(null);
        setTargetArenaUsername(data.targetArenaUsername ?? null);
        setNotice(data.notice ?? null);
        setPage(data.meta?.page ?? 1);
        setHasMore(Boolean(data.meta?.hasMorePages));
        setUsers(data.users ?? []);
        setChannels(data.channels ?? []);
        setGroups(data.groups ?? []);
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to reach /api/arena/following.");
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
  }, [authLoading, filter, isOwnLocalProfile, arenaConnected, username, reloadTick]);

  const handleLoadMore = async () => {
    if (loading || loadingMore || !hasMore) return;
    setLoadingMore(true);
    setError(null);
    const targetPage = page + 1;
    try {
      const params = new URLSearchParams({
        page: String(targetPage),
        per: "24",
      });
      if (filter !== "all") {
        params.set("type", filter);
      }
      if (!isOwnLocalProfile || !arenaConnected) {
        params.set("username", username);
      }
      const res = await fetch(`/api/arena/following?${params.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json()) as ArenaFollowingResponse & {
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Unable to load Are.na following list.");
        return;
      }
      setTargetArenaUsername(data.targetArenaUsername ?? null);
      setNotice(data.notice ?? null);
      setPage(data.meta?.page ?? targetPage);
      setHasMore(Boolean(data.meta?.hasMorePages));
      setUsers((prev) => {
        const seen = new Set(prev.map((u) => u.arenaUserId));
        return [
          ...prev,
          ...(data.users ?? []).filter((u) => !seen.has(u.arenaUserId)),
        ];
      });
      setChannels((prev) => {
        const seen = new Set(prev.map((c) => c.arenaChannelId));
        return [
          ...prev,
          ...(data.channels ?? []).filter((c) => !seen.has(c.arenaChannelId)),
        ];
      });
      setGroups((prev) => {
        const seen = new Set(prev.map((g) => g.id));
        return [
          ...prev,
          ...(data.groups ?? []).filter((g) => !seen.has(g.id)),
        ];
      });
    } catch {
      setError("Unable to reach /api/arena/following.");
    } finally {
      setLoadingMore(false);
    }
  };

  const handleMirrorChannel = async (channel: BridgeRemoteChannelPreview) => {
    if (!authenticated) {
      promptSignIn("mirror an Are.na channel locally");
      return;
    }
    setMirroringSlug(channel.slug);
    setError(null);
    try {
      const res = await fetch("/api/bridge/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelInput: channel.slug,
          syncMode: "pull_mirror",
        }),
      });
      const json = (await res.json()) as {
        job?: BridgeJobStatus;
        error?: string;
      };
      if (!res.ok) {
        setError(json.error ?? "Failed to queue channel mirror.");
        return;
      }
      setBanner(
        `Queued pull mirror for “${channel.title}”. Assets are being archived locally.`
      );
    } finally {
      setMirroringSlug(null);
    }
  };

  const totalShown = users.length + channels.length + groups.length;

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <TopBar />

      <main className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6 sm:py-10">
        <div className="mb-5">
          <Link
            href={`/${encodeURIComponent(username)}`}
            className="inline-flex items-center gap-1.5 text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to @{username}</span>
          </Link>
        </div>

        <header className="flex flex-col justify-between gap-4 border-b border-arena-border pb-6 md:flex-row md:items-end">
          <div className="min-w-0 space-y-1.5">
            <p className="arena-mono-axis text-xs text-arena-fg-muted">
              @{targetArenaUsername || username}
            </p>
            <h1 className="text-2xl font-medium tracking-tight text-arena-fg md:text-3xl">
              Following
            </h1>
            <p className="arena-wrap-anywhere text-xs text-arena-fg-muted">
              Are.na users, channels, and groups followed by{" "}
              <span className="arena-mono-axis text-arena-fg">
                @{targetArenaUsername || username}
              </span>
              . Mirror any followed channel locally in one click.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div
              role="tablist"
              aria-label="Filter following by type"
              className="inline-flex items-center gap-1 rounded-[3px] border border-arena-border bg-arena-surface p-1"
            >
              {(
                [
                  { id: "all", label: "All" },
                  { id: "User", label: "Users" },
                  { id: "Channel", label: "Channels" },
                  { id: "Group", label: "Groups" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === tab.id}
                  onClick={() => setFilter(tab.id)}
                  className={cn(
                    "cursor-pointer whitespace-nowrap rounded-[2px] px-2.5 py-1 text-xs font-medium transition-colors",
                    filter === tab.id
                      ? "border border-arena-border bg-arena-bg text-arena-fg"
                      : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>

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
          </div>
        </header>

        {banner && (
          <div className="mt-5 flex items-center justify-between gap-3 rounded-[3px] border border-arena-open-border bg-arena-open-bg px-4 py-2.5 text-xs text-arena-open-fg">
            <span className="arena-wrap-anywhere">{banner}</span>
            <Link
              href="/bridge"
              className="shrink-0 font-medium underline underline-offset-2"
            >
              View Bridge
            </Link>
          </div>
        )}

        {error && (
          <div className="mt-5 rounded-[3px] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg">
            {error}
          </div>
        )}

        {notice && !error && (
          <div className="mt-5 rounded-[3px] border border-arena-border bg-arena-surface px-4 py-3 text-xs text-arena-fg-muted">
            {notice}
          </div>
        )}

        {loading && totalShown === 0 ? (
          <p className="py-16 text-center text-sm text-arena-fg-muted">
            Loading following list...
          </p>
        ) : totalShown === 0 ? (
          <div className="my-12 rounded-[3px] border border-arena-border bg-arena-surface px-6 py-12 text-center">
            <p className="text-sm font-medium text-arena-fg">
              Nothing found for this filter
            </p>
            <p className="mt-1.5 text-xs text-arena-fg-muted">
              Connect your Are.na account in Settings or inspect another
              Are.na profile in the Bridge.
            </p>
          </div>
        ) : (
          <div className="space-y-10 pt-8">
            {/* Followed Channels */}
            {channels.length > 0 && (
              <section aria-label="Followed channels" className="space-y-4">
                <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                  Channels ({channels.length})
                </h2>
                <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {channels.map((ch) => (
                    <article
                      key={ch.arenaChannelId}
                      className={cn(
                        "flex min-w-0 flex-col justify-between rounded-[3px] border bg-arena-bg p-5",
                        VISIBILITY_BORDER[ch.visibility]
                      )}
                    >
                      <div className="min-w-0 space-y-2">
                        <div className="flex items-center justify-between gap-2 text-xs text-arena-fg-muted">
                          <span
                            className={cn(
                              "inline-flex items-center gap-1.5 capitalize",
                              VISIBILITY_TEXT[ch.visibility]
                            )}
                          >
                            <ArenaIcon
                              name={VISIBILITY_ICON[ch.visibility]}
                              size={12}
                            />
                            <span>{ch.visibility}</span>
                          </span>
                          <span className="arena-mono-axis shrink-0">
                            {ch.blockCount}{" "}
                            {ch.blockCount === 1 ? "block" : "blocks"}
                          </span>
                        </div>

                        <h3
                          className={cn(
                            "arena-wrap-anywhere text-base font-medium leading-snug",
                            VISIBILITY_TEXT[ch.visibility]
                          )}
                        >
                          {ch.title}
                        </h3>

                        <p className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                          @{ch.ownerSlug}/{ch.slug}
                        </p>

                        {ch.descriptionMd && (
                          <p className="arena-wrap-anywhere line-clamp-2 whitespace-pre-wrap text-xs text-arena-fg-muted">
                            {ch.descriptionMd}
                          </p>
                        )}
                      </div>

                      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-arena-border pt-3">
                        <button
                          type="button"
                          disabled={mirroringSlug === ch.slug}
                          onClick={() => void handleMirrorChannel(ch)}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-2.5 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-50"
                        >
                          <Download className="h-3 w-3" aria-hidden="true" />
                          <span>
                            {mirroringSlug === ch.slug
                              ? "Queuing..."
                              : "Mirror Locally"}
                          </span>
                        </button>
                        <Link
                          href={`/bridge?q=${encodeURIComponent(ch.arenaUrl)}`}
                          className="inline-flex items-center gap-1 rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
                        >
                          <span>Inspect</span>
                        </Link>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {/* Followed Users */}
            {users.length > 0 && (
              <section aria-label="Followed users" className="space-y-4">
                <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                  Users ({users.length})
                </h2>
                <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {users.map((u) => (
                    <article
                      key={u.arenaUserId}
                      className="flex min-w-0 flex-col justify-between rounded-[3px] border border-arena-border bg-arena-bg p-5"
                    >
                      <div className="min-w-0 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-3">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-xs font-medium text-arena-fg-muted">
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
                            <div className="min-w-0">
                              <Link
                                href={`/bridge?q=${encodeURIComponent(`@${u.slug}`)}`}
                                className="block truncate text-sm font-medium text-arena-fg hover:underline"
                              >
                                {u.name}
                              </Link>
                              <p className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                                @{u.slug}
                              </p>
                            </div>
                          </div>

                          <a
                            href={u.arenaUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Open ${u.name} on Are.na`}
                            className="shrink-0 p-1 text-arena-fg-muted hover:text-arena-fg"
                          >
                            <ExternalLink
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                          </a>
                        </div>

                        {u.bioPlain && (
                          <p className="arena-wrap-anywhere line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-arena-fg-secondary">
                            {u.bioPlain}
                          </p>
                        )}
                      </div>

                      <div className="mt-4 flex items-center justify-between gap-2 border-t border-arena-border pt-3 text-xs text-arena-fg-muted">
                        <span className="arena-mono-axis">
                          {u.channelCount} ch · {u.followerCount} followers
                        </span>
                        <Link
                          href={`/bridge?q=${encodeURIComponent(`@${u.slug}`)}`}
                          className="inline-flex shrink-0 items-center gap-1 font-medium text-arena-fg hover:underline"
                        >
                          <span>Inspect</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {/* Followed Groups */}
            {groups.length > 0 && (
              <section aria-label="Followed groups" className="space-y-4">
                <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                  Groups ({groups.length})
                </h2>
                <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {groups.map((g) => (
                    <article
                      key={g.id}
                      className="flex min-w-0 flex-col justify-between rounded-[3px] border border-arena-border bg-arena-bg p-5"
                    >
                      <div className="min-w-0 space-y-2">
                        <div className="flex items-center gap-2 text-xs text-arena-fg-muted">
                          <ArenaIcon name="Team" size={12} />
                          <span className="arena-mono-axis truncate">
                            @{g.ownerSlug}
                          </span>
                        </div>
                        <Link
                          href={`/groups/${encodeURIComponent(g.slug)}`}
                          className="block truncate text-base font-medium text-arena-fg hover:underline"
                        >
                          {g.name}
                        </Link>
                        {g.descriptionMd && (
                          <p className="arena-wrap-anywhere line-clamp-2 whitespace-pre-wrap text-xs text-arena-fg-muted">
                            {g.descriptionMd}
                          </p>
                        )}
                      </div>

                      <div className="mt-4 flex items-center justify-between gap-2 border-t border-arena-border pt-3 text-xs text-arena-fg-muted">
                        <span className="arena-mono-axis">
                          {g.channelCount} ch · {g.memberCount} members
                        </span>
                        <Link
                          href={`/groups/${encodeURIComponent(g.slug)}`}
                          className="inline-flex shrink-0 items-center gap-1 font-medium text-arena-fg hover:underline"
                        >
                          <span>Open group</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {hasMore && (
              <div className="text-center">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleLoadMore()}
                  className="cursor-pointer rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                >
                  {loading ? "Loading..." : "Load more"}
                </button>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
