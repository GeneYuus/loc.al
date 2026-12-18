"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Download,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { ArenaFilterRail } from "@/components/ArenaFilterRail";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { formatRelativeTime } from "@/components/settings/settings-types";
import { buildUrlWithParams } from "@/lib/pagination";
import { safeReadJson } from "@/lib/route-cache";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaFollowingResponse,
  ArenaGroupSummary,
  ArenaRemoteUserProfile,
  ArenaSocialRelation,
  BridgeJobStatus,
  BridgeRemoteChannelPreview,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { subscribeVaultMutation } from "@/lib/vault-events";

type FollowingFilter = "all" | "User" | "Channel" | "Group";

const PAGE_SIZE = 24;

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

export interface FollowingWorkspaceProps {
  username: string;
}

export function FollowingWorkspace({ username }: FollowingWorkspaceProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    authenticated,
    user: authUser,
    arenaConnection,
    promptSignIn,
    loading: authLoading,
  } = useAuth();

  const rawRelation = searchParams.get("relation");
  const relation: ArenaSocialRelation =
    rawRelation === "followers" ? "followers" : "following";

  const rawType = searchParams.get("type");
  const filter: FollowingFilter =
    relation === "followers"
      ? "User"
      : rawType === "User" || rawType === "Channel" || rawType === "Group"
        ? rawType
        : "all";

  const buildFollowingHref = useCallback(
    (overrides: { relation?: ArenaSocialRelation; type?: FollowingFilter }) => {
      const nextRelation = overrides.relation ?? relation;
      const nextType =
        nextRelation === "followers"
          ? "all"
          : overrides.type ?? (overrides.relation ? "all" : filter);
      return buildUrlWithParams(`/${encodeURIComponent(username)}/following`, {
        relation: nextRelation !== "following" ? nextRelation : undefined,
        type: nextType !== "all" ? nextType : undefined,
      });
    },
    [filter, relation, username]
  );

  const [loadedPage, setLoadedPage] = useState(1);
  const [hasMoreRemote, setHasMoreRemote] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [syncingGraph, setSyncingGraph] = useState(false);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [socialCounts, setSocialCounts] = useState<{
    following: number;
    followers: number;
  } | null>(null);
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

  const requestKey = `${username}|${relation}|${filter}|${isOwnLocalProfile}|${arenaConnected}|${reloadTick}`;
  const loading = authLoading || loadedKey !== requestKey;

  const activeKeyRef = useRef(requestKey);
  const loadingMoreRef = useRef(false);
  const moreControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeKeyRef.current = requestKey;
  }, [requestKey]);

  const buildApiParams = useCallback(
    (page: number) => {
      const params = new URLSearchParams({
        page: String(page),
        per: String(PAGE_SIZE),
        relation,
      });
      if (relation === "following" && filter !== "all") {
        params.set("type", filter);
      }
      if (!isOwnLocalProfile || !arenaConnected) {
        params.set("username", username);
      }
      return params;
    },
    [arenaConnected, filter, isOwnLocalProfile, relation, username]
  );

  useEffect(() => {
    if (authLoading) return;
    let cancelled = false;
    const controller = new AbortController();
    moreControllerRef.current?.abort();
    moreControllerRef.current = null;
    loadingMoreRef.current = false;

    const currentKey = requestKey;
    const params = buildApiParams(1);

    fetch(`/api/arena/following?${params.toString()}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = await safeReadJson<
          ArenaFollowingResponse & {
            error?: string;
          }
        >(res);
        if (cancelled) return;
        if (!res.ok || !data) {
          setError(data?.error ?? "Unable to load Are.na following list.");
          setHasMoreRemote(false);
          return;
        }
        setError(null);
        setTargetArenaUsername(data.targetArenaUsername ?? null);
        setNotice(data.notice ?? null);
        setSyncedAt(data.syncedAt ?? null);
        setSocialCounts(data.counts ?? null);
        const nextUsers = data.users ?? [];
        const nextChannels = data.channels ?? [];
        const nextGroups = data.groups ?? [];
        const hasNext = Boolean(data.meta?.hasMorePages);
        const pageCount =
          nextUsers.length + nextChannels.length + nextGroups.length;
        setLoadedPage(1);
        setHasMoreRemote(hasNext && pageCount > 0);
        setUsers(nextUsers);
        setChannels(nextChannels);
        setGroups(nextGroups);
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          setError("Unable to reach /api/arena/following.");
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
  }, [authLoading, buildApiParams, requestKey]);

  useEffect(() => {
    return subscribeVaultMutation((event) => {
      if (
        event.kind === "mirror-removed" ||
        event.kind === "mirror-updated" ||
        event.kind === "channel-deleted" ||
        event.kind === "sync-completed"
      ) {
        setReloadTick((t) => t + 1);
      }
    });
  }, []);

  const totalLoaded = channels.length + users.length + groups.length;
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
      const json = await safeReadJson<{
        job?: BridgeJobStatus;
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(json?.error ?? "Failed to queue channel mirror.");
        return;
      }
      setBanner(
        `Queued pull mirror for “${channel.title}”. Assets are being archived locally.`
      );
    } catch {
      setError("Network error while queuing channel mirror.");
    } finally {
      setMirroringSlug(null);
    }
  };

  let remainingSlots = itemsBatch.visibleCount;
  const visibleChannels = channels.slice(0, remainingSlots);
  remainingSlots = Math.max(0, remainingSlots - visibleChannels.length);
  const visibleUsers = users.slice(0, remainingSlots);
  remainingSlots = Math.max(0, remainingSlots - visibleUsers.length);
  const visibleGroups = groups.slice(0, remainingSlots);

  const totalShown = totalLoaded;

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-page-shell">
        <div className="mb-5">
          <Link
            href={`/${encodeURIComponent(username)}`}
            className="inline-flex items-center gap-1.5 text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to @{username}</span>
          </Link>
        </div>

        <header className="border-b border-arena-border pb-6">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="min-w-0 space-y-1.5">
              <p className="arena-mono-axis text-xs text-arena-fg-muted">
                @{targetArenaUsername || username}
                {syncedAt ? ` · Synced ${formatRelativeTime(syncedAt)}` : ""}
              </p>
              <h1 className="text-2xl font-medium tracking-tight text-arena-fg md:text-3xl">
                {relation === "followers" ? "Followers" : "Following"}
              </h1>
              <p className="arena-wrap-anywhere text-xs text-arena-fg-muted">
                {relation === "followers" ? (
                  <>
                    Are.na users following{" "}
                    <span className="arena-mono-axis text-arena-fg">
                      @{targetArenaUsername || username}
                    </span>
                    .
                  </>
                ) : (
                  <>
                    Are.na users, channels, and groups followed by{" "}
                    <span className="arena-mono-axis text-arena-fg">
                      @{targetArenaUsername || username}
                    </span>
                    . Mirror channels on demand.
                  </>
                )}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2.5">
              <button
                type="button"
                disabled={loading || syncingGraph}
                onClick={() => void handleSyncOrRefresh()}
                className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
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

          <div
            className={cn(
              "mt-5 grid grid-cols-1 gap-5",
              relation === "following"
                ? "min-[521px]:grid-cols-[minmax(160px,220px)_minmax(140px,220px)]"
                : "min-[521px]:grid-cols-[minmax(160px,220px)]"
            )}
          >
            <ArenaFilterRail<ArenaSocialRelation>
              label="Graph"
              ariaLabel="Switch between following and followers"
              value={relation}
              onChange={(nextRelation) =>
                router.push(buildFollowingHref({ relation: nextRelation }), {
                  scroll: false,
                })
              }
              options={[
                {
                  id: "following",
                  label: socialCounts
                    ? `Following (${socialCounts.following})`
                    : "Following",
                },
                {
                  id: "followers",
                  label: socialCounts
                    ? `Followers (${socialCounts.followers})`
                    : "Followers",
                },
              ]}
            />
            {relation === "following" && (
              <ArenaFilterRail<FollowingFilter>
                label="Type"
                ariaLabel="Filter following by type"
                value={filter}
                onChange={(nextType) =>
                  router.push(buildFollowingHref({ type: nextType }), {
                    scroll: false,
                  })
                }
                options={[
                  { id: "all", label: "All" },
                  { id: "User", label: "Users" },
                  { id: "Channel", label: "Channels" },
                  { id: "Group", label: "Groups" },
                ]}
              />
            )}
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
            {relation === "followers"
              ? "Loading followers..."
              : "Loading following..."}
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
            {visibleChannels.length > 0 && (
              <section aria-label="Followed channels" className="space-y-4">
                <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                  Channels ({channels.length})
                </h2>
                <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {visibleChannels.map((ch) => (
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
                          <div className="flex shrink-0 items-center gap-2">
                            {ch.localImport?.imported && (
                              <Link
                                href={`/${encodeURIComponent(ch.localImport.localOwnerUsername)}/${encodeURIComponent(ch.localImport.localChannelSlug)}`}
                                className="inline-flex items-center gap-1 text-[11px] text-arena-fg hover:underline"
                                title="Already imported to loc.al"
                              >
                                <Check className="h-3 w-3" aria-hidden="true" />
                                <span>Imported</span>
                              </Link>
                            )}
                            <span className="arena-mono-axis">
                              {ch.blockCount}{" "}
                              {ch.blockCount === 1 ? "block" : "blocks"}
                            </span>
                          </div>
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
                              : ch.localImport?.imported
                                ? "Re-sync"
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
            {visibleUsers.length > 0 && (
              <section aria-label="Followed users" className="space-y-4">
                <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                  Users ({users.length})
                </h2>
                <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {visibleUsers.map((u) => (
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
            {visibleGroups.length > 0 && (
              <section aria-label="Followed groups" className="space-y-4">
                <h2 className="text-xs font-medium uppercase tracking-wider text-arena-fg-subtle">
                  Groups ({groups.length})
                </h2>
                <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                  {visibleGroups.map((g) => (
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
      </main>
    </div>
  );
}
