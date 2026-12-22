"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { ArenaFilterRail } from "@/components/ArenaFilterRail";
import { ArenaIcon } from "@/components/ArenaIcon";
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

const VISIBILITY_TEXT: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg",
  closed: "text-arena-closed-fg",
  private: "text-arena-private-fg",
};

const VISIBILITY_META: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg/80",
  closed: "text-arena-fg-muted",
  private: "text-arena-private-fg/80",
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

  const rawTab = searchParams.get("tab")?.trim().toLowerCase();
  const rawRelation = searchParams.get("relation")?.trim().toLowerCase();
  const relation: ArenaSocialRelation =
    rawTab === "followers" || rawRelation === "followers"
      ? "followers"
      : "following";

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
        tab: nextRelation === "followers" ? "followers" : undefined,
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

        <header className="pb-4">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="min-w-0 space-y-1">
              <p className="arena-mono-axis text-xs text-arena-fg-muted">
                @{targetArenaUsername || username}
                {syncedAt ? ` · Synced ${formatRelativeTime(syncedAt)}` : ""}
              </p>
              <h1 className="text-2xl font-medium tracking-tight text-arena-fg md:text-3xl">
                {relation === "followers" ? "Followers" : "Following"}
              </h1>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              <Link
                href="/groups"
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:bg-arena-surface hover:text-arena-fg"
              >
                <ArenaIcon name="Team" size={13} />
                <span>Are.na Groups</span>
              </Link>
              <button
                type="button"
                disabled={loading || syncingGraph}
                onClick={() => void handleSyncOrRefresh()}
                className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:opacity-50"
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
                router.replace(buildFollowingHref({ relation: nextRelation }), {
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
                  router.replace(buildFollowingHref({ type: nextType }), {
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
          <div className="mt-5 flex items-center justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-open-border bg-arena-open-bg px-4 py-2.5 text-xs text-arena-open-fg">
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
          <div className="mt-5 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg">
            {error}
          </div>
        )}

        {notice && !error && (
          <div className="mt-5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-4 py-3 text-xs text-arena-fg-muted">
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
          <div className="my-12 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-6 py-12 text-center">
            <p className="text-sm font-medium text-arena-fg">
              Nothing found for this filter
            </p>
            <p className="mt-1.5 text-xs text-arena-fg-muted">
              Connect your Are.na account in Settings to browse the channels,
              people, and groups you follow.
            </p>
          </div>
        ) : (
          <div className="space-y-12 pt-8">
            {/* Followed Channels — quiet 1:1 archival tiles */}
            {visibleChannels.length > 0 && (
              <section aria-label="Followed channels" className="space-y-4">
                <div className="flex items-baseline justify-between border-b border-arena-border pb-2">
                  <h2 className="text-sm font-medium text-arena-fg">
                    Channels
                  </h2>
                  <span className="arena-mono-axis text-xs text-arena-fg-muted">
                    {channels.length}
                  </span>
                </div>
                <div className="arena-block-grid">
                  {visibleChannels.map((ch) => (
                    <article
                      key={ch.arenaChannelId}
                      className="group flex min-w-0 flex-col"
                    >
                      <Link
                        href={
                          ch.localImport?.imported
                            ? `/${encodeURIComponent(ch.localImport.localOwnerUsername)}/${encodeURIComponent(ch.localImport.localChannelSlug)}`
                            : `/${encodeURIComponent(ch.ownerSlug || "are.na")}/${encodeURIComponent(ch.slug)}`
                        }
                        className={cn(
                          "flex aspect-square w-full flex-col items-center justify-center rounded-[var(--arena-radius-1)] border bg-arena-bg p-5 text-center transition-colors hover:bg-arena-surface/35",
                          VISIBILITY_BORDER[ch.visibility]
                        )}
                      >
                        <h3
                          className={cn(
                            "arena-wrap-anywhere line-clamp-3 text-[19px] font-normal leading-snug tracking-tight min-[521px]:text-[21px]",
                            VISIBILITY_TEXT[ch.visibility]
                          )}
                        >
                          {ch.title}
                        </h3>
                        <p
                          className={cn(
                            "mt-2 max-w-full truncate text-xs font-semibold",
                            VISIBILITY_TEXT[ch.visibility]
                          )}
                        >
                          by {ch.ownerName || ch.ownerSlug}
                        </p>
                        <p
                          className={cn(
                            "arena-mono-axis mt-0.5 text-xs",
                            VISIBILITY_META[ch.visibility]
                          )}
                        >
                          {ch.blockCount}{" "}
                          {ch.blockCount === 1 ? "block" : "blocks"}
                        </p>
                      </Link>

                      <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 px-1 text-xs text-arena-fg-muted">
                        <button
                          type="button"
                          disabled={mirroringSlug === ch.slug}
                          onClick={() => void handleMirrorChannel(ch)}
                          className="cursor-pointer font-medium text-arena-fg-secondary transition-colors hover:text-arena-fg hover:underline disabled:opacity-50"
                        >
                          {mirroringSlug === ch.slug
                            ? "Queuing…"
                            : ch.localImport?.imported
                              ? "Re-sync"
                              : "Mirror"}
                        </button>
                        <span aria-hidden="true" className="text-arena-fg-subtle">
                          ·
                        </span>
                        {ch.localImport?.imported ? (
                          <Link
                            href={`/${encodeURIComponent(ch.localImport.localOwnerUsername)}/${encodeURIComponent(ch.localImport.localChannelSlug)}`}
                            className="inline-flex items-center gap-1 text-arena-fg hover:underline"
                            title="Open imported local channel"
                          >
                            <Check className="h-3 w-3" aria-hidden="true" />
                            <span>Imported</span>
                          </Link>
                        ) : (
                          <Link
                            href={`/${encodeURIComponent(ch.ownerSlug || "are.na")}/${encodeURIComponent(ch.slug)}`}
                            className="transition-colors hover:text-arena-fg hover:underline"
                          >
                            Open
                          </Link>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {/* Followed Users — clean horizontal hairline rows */}
            {visibleUsers.length > 0 && (
              <section aria-label="Followed users" className="space-y-2">
                <div className="flex items-baseline justify-between border-b border-arena-border pb-2">
                  <h2 className="text-sm font-medium text-arena-fg">Users</h2>
                  <span className="arena-mono-axis text-xs text-arena-fg-muted">
                    {users.length}
                  </span>
                </div>
                <div className="divide-y divide-arena-border border-b border-arena-border">
                  {visibleUsers.map((u) => (
                    <div
                      key={u.arenaUserId}
                      className="flex flex-wrap items-center justify-between gap-4 py-3.5"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface text-xs font-medium text-arena-fg-muted">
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
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <Link
                              href={`/${encodeURIComponent(u.slug)}`}
                              className="truncate text-sm font-medium text-arena-fg hover:underline"
                            >
                              {u.name}
                            </Link>
                            <span className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                              @{u.slug}
                            </span>
                          </div>
                          {u.bioPlain && (
                            <p className="mt-0.5 line-clamp-1 text-xs text-arena-fg-secondary">
                              {u.bioPlain}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-3 text-xs text-arena-fg-muted">
                        <span className="arena-mono-axis">
                          {u.channelCount} ch · {u.followerCount} followers
                        </span>
                        <span aria-hidden="true" className="text-arena-fg-subtle">
                          ·
                        </span>
                        <Link
                          href={`/${encodeURIComponent(u.slug)}`}
                          className="inline-flex items-center gap-1 font-medium text-arena-fg hover:underline"
                        >
                          <span>View profile</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                        <a
                          href={u.arenaUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open ${u.name} on Are.na`}
                          className="p-1 text-arena-fg-muted transition-colors hover:text-arena-fg"
                        >
                          <ExternalLink
                            className="h-3.5 w-3.5"
                            aria-hidden="true"
                          />
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Followed Groups — clean horizontal hairline rows */}
            {visibleGroups.length > 0 && (
              <section aria-label="Followed groups" className="space-y-2">
                <div className="flex items-baseline justify-between border-b border-arena-border pb-2">
                  <h2 className="text-sm font-medium text-arena-fg">Groups</h2>
                  <span className="arena-mono-axis text-xs text-arena-fg-muted">
                    {groups.length}
                  </span>
                </div>
                <div className="divide-y divide-arena-border border-b border-arena-border">
                  {visibleGroups.map((g) => (
                    <div
                      key={g.id}
                      className="flex flex-wrap items-center justify-between gap-4 py-3.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/groups/${encodeURIComponent(g.slug)}`}
                            className="truncate text-sm font-medium text-arena-fg hover:underline"
                          >
                            {g.name}
                          </Link>
                          <span className="arena-mono-axis inline-flex items-center gap-1 text-[11px] text-arena-fg-muted">
                            <ArenaIcon name="Team" size={11} />
                            <span>@{g.ownerSlug}</span>
                          </span>
                        </div>
                        {g.descriptionMd && (
                          <p className="mt-0.5 line-clamp-1 text-xs text-arena-fg-secondary">
                            {g.descriptionMd}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-3 text-xs text-arena-fg-muted">
                        <span className="arena-mono-axis">
                          {g.channelCount} ch · {g.memberCount} members
                        </span>
                        <span aria-hidden="true" className="text-arena-fg-subtle">
                          ·
                        </span>
                        <Link
                          href={`/groups/${encodeURIComponent(g.slug)}`}
                          className="inline-flex items-center gap-1 font-medium text-arena-fg hover:underline"
                        >
                          <span>Open group</span>
                          <ArrowRight className="h-3 w-3" aria-hidden="true" />
                        </Link>
                      </div>
                    </div>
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
