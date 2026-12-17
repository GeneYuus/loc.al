"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Download, ExternalLink, Pencil, RefreshCw } from "lucide-react";
import { useChromeChannelCreated } from "@/components/AppChrome";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { BlockCard } from "@/components/BlockCard";
import { EditToggleModal } from "@/components/EditToggleModal";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { useTheme } from "@/hooks/use-theme";
import { seedBlockPreviews } from "@/lib/block-cache";
import { subscribeBlockCreatedEvent } from "@/lib/create-flow";
import { toMediaUrl } from "@/lib/media-url";
import {
  buildUrlWithParams,
  DEFAULT_GRID_PAGE_SIZE,
} from "@/lib/pagination";
import {
  channelRouteKey,
  createRoutePrefetchHandlers,
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  profileRouteKey,
  ROUTE_CACHE_DEFAULT_STALE_MS,
  RouteFetchError,
  safeReadJson,
} from "@/lib/route-cache";
import { computeIsViewingOwnProfile } from "@/lib/profile-access";
import {
  ARENA_THEME_METADATA,
  COLORS,
  type ArenaThemeMode,
  type ChannelVisibility,
} from "@/lib/tokens";
import type {
  BlockOrigin,
  BlockSummary,
  ChannelSummary,
  ProfileResponse,
  ProfileSortMode,
} from "@/lib/types";
import { cn } from "@/lib/utils";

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

const QUICK_THEME_MODES: readonly ArenaThemeMode[] = [
  "light",
  "dawn",
  "dusk",
  "dark",
];

export { computeIsViewingOwnProfile };

export interface ProfileWorkspaceProps {
  username: string;
}

export function ProfileWorkspace({ username }: ProfileWorkspaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const { themePreference, setTheme } = useTheme();
  const { user: authUser, authenticated, promptSignIn, refreshAuth } =
    useAuth();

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

  const normalizedHandle = username.trim().replace(/^@+/, "");
  const routeKey = profileRouteKey(normalizedHandle || username, queryString);
  const initialCached = getCachedRoute<ProfileResponse>(routeKey, {
    touch: false,
  });
  const initialProfile =
    initialCached?.data && initialCached.data.user ? initialCached.data : null;

  const [data, setData] = useState<ProfileResponse | null>(initialProfile);
  const [loadedKey, setLoadedKey] = useState<string | null>(
    initialProfile ? `${routeKey}|0` : null
  );
  const [prevRouteKey, setPrevRouteKey] = useState(routeKey);
  const [reloadTick, setReloadTick] = useState(0);
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canInspectOnBridge, setCanInspectOnBridge] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [displayNameDraft, setDisplayNameDraft] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [editProfileError, setEditProfileError] = useState<string | null>(null);
  const displayNameInputRef = useRef<HTMLInputElement>(null);
  const [mirroringChannelId, setMirroringChannelId] = useState<string | null>(null);
  const [mirrorActionNotice, setMirrorActionNotice] = useState<string | null>(null);
  const [mirrorActionError, setMirrorActionError] = useState<string | null>(null);

  if (prevRouteKey !== routeKey) {
    setPrevRouteKey(routeKey);
    const nextCached = getCachedRoute<ProfileResponse>(routeKey, {
      touch: false,
    });
    const nextProfile =
      nextCached?.data && nextCached.data.user ? nextCached.data : null;
    if (nextProfile) {
      setData(nextProfile);
      setLoadedKey(`${routeKey}|${reloadTick}`);
      setError(null);
      setDbUnavailable(false);
      setCanInspectOnBridge(false);
    }
  }

  // Reset per-user view state cleanly whenever username changes without remounting
  const prevUsernameRef = useRef(username);
  useEffect(() => {
    if (prevUsernameRef.current !== username) {
      prevUsernameRef.current = username;
      const nextCached = getCachedRoute<ProfileResponse>(routeKey, {
        touch: false,
      });
      const nextProfile =
        nextCached?.data && nextCached.data.user ? nextCached.data : null;
      setData(nextProfile);
      setLoadedKey(nextProfile ? `${routeKey}|${reloadTick}` : null);
      setError(null);
      setDbUnavailable(false);
      setCanInspectOnBridge(false);
      setMirrorActionNotice(null);
      setMirrorActionError(null);
      setEditProfileOpen(false);
    }
  }, [username, routeKey, reloadTick]);

  const requestKey = `${routeKey}|${reloadTick}`;
  const loading = loadedKey !== requestKey;

  const reload = useCallback(() => {
    invalidateRouteCache(`/api/users/${encodeURIComponent(normalizedHandle || username)}`);
    setReloadTick((t) => t + 1);
  }, [normalizedHandle, username]);

  const handleMirrorRemoteChannel = useCallback(
    async (channel: ChannelSummary) => {
      if (!authenticated) {
        promptSignIn("mirror Are.na channels");
        return;
      }
      setMirroringChannelId(channel.id);
      setMirrorActionError(null);
      setMirrorActionNotice(null);
      try {
        const channelSlug = channel.arenaSlug || channel.slug;
        const channelInput = channel.ownerUsername
          ? `${channel.ownerUsername}/${channelSlug}`
          : channelSlug;
        const res = await fetch("/api/bridge/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            channelInput,
            syncMode: "pull_mirror",
          }),
        });
        const payload = await safeReadJson<{
          jobId?: string;
          channelTitle?: string;
          error?: string;
        }>(res);
        if (!res.ok) {
          setMirrorActionError(
            payload.error ?? "Unable to queue channel mirror."
          );
          return;
        }
        setMirrorActionNotice(
          `Mirroring “${payload.channelTitle || channel.title}” into loc.al.`
        );
        invalidateRouteCache("/api/channels");
        invalidateRouteCache("/api/feed");
        invalidateRouteCache("/api/users");
        invalidateRouteCache("/api/sync");
      } catch {
        setMirrorActionError("Network error while queueing channel mirror.");
      } finally {
        setMirroringChannelId(null);
      }
    },
    [authenticated, promptSignIn]
  );

  const handleOpenEditProfile = useCallback(() => {
    setDisplayNameDraft(data?.user.fullName || data?.user.username || "");
    setEditProfileError(null);
    setEditProfileOpen(true);
  }, [data?.user.fullName, data?.user.username]);

  const handleSaveProfile = useCallback(async () => {
    const trimmed = displayNameDraft.trim();
    if (!trimmed) {
      setEditProfileError("Display name cannot be empty.");
      return;
    }
    setSavingProfile(true);
    setEditProfileError(null);
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName: trimmed }),
      });
      const payload = await safeReadJson<{
        owner?: { fullName?: string | null };
        error?: string;
      }>(res);
      if (!res.ok) {
        setEditProfileError(payload.error ?? "Unable to update profile.");
        return;
      }
      setData((prev) =>
        prev
          ? {
              ...prev,
              user: {
                ...prev.user,
                fullName: payload.owner?.fullName ?? trimmed,
              },
            }
          : prev
      );
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/profile");
      void refreshAuth();
      setEditProfileOpen(false);
    } catch {
      setEditProfileError("Network error while updating profile.");
    } finally {
      setSavingProfile(false);
    }
  }, [displayNameDraft, refreshAuth]);

  const handleSelectQuickTheme = useCallback(
    (mode: ArenaThemeMode) => {
      setTheme(mode);
      if (authenticated) {
        void fetch("/api/preferences", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ theme: mode }),
        }).catch(() => undefined);
      }
    },
    [authenticated, setTheme]
  );

  useEffect(() => {
    return subscribeBlockCreatedEvent(() => {
      reload();
    });
  }, [reload]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const currentKey = `${routeKey}|${reloadTick}`;

    const applyProfile = (profile: ProfileResponse) => {
      if (cancelled || !profile?.user) return;
      setDbUnavailable(false);
      setError(null);
      setCanInspectOnBridge(false);
      setData(profile);
      setLoadedKey(currentKey);
    };

    const fetcher = async (): Promise<ProfileResponse> => {
      const payload = await fetchJsonRoute<ProfileResponse>(routeKey);
      if (!payload || !payload.user) {
        throw new RouteFetchError("Profile not found.", {
          status: 404,
          canInspectOnBridge: true,
        });
      }
      return payload;
    };

    const cached = getCachedRoute<ProfileResponse>(routeKey, { touch: true });
    if (cached?.data?.user && reloadTick === 0) {
      queueMicrotask(() => {
        applyProfile(cached.data);
      });
      if (Date.now() - cached.fetchedAt >= ROUTE_CACHE_DEFAULT_STALE_MS) {
        void fetchRouteSWR<ProfileResponse>(routeKey, fetcher, {
          signal: controller.signal,
          onUpdate: applyProfile,
        }).catch(() => undefined);
      }

      return () => {
        cancelled = true;
        controller.abort();
      };
    }

    fetchRouteSWR<ProfileResponse>(routeKey, fetcher, {
      force: reloadTick > 0,
      signal: controller.signal,
      onUpdate: applyProfile,
    })
      .then((profile) => {
        applyProfile(profile);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (err instanceof RouteFetchError) {
          setDbUnavailable(err.dbUnavailable);
          setError(err.message);
          setCanInspectOnBridge(Boolean(err.canInspectOnBridge));
        } else {
          setDbUnavailable(false);
          setError(
            err instanceof Error && err.message
              ? err.message
              : "Unable to load user profile."
          );
          setCanInspectOnBridge(true);
        }
        setData(null);
        setLoadedKey(currentKey);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [routeKey, reloadTick]);

  const handleChannelCreated = useCallback(
    (channel: ChannelSummary) => {
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      router.push(
        `/${encodeURIComponent(channel.ownerUsername)}/${encodeURIComponent(channel.slug)}`
      );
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

  const handleOpenAuthoredBlock = useCallback(
    (b: BlockSummary) => {
      openBlockModal(b.id, blockIds, reload, b);
    },
    [blockIds, openBlockModal, reload]
  );

  const handleOpenCollectedBlock = useCallback(
    (b: BlockSummary) => {
      openBlockModal(b.id, collectedBlockIds, reload, b);
    },
    [collectedBlockIds, openBlockModal, reload]
  );

  useEffect(() => {
    if (data?.blocks?.length) seedBlockPreviews(data.blocks);
    if (data?.collectedBlocks?.length) seedBlockPreviews(data.collectedBlocks);
  }, [data?.blocks, data?.collectedBlocks]);

  const channelsBatch = useInfiniteScrollBatch(
    data?.channels.length ?? 0,
    18,
    `${routeKey}|channels|${reloadTick}`,
    activeTab === "channels" && !loading
  );
  const blocksBatch = useInfiniteScrollBatch(
    data?.blocks.length ?? 0,
    DEFAULT_GRID_PAGE_SIZE,
    `${routeKey}|blocks|${reloadTick}`,
    activeTab === "blocks" && !loading
  );
  const collectedBatch = useInfiniteScrollBatch(
    collectedBlocks.length,
    DEFAULT_GRID_PAGE_SIZE,
    `${routeKey}|collected|${reloadTick}`,
    activeTab === "collected" && !loading
  );

  const visibleChannels = useMemo(
    () => (data?.channels ?? []).slice(0, channelsBatch.visibleCount),
    [channelsBatch.visibleCount, data?.channels]
  );
  const visibleBlocks = useMemo(
    () => (data?.blocks ?? []).slice(0, blocksBatch.visibleCount),
    [blocksBatch.visibleCount, data?.blocks]
  );
  const visibleCollected = useMemo(
    () => collectedBlocks.slice(0, collectedBatch.visibleCount),
    [collectedBatch.visibleCount, collectedBlocks]
  );

  const isRemoteArenaProfile = data?.source === "arena_remote";
  const isViewingOwnProfile = computeIsViewingOwnProfile(
    authenticated,
    authUser,
    data
  );
  const showFollowingTab =
    Boolean(data) && data?.user.username.toLowerCase() !== "arena-external";

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="mx-auto max-w-[1440px] px-[65px] py-[35px] max-[520px]:p-[15px] max-[520px]:pb-[78px]">
        {loading && !data ? (
          <div
            aria-busy="true"
            aria-label="Loading profile"
            className="animate-pulse"
          >
            <section className="border-b border-arena-surface pb-8">
              <div className="space-y-3">
                <div className="h-3.5 w-28 rounded-[2px] bg-arena-surface" />
                <div className="h-9 w-64 max-w-full rounded-[2px] bg-arena-surface md:h-10" />
                <div className="h-3.5 w-44 rounded-[2px] bg-arena-surface" />
              </div>
              <div className="mt-7 flex flex-wrap items-center justify-between gap-4">
                <div className="h-9 w-72 max-w-full rounded-[3px] border border-arena-border bg-arena-surface" />
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="h-9 w-36 rounded-[3px] border border-arena-border bg-arena-surface" />
                  <div className="h-9 w-48 rounded-[3px] border border-arena-border bg-arena-surface" />
                </div>
              </div>
            </section>
            <section className="pt-8">
              <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-[240px] rounded-[3px] border border-arena-border bg-arena-surface/70 p-4"
                  />
                ))}
              </div>
            </section>
          </div>
        ) : dbUnavailable || error || !data ? (
          <section className="mx-auto my-12 max-w-lg rounded-[3px] border border-arena-border bg-arena-surface p-8">
            <h1 className="text-lg font-medium text-arena-fg">
              {dbUnavailable ? "PostgreSQL not connected" : "Profile unavailable"}
            </h1>
            <p className="mt-2 text-sm text-arena-fg-secondary">
              {error ?? "This user profile could not be found."}
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={reload}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
              {canInspectOnBridge && normalizedHandle && (
                <Link
                  href={`/bridge?q=${encodeURIComponent(`@${normalizedHandle}`)}`}
                  className="rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
                >
                  Open in Bridge
                </Link>
              )}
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
            {/* Live Read-Only Remote Are.na Banner */}
            {isRemoteArenaProfile && (
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[3px] border border-arena-border bg-arena-surface px-4 py-2.5 text-xs">
                <span className="text-arena-fg-secondary">
                  Viewing live Are.na profile · Not mirrored locally
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={`/bridge?q=${encodeURIComponent(`@${data.user.username}`)}`}
                    className="inline-flex items-center gap-1 rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1 font-medium text-arena-fg hover:border-arena-border-strong"
                  >
                    <span>Open in Bridge</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                  {data.user.arenaUrl && (
                    <a
                      href={data.user.arenaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1 text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                    >
                      <span>Are.na</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            )}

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
                  {data.user.bio && (
                    <p className="max-w-2xl text-xs leading-relaxed text-arena-fg-secondary">
                      {data.user.bio}
                    </p>
                  )}
                  <p className="text-xs text-arena-fg-muted">
                    <span className="arena-mono-axis">{data.counts.channels}</span>{" "}
                    {data.counts.channels === 1 ? "channel" : "channels"}
                    {!isRemoteArenaProfile && (
                      <>
                        {" "}
                        ·{" "}
                        <span className="arena-mono-axis">
                          {data.counts.blocks}
                        </span>{" "}
                        {data.counts.blocks === 1 ? "block" : "blocks"}
                      </>
                    )}
                    {isRemoteArenaProfile &&
                      typeof data.user.followerCount === "number" && (
                        <>
                          {" "}
                          ·{" "}
                          <span className="arena-mono-axis">
                            {data.user.followerCount}
                          </span>{" "}
                          followers
                        </>
                      )}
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
                    onClick={handleOpenEditProfile}
                    aria-haspopup="dialog"
                    aria-expanded={editProfileOpen}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 self-start rounded-[3px] border border-arena-border bg-arena-bg px-3.5 py-2 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg md:self-auto"
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Edit Profile</span>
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
                      ...(isRemoteArenaProfile
                        ? []
                        : [
                            {
                              id: "blocks" as const,
                              label: isViewingOwnProfile
                                ? `My Blocks (${data.counts.blocks})`
                                : `Blocks (${data.counts.blocks})`,
                            },
                            {
                              id: "collected" as const,
                              label: `Collected (${collectedCount})`,
                            },
                          ]),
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
                  {showFollowingTab && (
                    <Link
                      href={`/${encodeURIComponent(data.user.username)}/following`}
                      className="whitespace-nowrap rounded-[2px] border border-transparent px-3 py-1 text-xs font-medium text-arena-fg-muted transition-colors hover:text-arena-fg"
                    >
                      Following
                    </Link>
                  )}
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
                  {!isRemoteArenaProfile && (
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
                  )}
                </div>
              </div>
            </section>

            {/* Body */}
            {activeTab === "channels" || isRemoteArenaProfile ? (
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
                      {isRemoteArenaProfile
                        ? "No public channels on Are.na."
                        : "No channels match these filters."}
                    </p>
                  </div>
                ) : (
                  <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
                    {visibleChannels.map((channel) => {
                      const mirroring = mirroringChannelId === channel.id;
                      const channelHref = isRemoteArenaProfile
                        ? `/bridge?q=${encodeURIComponent(
                            `${channel.ownerUsername}/${channel.arenaSlug || channel.slug}`
                          )}`
                        : `/${encodeURIComponent(channel.ownerUsername)}/${encodeURIComponent(channel.slug)}`;

                      return (
                        <div
                          key={channel.id}
                          className={cn(
                            "group flex min-w-0 flex-col justify-between rounded-[3px] border bg-arena-bg transition-colors hover:bg-arena-surface",
                            VISIBILITY_BORDER[channel.visibility]
                          )}
                        >
                          <Link
                            href={channelHref}
                            {...(isRemoteArenaProfile
                              ? {}
                              : createRoutePrefetchHandlers(
                                  channelRouteKey(channel.slug)
                                ))}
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

                            {/* 4-slot preview strip (local mirrored channels) */}
                            {!isRemoteArenaProfile && (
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
                            )}
                          </Link>

                          {isRemoteArenaProfile && (
                            <div className="flex items-center justify-between gap-2 border-t border-arena-border/70 px-5 py-2.5 text-[11px]">
                              <span className="text-arena-fg-muted">
                                Remote Are.na channel
                              </span>
                              <button
                                type="button"
                                disabled={mirroring}
                                onClick={() =>
                                  void handleMirrorRemoteChannel(channel)
                                }
                                className="inline-flex cursor-pointer items-center gap-1 rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1 font-medium text-arena-fg transition-colors hover:border-arena-border-strong disabled:opacity-50"
                              >
                                <Download
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                <span>{mirroring ? "Mirroring…" : "Mirror"}</span>
                              </button>
                            </div>
                          )}

                        </div>
                      );
                    })}
                  </div>
                )}
                {channelsBatch.hasMore && (
                  <InfiniteScrollSentinel
                    className="mt-6"
                    onIntersect={channelsBatch.loadMore}
                    triggerKey={channelsBatch.visibleCount}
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
                      {visibleBlocks.map((block, idx) => (
                        <BlockCard
                          key={block.id}
                          block={block}
                          priority={idx < 4}
                          onOpen={handleOpenAuthoredBlock}
                          onConnectionsChanged={reload}
                        />
                      ))}
                    </div>
                    {blocksBatch.hasMore && (
                      <InfiniteScrollSentinel
                        className="mt-6"
                        onIntersect={blocksBatch.loadMore}
                        triggerKey={blocksBatch.visibleCount}
                      />
                    )}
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
                      {visibleCollected.map((block, idx) => (
                        <BlockCard
                          key={block.id}
                          block={block}
                          priority={idx < 4}
                          onOpen={handleOpenCollectedBlock}
                          onConnectionsChanged={reload}
                        />
                      ))}
                    </div>
                    {collectedBatch.hasMore && (
                      <InfiniteScrollSentinel
                        className="mt-6"
                        onIntersect={collectedBatch.loadMore}
                        triggerKey={collectedBatch.visibleCount}
                      />
                    )}
                  </>
                )}
              </section>
            )}
          </>
        )}
      </main>

      {isViewingOwnProfile && data && (
        <EditToggleModal
          open={editProfileOpen}
          onClose={() => setEditProfileOpen(false)}
          title="Edit Profile"
          subtitle={`@${data.user.username}`}
          icon={<Pencil className="h-3.5 w-3.5" />}
          layer="workspace"
          size="md"
          error={editProfileError}
          initialFocusRef={displayNameInputRef}
          sections={[
            {
              id: "display-name",
              label: "Display Name",
              content: (
                <div className="space-y-1.5">
                  <label
                    htmlFor="profile-edit-display-name"
                    className="block text-xs font-medium text-arena-fg-secondary"
                  >
                    Name shown on channels &amp; blocks
                  </label>
                  <input
                    ref={displayNameInputRef}
                    id="profile-edit-display-name"
                    type="text"
                    value={displayNameDraft}
                    onChange={(e) => setDisplayNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleSaveProfile();
                      }
                    }}
                    className="w-full min-h-[38px] max-[520px]:min-h-[44px] rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg focus:border-arena-focus focus:outline-none"
                  />
                </div>
              ),
            },
            {
              id: "appearance",
              label: "Appearance",
              description: "Quickly switch between loc.al archival themes.",
              content: (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {QUICK_THEME_MODES.map((mode) => {
                      const active = themePreference === mode;
                      const meta = ARENA_THEME_METADATA.find(
                        (item) => item.id === mode
                      );
                      const swatchBg = String(COLORS[mode].background);
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => handleSelectQuickTheme(mode)}
                          aria-pressed={active}
                          className={cn(
                            "flex min-h-[40px] max-[520px]:min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-[var(--arena-radius-1)] border px-2.5 py-2 text-xs font-medium transition-colors",
                            active
                              ? "border-arena-fg bg-arena-fg text-arena-bg"
                              : "border-arena-border bg-arena-bg text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className="h-2.5 w-2.5 shrink-0 rounded-full border border-current/30"
                            style={{ backgroundColor: swatchBg }}
                          />
                          <span>{meta?.label ?? mode}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex justify-end">
                    <Link
                      href="/settings#general"
                      onClick={() => setEditProfileOpen(false)}
                      className="text-xs font-medium text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
                    >
                      All Settings →
                    </Link>
                  </div>
                </div>
              ),
            },
          ]}
          footer={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditProfileOpen(false)}
                className="inline-flex min-h-[34px] max-[520px]:min-h-[44px] max-[520px]:flex-1 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => void handleSaveProfile()}
                className="inline-flex min-h-[34px] max-[520px]:min-h-[44px] max-[520px]:flex-1 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                {savingProfile ? "Saving…" : "Save changes"}
              </button>
            </div>
          }
        />
      )}
    </div>
  );
}
