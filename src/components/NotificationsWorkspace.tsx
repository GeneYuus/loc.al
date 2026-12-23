"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Bell,
  Check,
  CheckCheck,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { ArenaFilterRail } from "@/components/ArenaFilterRail";
import { useAuth } from "@/components/AuthProvider";
import { ProgressiveBlockImage } from "@/components/ProgressiveBlockImage";
import { SmoothBanner, SmoothViewStage } from "@/components/SmoothTransitions";
import {
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  notificationsRouteKey,
  scheduleRoutePrefetch,
} from "@/lib/route-cache";
import type {
  ArenaNotificationItem,
  LocalSystemNotificationItem,
  NotificationsResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";

type NotificationFilter = "all" | "unread" | "arena" | "system";

function formatTimestamp(iso: string): string {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function NotificationsWorkspace() {
  const { authenticated, loading: authLoading } = useAuth();

  const [filter, setFilter] = useState<NotificationFilter>("all");
  const buildQueryString = useCallback((onlyUnread: boolean) => {
    const params = new URLSearchParams({ limit: "24" });
    if (onlyUnread) {
      params.set("unread", "true");
    }
    return params.toString();
  }, []);

  const routeKey = notificationsRouteKey(buildQueryString(filter === "unread"));
  const warmEntry = getCachedRoute<NotificationsResponse>(routeKey, {
    touch: false,
  });

  const [loadedKey, setLoadedKey] = useState<string | null>(
    warmEntry?.data ? `${filter}|${authenticated}|0` : null
  );
  const [hasLoadedOnce, setHasLoadedOnce] = useState(Boolean(warmEntry?.data));
  const [reloadTick, setReloadTick] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [markingId, setMarkingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [connected, setConnected] = useState(
    Boolean(warmEntry?.data?.connected)
  );
  const [readOnlyNotice, setReadOnlyNotice] = useState<string | null>(
    warmEntry?.data?.readOnlyNotice ?? null
  );
  const [notice, setNotice] = useState<string | null>(
    warmEntry?.data?.notice ?? null
  );
  const [unreadCount, setUnreadCount] = useState(
    warmEntry?.data?.arenaUnreadCount ?? 0
  );
  const [arenaNotifications, setArenaNotifications] = useState<
    ArenaNotificationItem[]
  >(warmEntry?.data?.arenaNotifications ?? []);
  const [systemNotifications, setSystemNotifications] = useState<
    LocalSystemNotificationItem[]
  >(warmEntry?.data?.systemNotifications ?? []);
  const [nextCursor, setNextCursor] = useState<string | null>(
    warmEntry?.data?.meta?.nextCursor ?? null
  );
  const [hasMore, setHasMore] = useState(
    Boolean(warmEntry?.data?.meta?.hasMore)
  );

  const requestKey = `${filter}|${authenticated}|${reloadTick}`;
  const [prevRouteKey, setPrevRouteKey] = useState(routeKey);
  if (prevRouteKey !== routeKey) {
    setPrevRouteKey(routeKey);
    const cached = getCachedRoute<NotificationsResponse>(routeKey, {
      touch: false,
    });
    if (cached?.data) {
      setConnected(Boolean(cached.data.connected));
      setReadOnlyNotice(cached.data.readOnlyNotice ?? null);
      setNotice(cached.data.notice ?? null);
      setUnreadCount(cached.data.arenaUnreadCount ?? 0);
      setSystemNotifications(cached.data.systemNotifications ?? []);
      setNextCursor(cached.data.meta?.nextCursor ?? null);
      setHasMore(Boolean(cached.data.meta?.hasMore));
      setArenaNotifications(cached.data.arenaNotifications ?? []);
      setHasLoadedOnce(true);
      setLoadedKey(requestKey);
      setError(null);
    }
  }

  const activeKeyRef = useRef(requestKey);
  useEffect(() => {
    activeKeyRef.current = requestKey;
  }, [requestKey]);

  const loading = authLoading || (authenticated && loadedKey !== requestKey);
  const isInitialLoading =
    authLoading || (authenticated && !hasLoadedOnce && loadedKey !== requestKey);
  const isRefreshing = authenticated && hasLoadedOnce && loadedKey !== requestKey;

  const prefetchNotifications = useCallback(
    (onlyUnread: boolean) => {
      if (!authenticated) return;
      const key = notificationsRouteKey(buildQueryString(onlyUnread));
      scheduleRoutePrefetch(key, () =>
        fetchJsonRoute<NotificationsResponse>(key)
      );
    },
    [authenticated, buildQueryString]
  );

  useEffect(() => {
    if (authLoading || !authenticated) return;
    let cancelled = false;
    const currentKey = requestKey;
    const force = reloadTick > 0;
    if (force) {
      invalidateRouteCache("/api/arena/notifications");
    }

    const applyPayload = (data: NotificationsResponse) => {
      if (cancelled || activeKeyRef.current !== currentKey) return;
      setError(null);
      setConnected(Boolean(data.connected));
      setReadOnlyNotice(data.readOnlyNotice ?? null);
      setNotice(data.notice ?? null);
      setUnreadCount(data.arenaUnreadCount ?? 0);
      setSystemNotifications(data.systemNotifications ?? []);
      setNextCursor(data.meta?.nextCursor ?? null);
      setHasMore(Boolean(data.meta?.hasMore));
      setArenaNotifications(data.arenaNotifications ?? []);
      setHasLoadedOnce(true);
    };

    void fetchRouteSWR<NotificationsResponse>(
      routeKey,
      () => fetchJsonRoute<NotificationsResponse>(routeKey),
      { force, onUpdate: applyPayload }
    )
      .then((data) => {
        applyPayload(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Unable to reach notifications route."
          );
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
  }, [authLoading, authenticated, reloadTick, requestKey, routeKey]);

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: "24", next: nextCursor });
      if (filter === "unread") {
        params.set("unread", "true");
      }
      const res = await fetch(
        `/api/arena/notifications?${params.toString()}`,
        { cache: "no-store" }
      );
      const data = (await res.json()) as NotificationsResponse & {
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Unable to load notifications.");
        return;
      }
      setConnected(Boolean(data.connected));
      setReadOnlyNotice(data.readOnlyNotice ?? null);
      setNotice(data.notice ?? null);
      setUnreadCount(data.arenaUnreadCount ?? 0);
      setSystemNotifications(data.systemNotifications ?? []);
      setNextCursor(data.meta?.nextCursor ?? null);
      setHasMore(Boolean(data.meta?.hasMore));
      setArenaNotifications((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const merged = [...prev];
        for (const item of data.arenaNotifications ?? []) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
        return merged;
      });
    } catch {
      setError("Unable to reach notifications route.");
    } finally {
      setLoadingMore(false);
    }
  };

  const handleMarkAllRead = async () => {
    setMarkingAll(true);
    setError(null);
    try {
      const res = await fetch("/api/arena/notifications/read", {
        method: "POST",
      });
      const data = (await res.json().catch(() => null)) as {
        unreadCount?: number;
        error?: string;
      } | null;
      if (!res.ok) {
        setError(data?.error ?? "Unable to mark notifications read.");
        return;
      }
      setUnreadCount(data?.unreadCount ?? 0);
      setArenaNotifications((prev) =>
        prev.map((item) => ({ ...item, isRead: true }))
      );
      invalidateRouteCache("/api/arena/notifications");
    } finally {
      setMarkingAll(false);
    }
  };

  const handleMarkRead = async (id: number) => {
    setMarkingId(id);
    setError(null);
    try {
      const res = await fetch(`/api/arena/notifications/${id}/read`, {
        method: "POST",
      });
      const data = (await res.json().catch(() => null)) as {
        unreadCount?: number;
        error?: string;
      } | null;
      if (!res.ok) {
        setError(data?.error ?? "Unable to mark notification read.");
        return;
      }
      setArenaNotifications((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, isRead: true } : item
        )
      );
      setUnreadCount((prev) =>
        typeof data?.unreadCount === "number"
          ? data.unreadCount
          : Math.max(0, prev - 1)
      );
      invalidateRouteCache("/api/arena/notifications");
    } finally {
      setMarkingId(null);
    }
  };

  const visibleArena = useMemo(() => {
    if (filter === "system") return [];
    if (filter === "unread") {
      return arenaNotifications.filter((item) => !item.isRead);
    }
    return arenaNotifications;
  }, [arenaNotifications, filter]);

  const visibleSystem = useMemo(() => {
    if (filter === "arena" || filter === "unread") return [];
    return systemNotifications;
  }, [systemNotifications, filter]);

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">

      <main className="arena-page-shell">
        <header className="flex flex-col justify-between gap-4 border-b border-arena-border pb-6 sm:flex-row sm:items-end">
          <div className="min-w-0 space-y-1.5">
            <h1 className="text-2xl font-medium tracking-tight text-arena-fg md:text-4xl">
              Notifications
            </h1>
            <p className="text-[13px] text-arena-fg-muted">
              Live Are.na activity notifications alongside local sync and
              auto-prune archive events.
              {unreadCount > 0 && (
                <>
                  {" "}
                  ·{" "}
                  <span className="arena-mono-axis font-medium text-arena-notification">
                    {unreadCount} unread
                  </span>
                </>
              )}
            </p>
          </div>

          {authenticated && (
            <div className="flex flex-wrap items-center gap-2">
              {connected && unreadCount > 0 && (
                <button
                  type="button"
                  disabled={markingAll}
                  onClick={() => void handleMarkAllRead()}
                  className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3.5 text-[13px] font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {markingAll ? "Marking read..." : "Mark all read"}
                  </span>
                </button>
              )}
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
            </div>
          )}
        </header>

        {!authLoading && !authenticated ? (
          <section className="my-12 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-6 text-center sm:p-10">
            <Bell
              className="mx-auto h-5 w-5 text-arena-fg-muted"
              aria-hidden="true"
            />
            <h2 className="mt-3 text-base font-medium text-arena-fg">
              Sign in to view notifications
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-arena-fg-muted">
              Your Are.na notifications, sync status updates, and archive prune
              alerts are tied to your loc.al account.
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              <Link
                href="/login"
                className="inline-flex items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
              >
                <span>Sign in</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
              >
                <span>Back to Feed</span>
              </Link>
            </div>
          </section>
        ) : (
          <div className="space-y-6 pt-6">
            {/* Are.na Underlined Filter Rail */}
            <ArenaFilterRail<NotificationFilter>
              label="Filter"
              ariaLabel="Filter notifications"
              value={filter}
              onChange={setFilter}
              options={[
                {
                  id: "all",
                  label: "All",
                  onPrefetch: () => prefetchNotifications(false),
                },
                {
                  id: "unread",
                  label: "Unread",
                  count: unreadCount > 0 ? unreadCount : undefined,
                  onPrefetch: () => prefetchNotifications(true),
                },
                {
                  id: "arena",
                  label: "Are.na",
                  onPrefetch: () => prefetchNotifications(false),
                },
                {
                  id: "system",
                  label: "Sync & Archive",
                  onPrefetch: () => prefetchNotifications(false),
                },
              ]}
              className="min-[521px]:max-w-[220px]"
            />

            <SmoothBanner
              show={Boolean(readOnlyNotice)}
              bannerKey={readOnlyNotice ?? "readonly"}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-4 py-3 text-xs text-arena-fg-secondary">
                <p className="arena-wrap-anywhere min-w-0 flex-1">
                  <span className="font-medium text-arena-alert">
                    Read-only Are.na token:
                  </span>{" "}
                  {readOnlyNotice}
                </p>
                <Link
                  href="/setup?step=2"
                  className="shrink-0 font-medium text-arena-fg underline underline-offset-2"
                >
                  Update token
                </Link>
              </div>
            </SmoothBanner>

            <SmoothBanner show={Boolean(error)} bannerKey={error ?? "error"}>
              <div className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg">
                {error}
              </div>
            </SmoothBanner>

            <SmoothBanner
              show={Boolean(notice && !error)}
              bannerKey={notice ?? "notice"}
            >
              <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-4 py-3 text-xs text-arena-fg-muted">
                {notice}
              </div>
            </SmoothBanner>

            {isInitialLoading ? (
              <p className="py-12 text-center text-sm text-arena-fg-muted">
                Loading notifications...
              </p>
            ) : (
              <SmoothViewStage viewKey={filter} dimmed={isRefreshing}>
                {visibleArena.length === 0 && visibleSystem.length === 0 ? (
                  <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-6 py-12 text-center">
                    <p className="text-sm font-medium text-arena-fg">
                      All caught up
                    </p>
                    <p className="mt-1 text-xs text-arena-fg-muted">
                      No notifications match this filter right now.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-8">
                {/* Live Are.na Notifications */}
                {visibleArena.length > 0 && (
                  <section aria-label="Are.na notifications" className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                        Are.na Notifications
                      </h2>
                      <span className="arena-mono-axis text-xs text-arena-fg-muted">
                        {visibleArena.length} shown
                      </span>
                    </div>

                    <div className="divide-y divide-arena-border rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg">
                      {visibleArena.map((item) => (
                        <article
                          key={item.id}
                          className={cn(
                            "flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-start",
                            !item.isRead && "bg-arena-surface/50"
                          )}
                        >
                          <div className="flex min-w-0 flex-1 items-start gap-3">
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-[11px] font-medium text-arena-fg-muted">
                              {item.actor.avatarUrl ? (
                                <ProgressiveBlockImage
                                  src={item.actor.avatarUrl}
                                  alt={item.actor.name}
                                  objectFit="cover"
                                />
                              ) : (
                                item.actor.initials
                              )}
                            </div>

                            <div className="min-w-0 flex-1 space-y-1.5">
                              <p className="arena-wrap-anywhere text-sm leading-snug text-arena-fg-secondary">
                                <Link
                                  href={`/${encodeURIComponent(item.actor.slug)}`}
                                  className="font-medium text-arena-fg hover:underline"
                                >
                                  {item.actor.name}
                                </Link>{" "}
                                {item.actionLabel}{" "}
                                {item.targetTitle || item.itemTitle ? (
                                  <span className="font-medium text-arena-fg">
                                    {item.targetTitle || item.itemTitle}
                                  </span>
                                ) : null}
                              </p>

                              {item.commentBody && (
                                <p className="arena-wrap-anywhere whitespace-pre-wrap border-l-2 border-arena-border pl-3 text-xs leading-relaxed text-arena-fg-secondary">
                                  {item.commentBody}
                                </p>
                              )}

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-arena-fg-muted">
                                <span className="arena-mono-axis">
                                  {formatTimestamp(item.createdAt)}
                                </span>
                                {!item.isRead && (
                                  <span className="font-medium text-arena-notification">
                                    Unread
                                  </span>
                                )}
                                {item.targetSlug && (
                                  <Link
                                    href={`/${encodeURIComponent(
                                      item.targetOwnerSlug || item.actor.slug || "are.na"
                                    )}/${encodeURIComponent(item.targetSlug)}`}
                                    className="hover:text-arena-fg hover:underline"
                                  >
                                    Open channel
                                  </Link>
                                )}
                                {item.arenaUrl && (
                                  <a
                                    href={item.arenaUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 hover:text-arena-fg hover:underline"
                                  >
                                    <span>Open on Are.na</span>
                                    <ExternalLink
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                  </a>
                                )}
                              </div>
                            </div>
                          </div>

                          {!item.isRead && (
                            <button
                              type="button"
                              disabled={markingId === item.id}
                              onClick={() => void handleMarkRead(item.id)}
                              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 self-start whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>
                                {markingId === item.id
                                  ? "Saving..."
                                  : "Mark read"}
                              </span>
                            </button>
                          )}
                        </article>
                      ))}
                    </div>

                    {hasMore && nextCursor && (
                      <div className="pt-2 text-center">
                        <button
                          type="button"
                          disabled={loadingMore}
                          onClick={() => void handleLoadMore()}
                          className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
                        >
                          {loadingMore
                            ? "Loading more..."
                            : "Load older notifications"}
                        </button>
                      </div>
                    )}
                  </section>
                )}

                {/* Local Sync & Auto-Prune System Events */}
                {visibleSystem.length > 0 && (
                  <section aria-label="Local system events" className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                        Local Sync &amp; Archive Events
                      </h2>
                      <Link
                        href="/settings#autopilot"
                        className="text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                      >
                        Sync Settings
                      </Link>
                    </div>

                    <div className="divide-y divide-arena-border rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg">
                      {visibleSystem.map((sys) => (
                        <Link
                          key={sys.id}
                          href={sys.href}
                          className="flex flex-col justify-between gap-2 p-4 transition-colors hover:bg-arena-surface sm:flex-row sm:items-center"
                        >
                          <div className="min-w-0 flex-1 space-y-1">
                            <p
                              className={cn(
                                "arena-wrap-anywhere text-sm font-medium",
                                sys.severity === "error"
                                  ? "text-arena-private-fg"
                                  : sys.severity === "warning"
                                    ? "text-arena-alert"
                                    : "text-arena-fg"
                              )}
                            >
                              {sys.title}
                            </p>
                            <p className="arena-wrap-anywhere text-xs text-arena-fg-muted">
                              {sys.detail}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-3 text-xs text-arena-fg-muted">
                            <span className="arena-mono-axis">
                              {formatTimestamp(sys.createdAt)}
                            </span>
                            <ArrowRight
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                          </div>
                        </Link>
                      ))}
                    </div>
                  </section>
                )}
                  </div>
                )}
              </SmoothViewStage>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
