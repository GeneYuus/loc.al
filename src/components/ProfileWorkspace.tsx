"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, ArrowUpRight, ExternalLink, Pencil, RefreshCw } from "lucide-react";
import { useChromeChannelCreated } from "@/components/AppChrome";
import { ArenaFilterRail } from "@/components/ArenaFilterRail";
import { useAuth } from "@/components/AuthProvider";
import { BlockCard } from "@/components/BlockCard";
import { EditToggleModal } from "@/components/EditToggleModal";
import {
  FollowingWorkspace,
  type FollowingFilter,
} from "@/components/FollowingWorkspace";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import {
  MirrorChannelButton,
  refreshMirroredChannelFromArena,
} from "@/components/MirrorChannelButton";
import { MirroredStatusBadge } from "@/components/MirroredStatusBadge";
import { ProgressiveBlockImage } from "@/components/ProgressiveBlockImage";
import {
  SmoothBanner,
  SmoothCollapse,
  SmoothViewStage,
  syncUrlInPlace,
} from "@/components/SmoothTransitions";
import { formatRelativeTime } from "@/components/settings/settings-types";
import { seedBlockPreviews } from "@/lib/block-cache";
import { formatStableDate, resolveSocialCount } from "@/lib/count-utils";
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
  followingRouteKey,
  getCachedRoute,
  invalidateRouteCache,
  profileRouteKey,
  ROUTE_CACHE_DEFAULT_STALE_MS,
  RouteFetchError,
  safeReadJson,
  scheduleRoutePrefetch,
} from "@/lib/route-cache";
import {
  consumeInitialDocumentRefresh,
  runOwnerProfilePageRefreshSync,
} from "@/lib/page-refresh-sync";
import { computeIsViewingOwnProfile } from "@/lib/profile-access";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaConnectionSummary,
  ArenaFollowingResponse,
  ArenaSocialRelation,
  BlockOrigin,
  BlockSummary,
  ChannelSummary,
  ProfileResponse,
  ProfileSortMode,
  UserSummary,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { subscribeVaultMutation } from "@/lib/vault-events";

export type ProfileTab =
  | "channels"
  | "blocks"
  | "collected"
  | "following"
  | "followers";
type VisibilityFilter = "all" | ChannelVisibility;
type OriginFilter = "all" | BlockOrigin;
type ChannelOwnershipFilter = "all" | "owned" | "collaborative";

function isProfileCollaboratorChannel(
  channel: ChannelSummary,
  profileUsername: string | null | undefined
): boolean {
  const owner = channel.ownerUsername?.trim().toLowerCase() ?? "";
  const profile = profileUsername?.trim().toLowerCase() ?? "";
  if (!owner || !profile || owner === profile) {
    return false;
  }
  return Boolean(channel.isCollaborator) || owner !== profile;
}

function parseProfileTab(
  rawTab: string | null | undefined,
  rawRelation: string | null | undefined,
  fallback: ProfileTab
): ProfileTab {
  const normalizedTab = rawTab?.trim().toLowerCase();
  const normalizedRelation = rawRelation?.trim().toLowerCase();
  if (normalizedTab === "followers" || normalizedRelation === "followers") {
    return "followers";
  }
  if (normalizedTab === "following") return "following";
  if (normalizedTab === "blocks") return "blocks";
  if (normalizedTab === "collected") return "collected";
  if (normalizedTab === "channels") return "channels";
  return fallback;
}

function parseProfileSort(rawSort: string | null | undefined): ProfileSortMode {
  return rawSort === "alpha" || rawSort === "connections" ? rawSort : "updated";
}

function parseProfileVisibility(
  rawVis: string | null | undefined
): VisibilityFilter {
  return rawVis === "open" || rawVis === "closed" || rawVis === "private"
    ? rawVis
    : "all";
}

function parseProfileOrigin(rawOrigin: string | null | undefined): OriginFilter {
  return rawOrigin === "local" || rawOrigin === "arena_bridged"
    ? rawOrigin
    : "all";
}

function parseFollowingType(rawType: string | null | undefined): FollowingFilter {
  return rawType === "User" || rawType === "Channel" || rawType === "Group"
    ? rawType
    : "all";
}

function formatJoinedDate(iso: string | null | undefined): string {
  return formatStableDate(iso, "monthYear") || "—";
}

function resolveProfileAvatarSrc(
  avatarPath: string | null | undefined,
  avatarUrl: string | null | undefined
): string | null {
  if (avatarPath) {
    return avatarPath.startsWith("http") ? avatarPath : toMediaUrl(avatarPath);
  }
  if (avatarUrl && avatarUrl.startsWith("http")) {
    return avatarUrl;
  }
  return null;
}

function ProfileHeaderAvatar({
  src,
  label,
}: {
  src: string;
  label: string;
}) {
  const [failed, setFailed] = useState(false);
  const initials = (label.trim().slice(0, 2) || "L").toUpperCase();

  if (failed) {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-arena-border bg-arena-surface text-sm font-medium text-arena-fg-secondary"
      >
        {initials}
      </span>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={label}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="h-12 w-12 shrink-0 rounded-full border border-arena-border bg-arena-surface object-cover"
    />
  );
}

const VISIBILITY_TEXT: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg",
  closed: "text-arena-closed-fg",
  private: "text-arena-private-fg",
};

const VISIBILITY_BORDER: Record<ChannelVisibility, string> = {
  open: "border-arena-open-border hover:border-arena-open-fg",
  closed: "border-arena-closed-border hover:border-arena-fg-secondary",
  private: "border-arena-private-border hover:border-arena-private-fg",
};

export { computeIsViewingOwnProfile };

interface ProfileEditModalProps {
  username: string;
  initialDisplayName: string;
  onClose: () => void;
  onSaved: (fullName: string) => void;
}

function ProfileEditModal({
  username,
  initialDisplayName,
  onClose,
  onSaved,
}: ProfileEditModalProps) {
  const [displayNameDraft, setDisplayNameDraft] = useState(initialDisplayName);
  const [savingProfile, setSavingProfile] = useState(false);
  const [editProfileError, setEditProfileError] = useState<string | null>(null);
  const displayNameInputRef = useRef<HTMLInputElement>(null);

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
      onSaved(payload.owner?.fullName ?? trimmed);
      onClose();
    } catch {
      setEditProfileError("Network error while updating profile.");
    } finally {
      setSavingProfile(false);
    }
  }, [displayNameDraft, onClose, onSaved]);

  return (
    <EditToggleModal
      open
      onClose={onClose}
      title="Edit Profile"
      subtitle={`@${username}`}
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
            <div className="space-y-3">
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
              <div className="flex justify-end">
                <Link
                  href="/settings#appearance"
                  onClick={onClose}
                  className="text-xs font-medium text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
                >
                  Appearance &amp; Settings →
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
            onClick={onClose}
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
  );
}

export interface ProfileWorkspaceProps {
  username: string;
  /** Optional default tab (e.g. "following" when opened directly via /[username]/following). */
  initialTab?: ProfileTab;
}

export function ProfileWorkspace({
  username,
  initialTab,
}: ProfileWorkspaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
  const {
    user: authUser,
    authenticated,
    arenaConnection,
    applyAuthSnapshot,
    promptSignIn,
    refreshAuth,
  } = useAuth();

  const normalizedHandle = username.trim().replace(/^@+/, "");
  const routeDefaultTab: ProfileTab =
    initialTab ??
    (pathname?.toLowerCase().endsWith("/following") ? "following" : "channels");

  const [activeTab, setActiveTab] = useState<ProfileTab>(() =>
    parseProfileTab(
      searchParams.get("tab"),
      searchParams.get("relation"),
      routeDefaultTab
    )
  );
  const [sort, setSort] = useState<ProfileSortMode>(() =>
    parseProfileSort(searchParams.get("sort"))
  );
  const [visibility, setVisibility] = useState<VisibilityFilter>(() =>
    parseProfileVisibility(searchParams.get("visibility"))
  );
  const [origin, setOrigin] = useState<OriginFilter>(() =>
    parseProfileOrigin(searchParams.get("origin"))
  );
  const [followingType, setFollowingType] = useState<FollowingFilter>(() =>
    parseFollowingType(searchParams.get("type"))
  );
  const [ownershipFilter, setOwnershipFilter] =
    useState<ChannelOwnershipFilter>("all");
  const [prevOwnershipHandle, setPrevOwnershipHandle] =
    useState(normalizedHandle);
  if (prevOwnershipHandle !== normalizedHandle) {
    setPrevOwnershipHandle(normalizedHandle);
    setOwnershipFilter("all");
  }
  const [liveSocialCounts, setLiveSocialCounts] = useState<{
    following: number;
    followers: number;
  } | null>(null);

  // Synchronize local filter state on browser Back/Forward navigation
  useEffect(() => {
    const handlePopState = () => {
      const path = window.location.pathname;
      const params = new URLSearchParams(window.location.search);
      const fallback: ProfileTab = path.toLowerCase().endsWith("/following")
        ? "following"
        : "channels";
      setActiveTab(
        parseProfileTab(params.get("tab"), params.get("relation"), fallback)
      );
      setSort(parseProfileSort(params.get("sort")));
      setVisibility(parseProfileVisibility(params.get("visibility")));
      setOrigin(parseProfileOrigin(params.get("origin")));
      setFollowingType(parseFollowingType(params.get("type")));
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const syncProfileUrl = useCallback(
    (next: {
      tab?: ProfileTab;
      sort?: ProfileSortMode;
      visibility?: VisibilityFilter;
      origin?: OriginFilter;
      followingType?: FollowingFilter;
    }) => {
      const nextTab = next.tab ?? activeTab;
      const nextSort = next.sort ?? sort;
      const nextVis = next.visibility ?? visibility;
      const nextOrigin = next.origin ?? origin;
      const nextFollowingType = next.followingType ?? followingType;
      const handleSegment = encodeURIComponent(normalizedHandle || username);

      if (nextTab === "following" || nextTab === "followers") {
        const nextUrl = buildUrlWithParams(`/${handleSegment}/following`, {
          tab: nextTab === "followers" ? "followers" : undefined,
          type:
            nextTab === "following" && nextFollowingType !== "all"
              ? nextFollowingType
              : undefined,
        });
        syncUrlInPlace(nextUrl, "replace");
        return;
      }

      const nextUrl = buildUrlWithParams(`/${handleSegment}`, {
        tab: nextTab === "channels" ? undefined : nextTab,
        sort: nextSort === "updated" ? undefined : nextSort,
        visibility:
          nextTab === "channels" && nextVis !== "all" ? nextVis : undefined,
        origin: nextOrigin === "all" ? undefined : nextOrigin,
      });
      syncUrlInPlace(nextUrl, "replace");
    },
    [activeTab, followingType, normalizedHandle, origin, sort, username, visibility]
  );

  const handleSelectTab = useCallback(
    (nextTab: ProfileTab) => {
      setActiveTab(nextTab);
      syncProfileUrl({ tab: nextTab });
    },
    [syncProfileUrl]
  );

  const handleSelectSort = useCallback(
    (nextSort: ProfileSortMode) => {
      setSort(nextSort);
      syncProfileUrl({ sort: nextSort });
    },
    [syncProfileUrl]
  );

  const handleSelectVisibility = useCallback(
    (rawNextVis: string) => {
      const nextVis = parseProfileVisibility(rawNextVis);
      setVisibility(nextVis);
      syncProfileUrl({ tab: "channels", visibility: nextVis });
    },
    [syncProfileUrl]
  );

  const handleSelectOrigin = useCallback(
    (nextOrigin: OriginFilter) => {
      setOrigin(nextOrigin);
      syncProfileUrl({ origin: nextOrigin });
    },
    [syncProfileUrl]
  );

  const handleSelectFollowingType = useCallback(
    (rawNextType: string) => {
      const nextType = parseFollowingType(rawNextType);
      setFollowingType(nextType);
      syncProfileUrl({ tab: "following", followingType: nextType });
    },
    [syncProfileUrl]
  );

  const isSocialTab = activeTab === "following" || activeTab === "followers";
  const profileApiTab: "channels" | "blocks" | "collected" = isSocialTab
    ? "channels"
    : activeTab;

  const buildProfileQueryString = useCallback(
    (overrides?: {
      tab?: "channels" | "blocks" | "collected";
      sort?: ProfileSortMode;
      visibility?: VisibilityFilter;
      origin?: OriginFilter;
    }) => {
      const params = new URLSearchParams({
        sort: overrides?.sort ?? sort,
        visibility: overrides?.visibility ?? visibility,
        origin: overrides?.origin ?? origin,
        tab: overrides?.tab ?? profileApiTab,
        channelsPage: "1",
        blocksPage: "1",
        blocksPer: String(DEFAULT_GRID_PAGE_SIZE),
      });
      return params.toString();
    },
    [sort, visibility, origin, profileApiTab]
  );

  const queryString = useMemo(
    () => buildProfileQueryString(),
    [buildProfileQueryString]
  );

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
  const [prevNavState, setPrevNavState] = useState({ routeKey, username });
  const [reloadTick, setReloadTick] = useState(0);
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [mirroringChannelId, setMirroringChannelId] = useState<string | null>(null);
  const [mirroredChannelIds, setMirroredChannelIds] = useState<Record<string, boolean>>({});
  const [mirrorActionNotice, setMirrorActionNotice] = useState<string | null>(null);
  const [mirrorActionError, setMirrorActionError] = useState<string | null>(null);
  const [loadingMoreChannels, setLoadingMoreChannels] = useState(false);
  const [loadingMoreBlocks, setLoadingMoreBlocks] = useState(false);
  const [loadingMoreCollected, setLoadingMoreCollected] = useState(false);
  const [channelsServerExhausted, setChannelsServerExhausted] = useState(false);
  const [blocksServerExhausted, setBlocksServerExhausted] = useState(false);
  const [collectedServerExhausted, setCollectedServerExhausted] = useState(false);
  const activeRequestKeyRef = useRef<string>(`${routeKey}|0`);
  const loadedChannelsPageRef = useRef<number>(1);
  const loadedBlocksPageRef = useRef<number>(1);
  const loadedCollectedPageRef = useRef<number>(1);
  const loadingMoreChannelsRef = useRef<boolean>(false);
  const loadingMoreBlocksRef = useRef<boolean>(false);
  const loadingMoreCollectedRef = useRef<boolean>(false);

  const reload = useCallback(() => {
    invalidateRouteCache(`/api/users/${encodeURIComponent(normalizedHandle || username)}`);
    setReloadTick((t) => t + 1);
  }, [normalizedHandle, username]);

  const handleMirrorRemoteChannel = useCallback(
    async (channel: ChannelSummary, alreadyMirrored = false) => {
      if (!authenticated) {
        promptSignIn(
          alreadyMirrored
            ? "refresh mirrored Are.na channels"
            : "mirror Are.na channels"
        );
        return;
      }
      setMirroringChannelId(channel.id);
      setMirrorActionError(null);
      setMirrorActionNotice(null);
      try {
        if (alreadyMirrored) {
          const refreshed = await refreshMirroredChannelFromArena({
            localSlug: !channel.id.startsWith("arena-ch-")
              ? channel.slug
              : undefined,
            arenaSlug: channel.arenaSlug || channel.slug,
            ownerUsername: channel.ownerUsername,
            title: channel.title,
          });
          if (refreshed.status === 401) {
            promptSignIn("refresh mirrored Are.na channels");
            return;
          }
          if (!refreshed.ok) {
            setMirrorActionError(
              refreshed.error ?? "Unable to refresh mirrored channel."
            );
            return;
          }
          setMirrorActionNotice(
            refreshed.message ?? `Refreshed “${channel.title}” from Are.na.`
          );
          invalidateRouteCache(
            `/api/users/${encodeURIComponent(normalizedHandle || username)}`
          );
          return;
        }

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
        setMirroredChannelIds((prev) => ({ ...prev, [channel.id]: true }));
        setMirrorActionNotice(
          `Mirrored “${payload.channelTitle || channel.title}” from Are.na.`
        );
        invalidateRouteCache("/api/channels");
        invalidateRouteCache("/api/feed");
        invalidateRouteCache("/api/users");
        invalidateRouteCache("/api/sync");
        invalidateRouteCache("/api/arena/following");
        invalidateRouteCache("/api/arena/groups");
        invalidateRouteCache("/api/search");
      } catch {
        setMirrorActionError("Network error while mirroring channel.");
      } finally {
        setMirroringChannelId(null);
      }
    },
    [authenticated, normalizedHandle, promptSignIn, username]
  );

  const [syncingArenaProfile, setSyncingArenaProfile] = useState(false);
  const [arenaRefreshError, setArenaRefreshError] = useState<string | null>(
    null
  );

  const handleOpenEditProfile = () => {
    setEditProfileOpen(true);
  };

  const handleSyncArenaProfile = useCallback(async () => {
    if (syncingArenaProfile) return;
    setSyncingArenaProfile(true);
    setArenaRefreshError(null);
    try {
      const res = await fetch("/api/auth/arena/refresh-profile", {
        method: "POST",
      });
      const payload = await safeReadJson<{
        user?: UserSummary;
        arenaConnection?: ArenaConnectionSummary | null;
        error?: string;
      }>(res);
      if (!res.ok || !payload?.user) {
        setArenaRefreshError(
          payload?.error ?? "Unable to sync profile from Are.na."
        );
        return;
      }
      applyAuthSnapshot({
        user: payload.user,
        ...(payload.arenaConnection !== undefined
          ? { arenaConnection: payload.arenaConnection }
          : {}),
      });
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/profile");
      reload();
    } catch {
      setArenaRefreshError("Network error while syncing profile from Are.na.");
    } finally {
      setSyncingArenaProfile(false);
    }
  }, [applyAuthSnapshot, reload, syncingArenaProfile]);

  const handleProfileSaved = (fullName: string) => {
    setData((prev) =>
      prev
        ? {
            ...prev,
            user: {
              ...prev.user,
              fullName,
            },
          }
        : prev
    );
    invalidateRouteCache("/api/users");
    invalidateRouteCache("/api/profile");
    void refreshAuth();
  };

  const handleNavigateChannel = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router]
  );

  if (prevNavState.routeKey !== routeKey || prevNavState.username !== username) {
    const usernameChanged = prevNavState.username !== username;
    setPrevNavState({ routeKey, username });
    const nextCached = getCachedRoute<ProfileResponse>(routeKey, {
      touch: false,
    });
    const nextProfile =
      nextCached?.data && nextCached.data.user ? nextCached.data : null;
    if (nextProfile || usernameChanged) {
      setData(nextProfile);
      setLoadedKey(nextProfile ? `${routeKey}|${reloadTick}` : null);
      setError(null);
      setDbUnavailable(false);
    }
    if (usernameChanged) {
      setLiveSocialCounts(null);
      setChannelsServerExhausted(false);
      setBlocksServerExhausted(false);
      setCollectedServerExhausted(false);
      setMirrorActionNotice(null);
      setMirrorActionError(null);
      setMirroredChannelIds({});
      setEditProfileOpen(false);
    }
  }

  const requestKey = `${routeKey}|${reloadTick}`;
  const loading = loadedKey !== requestKey;
  const isRefreshing = loading && Boolean(data);

  useEffect(() => {
    const unsubCreated = subscribeBlockCreatedEvent(() => {
      reload();
    });
    const unsubVault = subscribeVaultMutation((event) => {
      if (event.kind === "block-created") return;
      reload();
    });
    return () => {
      unsubCreated();
      unsubVault();
    };
  }, [reload]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const currentKey = `${routeKey}|${reloadTick}`;
    activeRequestKeyRef.current = currentKey;
    loadedChannelsPageRef.current = 1;
    loadedBlocksPageRef.current = 1;
    loadedCollectedPageRef.current = 1;
    loadingMoreChannelsRef.current = false;
    loadingMoreBlocksRef.current = false;
    loadingMoreCollectedRef.current = false;

    const applyProfile = (profile: ProfileResponse) => {
      if (cancelled || !profile?.user) return;
      const per = profile.blocksPer ?? DEFAULT_GRID_PAGE_SIZE;
      const collectedList = profile.collectedBlocks ?? [];
      const totalCollected =
        profile.counts.collectedBlocks ?? collectedList.length;
      const isRemoteBlocks =
        profile.source === "arena_remote" || Boolean(profile.mergedArenaRemote);
      setDbUnavailable(false);
      setError(null);
      setData((prev) => {
        const sameProfile =
          prev &&
          prev.user.username.toLowerCase() ===
            profile.user.username.toLowerCase();
        if (
          sameProfile &&
          isRemoteBlocks &&
          origin === "all" &&
          prev.counts.blocks > profile.counts.blocks &&
          profile.blocks.length === 0
        ) {
          return {
            ...profile,
            counts: {
              ...profile.counts,
              blocks: prev.counts.blocks,
            },
          };
        }
        return profile;
      });
      setLoadedKey(currentKey);
      setLoadingMoreChannels(false);
      setLoadingMoreBlocks(false);
      setLoadingMoreCollected(false);
      setChannelsServerExhausted(!profile.channelsHasMore);
      setBlocksServerExhausted(
        isRemoteBlocks
          ? !profile.remoteBlocksHasMore
          : profile.blocks.length >= profile.counts.blocks ||
              profile.blocks.length < per
      );
      setCollectedServerExhausted(
        collectedList.length >= totalCollected || collectedList.length < per
      );
    };

    const fetcher = async (): Promise<ProfileResponse> => {
      const payload = await fetchJsonRoute<ProfileResponse>(routeKey);
      if (!payload || !payload.user) {
        throw new RouteFetchError("Profile not found.", {
          status: 404,
        });
      }
      return payload;
    };

    const cached = getCachedRoute<ProfileResponse>(routeKey, { touch: true });
    if (cached?.data?.user && reloadTick === 0) {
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
        } else {
          setDbUnavailable(false);
          setError(
            err instanceof Error && err.message
              ? err.message
              : "Unable to load user profile."
          );
        }
        setData(null);
        setLoadedKey(currentKey);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [routeKey, reloadTick, origin]);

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

  const profileUsernameForChannels = data?.user.username ?? normalizedHandle;
  const {
    collaborativeChannelCount,
    ownedChannelCount,
    filteredProfileChannels,
  } = useMemo(() => {
    const allChannels = data?.channels ?? [];
    let collabCount = 0;
    for (const ch of allChannels) {
      if (isProfileCollaboratorChannel(ch, profileUsernameForChannels)) {
        collabCount += 1;
      }
    }
    const ownCount = allChannels.length - collabCount;
    const effectiveFilter: ChannelOwnershipFilter =
      collabCount > 0 ? ownershipFilter : "all";
    const filtered =
      effectiveFilter === "owned"
        ? allChannels.filter(
            (ch) => !isProfileCollaboratorChannel(ch, profileUsernameForChannels)
          )
        : effectiveFilter === "collaborative"
          ? allChannels.filter((ch) =>
              isProfileCollaboratorChannel(ch, profileUsernameForChannels)
            )
          : allChannels;
    return {
      collaborativeChannelCount: collabCount,
      ownedChannelCount: ownCount,
      filteredProfileChannels: filtered,
    };
  }, [data?.channels, ownershipFilter, profileUsernameForChannels]);

  const effectiveOwnershipFilter: ChannelOwnershipFilter =
    collaborativeChannelCount > 0 ? ownershipFilter : "all";

  const channelsBatch = useInfiniteScrollBatch(
    filteredProfileChannels.length,
    18,
    `${routeKey}|channels|${effectiveOwnershipFilter}|${reloadTick}`,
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
    () => filteredProfileChannels.slice(0, channelsBatch.visibleCount),
    [channelsBatch.visibleCount, filteredProfileChannels]
  );
  const visibleBlocks = useMemo(
    () => (data?.blocks ?? []).slice(0, blocksBatch.visibleCount),
    [blocksBatch.visibleCount, data?.blocks]
  );
  const visibleCollected = useMemo(
    () => collectedBlocks.slice(0, collectedBatch.visibleCount),
    [collectedBatch.visibleCount, collectedBlocks]
  );

  const handleLoadMoreChannels = () => {
    if (channelsBatch.hasMore) {
      channelsBatch.loadMore();
      return;
    }
    if (loadingMoreChannelsRef.current || channelsServerExhausted || !data) {
      return;
    }
    loadingMoreChannelsRef.current = true;
    setLoadingMoreChannels(true);
    const capturedKey = activeRequestKeyRef.current;
    const nextPage = loadedChannelsPageRef.current + 1;
    const params = new URLSearchParams({
      sort,
      visibility,
      origin,
      tab: "channels",
      channelsPage: String(nextPage),
      blocksPage: "1",
      blocksPer: String(DEFAULT_GRID_PAGE_SIZE),
    });
    const nextUrl = profileRouteKey(
      normalizedHandle || username,
      params.toString()
    );
    void fetchJsonRoute<ProfileResponse>(nextUrl)
      .then((nextPayload) => {
        if (activeRequestKeyRef.current !== capturedKey) return;
        const incoming = nextPayload?.channels ?? [];
        loadedChannelsPageRef.current = nextPage;
        const existingKeys = new Set(
          data.channels.map((c) => (c.arenaSlug || c.slug).toLowerCase())
        );
        const uniqueAdded = incoming.filter(
          (c) => !existingKeys.has((c.arenaSlug || c.slug).toLowerCase())
        ).length;
        if (!nextPayload?.channelsHasMore || uniqueAdded === 0) {
          setChannelsServerExhausted(true);
        }
        if (uniqueAdded > 0) {
          setData((prev) => {
            if (!prev) return prev;
            const seen = new Set(
              prev.channels.map((c) => (c.arenaSlug || c.slug).toLowerCase())
            );
            const appended = incoming.filter(
              (c) => !seen.has((c.arenaSlug || c.slug).toLowerCase())
            );
            return {
              ...prev,
              channels:
                appended.length > 0 ? [...prev.channels, ...appended] : prev.channels,
              channelsHasMore: Boolean(nextPayload?.channelsHasMore),
              counts: {
                ...prev.counts,
                channels: Math.max(
                  prev.counts.channels,
                  nextPayload?.counts?.channels ?? prev.channels.length + appended.length
                ),
              },
            };
          });
          channelsBatch.loadMore();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (activeRequestKeyRef.current === capturedKey) {
          loadingMoreChannelsRef.current = false;
          setLoadingMoreChannels(false);
        }
      });
  };

  const handleLoadMoreBlocks = () => {
    if (blocksBatch.hasMore) {
      blocksBatch.loadMore();
      return;
    }
    if (loadingMoreBlocksRef.current || blocksServerExhausted || !data) {
      return;
    }
    const isRemoteBlocks =
      data.source === "arena_remote" || Boolean(data.mergedArenaRemote);
    const total = data.counts.blocks;
    if (!isRemoteBlocks && data.blocks.length >= total) {
      setBlocksServerExhausted(true);
      return;
    }
    loadingMoreBlocksRef.current = true;
    setLoadingMoreBlocks(true);
    const capturedKey = activeRequestKeyRef.current;
    const nextPage = loadedBlocksPageRef.current + 1;
    const params = new URLSearchParams({
      sort,
      visibility,
      origin,
      tab: "blocks",
      blocksPage: String(nextPage),
      blocksPer: String(DEFAULT_GRID_PAGE_SIZE),
    });
    const nextUrl = profileRouteKey(
      normalizedHandle || username,
      params.toString()
    );
    void fetchJsonRoute<ProfileResponse>(nextUrl)
      .then((nextPayload) => {
        if (activeRequestKeyRef.current !== capturedKey) return;
        const incoming = nextPayload?.blocks ?? [];
        const per = nextPayload?.blocksPer ?? DEFAULT_GRID_PAGE_SIZE;
        loadedBlocksPageRef.current = nextPage;
        const existingIds = new Set(data.blocks.map((b) => b.id));
        const uniqueAdded = incoming.filter((b) => !existingIds.has(b.id)).length;
        const nextTotal = nextPayload?.counts?.blocks ?? total;
        if (
          (isRemoteBlocks && !nextPayload?.remoteBlocksHasMore) ||
          (!isRemoteBlocks &&
            (incoming.length < per ||
              data.blocks.length + uniqueAdded >= nextTotal)) ||
          uniqueAdded === 0
        ) {
          setBlocksServerExhausted(true);
        }
        if (uniqueAdded > 0) {
          setData((prev) => {
            if (!prev) return prev;
            const seen = new Set(prev.blocks.map((b) => b.id));
            const appended = incoming.filter((b) => !seen.has(b.id));
            return {
              ...prev,
              blocks: appended.length > 0 ? [...prev.blocks, ...appended] : prev.blocks,
              remoteBlocksHasMore: Boolean(nextPayload?.remoteBlocksHasMore),
              counts: {
                ...prev.counts,
                blocks: Math.max(nextTotal, prev.blocks.length + appended.length),
              },
            };
          });
          blocksBatch.loadMore();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (activeRequestKeyRef.current === capturedKey) {
          loadingMoreBlocksRef.current = false;
          setLoadingMoreBlocks(false);
        }
      });
  };

  const handleLoadMoreCollected = () => {
    if (collectedBatch.hasMore) {
      collectedBatch.loadMore();
      return;
    }
    if (
      loadingMoreCollectedRef.current ||
      collectedServerExhausted ||
      !data ||
      data.source === "arena_remote"
    ) {
      return;
    }
    if (collectedBlocks.length >= collectedCount) {
      setCollectedServerExhausted(true);
      return;
    }
    loadingMoreCollectedRef.current = true;
    setLoadingMoreCollected(true);
    const capturedKey = activeRequestKeyRef.current;
    const nextPage = loadedCollectedPageRef.current + 1;
    const params = new URLSearchParams({
      sort,
      visibility,
      origin,
      blocksPage: String(nextPage),
      blocksPer: String(DEFAULT_GRID_PAGE_SIZE),
    });
    const nextUrl = profileRouteKey(
      normalizedHandle || username,
      params.toString()
    );
    void fetchJsonRoute<ProfileResponse>(nextUrl)
      .then((nextPayload) => {
        if (activeRequestKeyRef.current !== capturedKey) return;
        const incoming = nextPayload?.collectedBlocks ?? [];
        const per = nextPayload?.blocksPer ?? DEFAULT_GRID_PAGE_SIZE;
        loadedCollectedPageRef.current = nextPage;
        const existingIds = new Set(collectedBlocks.map((b) => b.id));
        const uniqueAdded = incoming.filter((b) => !existingIds.has(b.id)).length;
        const nextTotal =
          nextPayload?.counts?.collectedBlocks ?? collectedCount;
        if (
          incoming.length < per ||
          uniqueAdded === 0 ||
          collectedBlocks.length + uniqueAdded >= nextTotal
        ) {
          setCollectedServerExhausted(true);
        }
        if (uniqueAdded > 0) {
          setData((prev) => {
            if (!prev) return prev;
            const prevCollected = prev.collectedBlocks ?? [];
            const seen = new Set(prevCollected.map((b) => b.id));
            const appended = incoming.filter((b) => !seen.has(b.id));
            return {
              ...prev,
              collectedBlocks:
                appended.length > 0
                  ? [...prevCollected, ...appended]
                  : prevCollected,
              counts: {
                ...prev.counts,
                collectedBlocks: nextTotal,
              },
            };
          });
          collectedBatch.loadMore();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (activeRequestKeyRef.current === capturedKey) {
          loadingMoreCollectedRef.current = false;
          setLoadingMoreCollected(false);
        }
      });
  };

  const hasMoreChannels =
    channelsBatch.hasMore ||
    (!channelsServerExhausted && Boolean(data?.channelsHasMore));
  const hasMoreBlocks =
    blocksBatch.hasMore ||
    (!blocksServerExhausted &&
      Boolean(data) &&
      (data?.source === "arena_remote" || Boolean(data?.mergedArenaRemote)
        ? Boolean(data?.remoteBlocksHasMore)
        : (data?.blocks.length ?? 0) < (data?.counts.blocks ?? 0)));
  const hasMoreCollected =
    collectedBatch.hasMore ||
    (!collectedServerExhausted &&
      Boolean(data) &&
      collectedBlocks.length < collectedCount);

  const isRemoteArenaProfile = data?.source === "arena_remote";
  const isArenaConnected = Boolean(arenaConnection?.connected);
  const isViewingOwnProfile = computeIsViewingOwnProfile(
    authenticated,
    authUser,
    data
  );
  const showFollowingTab =
    Boolean(data) && data?.user.username.toLowerCase() !== "arena-external";

  useEffect(() => {
    if (
      !authenticated ||
      !isArenaConnected ||
      !isViewingOwnProfile ||
      isRemoteArenaProfile ||
      !data?.user.username
    ) {
      return;
    }
    const handle = data.user.username;
    if (
      !consumeInitialDocumentRefresh(
        `profile:${handle.toLowerCase()}`,
        pathname
      )
    ) {
      return;
    }
    const controller = new AbortController();
    void runOwnerProfilePageRefreshSync({
      username: handle,
      authenticated,
      arenaConnected: isArenaConnected,
      signal: controller.signal,
    });
    return () => {
      controller.abort();
    };
  }, [
    authenticated,
    data?.user.username,
    isArenaConnected,
    isRemoteArenaProfile,
    isViewingOwnProfile,
    pathname,
  ]);

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-page-shell">
        {loading && !data ? (
          <div
            aria-busy="true"
            aria-label="Loading profile"
          >
            <section className="pb-6">
              <div className="space-y-3">
                <div className="h-3.5 w-28 rounded-[2px] bg-arena-surface" />
                <div className="h-9 w-64 max-w-full rounded-[2px] bg-arena-surface md:h-10" />
              </div>
              <div className="mt-7 grid grid-cols-1 gap-6 min-[521px]:grid-cols-2 lg:grid-cols-5">
                {Array.from({ length: 5 }).map((_, idx) => (
                  <div key={idx} className="space-y-2.5">
                    <div className="h-4 w-16 rounded-[2px] bg-arena-surface" />
                    <div className="space-y-1.5 border-l border-arena-border pl-2.5">
                      <div className="h-3.5 w-24 rounded-[2px] bg-arena-surface" />
                      <div className="h-3.5 w-20 rounded-[2px] bg-arena-surface" />
                      <div className="h-3.5 w-28 rounded-[2px] bg-arena-surface" />
                    </div>
                  </div>
                ))}
              </div>
            </section>
            <section className="pt-6">
              <div className="flex flex-col gap-6">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-5"
                  >
                    <div className="grid grid-cols-1 gap-5 min-[769px]:grid-cols-4 min-[769px]:items-center">
                      <div className="flex flex-col items-center gap-2 py-4">
                        <div className="h-5 w-36 rounded-[2px] bg-arena-surface" />
                        <div className="h-3.5 w-24 rounded-[2px] bg-arena-surface" />
                        <div className="h-3.5 w-20 rounded-[2px] bg-arena-surface" />
                      </div>
                      <div className="grid grid-cols-3 gap-4 min-[769px]:col-span-3">
                        <div className="aspect-square bg-arena-surface/60" />
                        <div className="aspect-square bg-arena-surface/60" />
                        <div className="aspect-square bg-arena-surface/60" />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        ) : dbUnavailable || error || !data ? (
          <section className="mx-auto my-12 max-w-lg rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-8">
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
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry</span>
              </button>
              <Link
                href="/"
                className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
              >
                Back to Feed
              </Link>
            </div>
          </section>
        ) : (
          <>
            {/* Subtle Live Are.na Profile Provenance Bar (No Bridge Detour) */}
            {isRemoteArenaProfile && (
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-4 py-2.5 text-xs">
                <span className="text-arena-fg-secondary">
                  Live Are.na profile · Browse channels directly or mirror any channel locally
                </span>
                {data.user.arenaUrl && (
                  <a
                    href={data.user.arenaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
                  >
                    <span>View on Are.na</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            )}

            {/* Profile Header */}
            <section className="pb-6">
              <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start">
                <div className="flex min-w-0 items-center gap-3.5">
                  {(() => {
                    const avatarSrc = resolveProfileAvatarSrc(
                      data.user.avatarPath,
                      data.user.avatarUrl
                    );
                    if (!avatarSrc) return null;
                    return (
                      <ProfileHeaderAvatar
                        key={avatarSrc}
                        src={avatarSrc}
                        label={data.user.fullName || data.user.username}
                      />
                    );
                  })()}
                  <div className="min-w-0 space-y-1.5">
                    <p className="arena-mono-axis truncate text-sm text-arena-fg-muted">
                      @{data.user.username}
                    </p>
                    <h1 className="arena-wrap-anywhere text-balance text-2xl font-medium tracking-tight text-arena-fg md:text-4xl">
                      {data.user.fullName || data.user.username}
                    </h1>
                  </div>
                </div>

                {isViewingOwnProfile && isArenaConnected ? (
                  <div className="flex flex-col items-start gap-1 self-start md:items-end md:self-auto">
                    <div className="flex shrink-0 items-center gap-2">
                      <a
                        href="https://www.are.na/settings"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-9 items-center gap-1 rounded-[var(--arena-radius-1)] px-2.5 text-[13px] font-medium text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
                      >
                        <span>Edit on Are.na</span>
                        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                      <button
                        type="button"
                        disabled={syncingArenaProfile}
                        onClick={() => void handleSyncArenaProfile()}
                        title="Sync profile from Are.na"
                        aria-label="Sync profile from Are.na"
                        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] text-arena-fg-muted transition-colors hover:bg-arena-surface hover:text-arena-fg disabled:opacity-50"
                      >
                        <RefreshCw
                          className={cn(
                            "h-3.5 w-3.5",
                            syncingArenaProfile &&
                              "animate-spin motion-reduce:animate-none"
                          )}
                          aria-hidden="true"
                        />
                      </button>
                    </div>
                    <SmoothBanner show={Boolean(arenaRefreshError)} bannerKey="arena-refresh-err">
                      {arenaRefreshError && (
                        <p role="alert" className="text-xs text-arena-private-fg">
                          {arenaRefreshError}
                        </p>
                      )}
                    </SmoothBanner>
                  </div>
                ) : isViewingOwnProfile && !isArenaConnected ? (
                  <button
                    type="button"
                    onClick={handleOpenEditProfile}
                    aria-haspopup="dialog"
                    aria-expanded={editProfileOpen}
                    className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 self-start rounded-[var(--arena-radius-1)] bg-arena-surface px-3.5 text-[13px] font-medium text-arena-fg-secondary transition-colors hover:bg-arena-surface-hover hover:text-arena-fg md:self-auto"
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Edit Profile</span>
                  </button>
                ) : null}
              </div>

              {/* Are.na Side-by-Side Underlined Columns: Info, View (with inline slide-down sub-options), Order, Origin */}
              <div className="mt-7 grid grid-cols-1 gap-6 min-[521px]:grid-cols-2 lg:grid-cols-[minmax(200px,1.5fr)_repeat(auto-fit,minmax(130px,1fr))]">
                {/* Info Column */}
                <div className="min-w-0">
                  <p className="mb-1.5 border-b border-arena-border pb-1 text-xs text-arena-fg-muted">
                    Info
                  </p>
                  <div className="space-y-2 border-l border-arena-border pl-2.5 text-[13px] leading-6">
                    {data.user.bio && (
                      <p className="arena-wrap-anywhere leading-relaxed text-arena-fg-secondary">
                        {data.user.bio}
                      </p>
                    )}
                    <dl className="space-y-1">
                      <div className="flex items-baseline justify-between gap-3 leading-6">
                        <dt className="text-arena-fg-muted">Joined</dt>
                        <dd className="arena-mono-axis text-arena-fg">
                          {formatJoinedDate(data.user.createdAt)}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3 leading-6">
                        <dt className="text-arena-fg-muted">Following</dt>
                        <dd className="arena-mono-axis text-arena-fg">
                          <Link
                            href={`/${encodeURIComponent(data.user.username)}/following`}
                            onClick={(e) => {
                              if (
                                !e.metaKey &&
                                !e.ctrlKey &&
                                !e.shiftKey &&
                                !e.altKey &&
                                e.button === 0 &&
                                showFollowingTab
                              ) {
                                e.preventDefault();
                                handleSelectTab("following");
                              }
                            }}
                            onPointerEnter={() => {
                              if (!showFollowingTab) return;
                              const isOwnConnected = Boolean(
                                isViewingOwnProfile && isArenaConnected
                              );
                              const p = new URLSearchParams({
                                page: "1",
                                per: "24",
                                relation: "following",
                              });
                              if (!isOwnConnected) p.set("username", data.user.username);
                              const key = followingRouteKey(p.toString());
                              scheduleRoutePrefetch(key, () =>
                                fetchJsonRoute<ArenaFollowingResponse>(key)
                              );
                            }}
                            className={cn(
                              "transition-colors hover:underline",
                              activeTab === "following" && "font-semibold"
                            )}
                          >
                            {(() => {
                              const count = resolveSocialCount(
                                liveSocialCounts?.following,
                                data.user.followingCount
                              );
                              return typeof count === "number" ? count : "—";
                            })()}
                          </Link>
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3 leading-6">
                        <dt className="text-arena-fg-muted">Followers</dt>
                        <dd className="arena-mono-axis text-arena-fg">
                          <Link
                            href={`/${encodeURIComponent(data.user.username)}/following?tab=followers`}
                            onClick={(e) => {
                              if (
                                !e.metaKey &&
                                !e.ctrlKey &&
                                !e.shiftKey &&
                                !e.altKey &&
                                e.button === 0 &&
                                showFollowingTab
                              ) {
                                e.preventDefault();
                                handleSelectTab("followers");
                              }
                            }}
                            onPointerEnter={() => {
                              if (!showFollowingTab) return;
                              const isOwnConnected = Boolean(
                                isViewingOwnProfile && isArenaConnected
                              );
                              const p = new URLSearchParams({
                                page: "1",
                                per: "24",
                                relation: "followers",
                              });
                              if (!isOwnConnected) p.set("username", data.user.username);
                              const key = followingRouteKey(p.toString());
                              scheduleRoutePrefetch(key, () =>
                                fetchJsonRoute<ArenaFollowingResponse>(key)
                              );
                            }}
                            className={cn(
                              "transition-colors hover:underline",
                              activeTab === "followers" && "font-semibold"
                            )}
                          >
                            {(() => {
                              const count = resolveSocialCount(
                                liveSocialCounts?.followers,
                                data.user.followerCount
                              );
                              return typeof count === "number" ? count : "—";
                            })()}
                          </Link>
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>

                {/* View Column */}
                {(() => {
                  const prefetchSocial = (
                    rel: ArenaSocialRelation,
                    type: FollowingFilter = "all"
                  ) => {
                    const isOwnConnected = Boolean(
                      isViewingOwnProfile && isArenaConnected
                    );
                    const params = new URLSearchParams({
                      page: "1",
                      per: "24",
                      relation: rel,
                    });
                    if (rel === "following" && type !== "all") {
                      params.set("type", type);
                    }
                    if (!isOwnConnected) {
                      params.set("username", data.user.username);
                    }
                    const key = followingRouteKey(params.toString());
                    scheduleRoutePrefetch(key, () =>
                      fetchJsonRoute<ArenaFollowingResponse>(key)
                    );
                  };

                  const prefetchProfile = (overrides: {
                    tab?: "channels" | "blocks" | "collected";
                    visibility?: VisibilityFilter;
                  }) => {
                    const key = profileRouteKey(
                      normalizedHandle || username,
                      buildProfileQueryString(overrides)
                    );
                    scheduleRoutePrefetch(key, () =>
                      fetchJsonRoute<ProfileResponse>(key)
                    );
                  };

                  return (
                    <ArenaFilterRail<ProfileTab>
                      label="View"
                      ariaLabel="Profile sections"
                      options={[
                        {
                          id: "channels",
                          label: "Channels",
                          count: data.counts.channels,
                          onPrefetch: () => prefetchProfile({ tab: "channels" }),
                          subAriaLabel: "Filter channels by visibility",
                          subValue: visibility,
                          onSubChange: handleSelectVisibility,
                          subOptions: [
                            {
                              id: "all",
                              label: "All",
                              onPrefetch: () =>
                                prefetchProfile({ tab: "channels", visibility: "all" }),
                            },
                            {
                              id: "open",
                              label: "Open",
                              onPrefetch: () =>
                                prefetchProfile({ tab: "channels", visibility: "open" }),
                            },
                            {
                              id: "closed",
                              label: "Closed",
                              onPrefetch: () =>
                                prefetchProfile({ tab: "channels", visibility: "closed" }),
                            },
                            {
                              id: "private",
                              label: "Private",
                              onPrefetch: () =>
                                prefetchProfile({ tab: "channels", visibility: "private" }),
                            },
                          ],
                        },
                        {
                          id: "blocks",
                          label: "Blocks",
                          count: data.counts.blocks,
                          onPrefetch: () => prefetchProfile({ tab: "blocks" }),
                        },
                        ...(isRemoteArenaProfile
                          ? []
                          : [
                              {
                                id: "collected" as const,
                                label: "Collected",
                                count: collectedCount,
                                onPrefetch: () =>
                                  prefetchProfile({ tab: "collected" }),
                              },
                            ]),
                        ...(showFollowingTab
                          ? [
                              {
                                id: "following" as const,
                                label: "Following",
                                count: resolveSocialCount(
                                  liveSocialCounts?.following,
                                  data.user.followingCount
                                ),
                                onPrefetch: () =>
                                  prefetchSocial("following", followingType),
                                subAriaLabel: "Filter following by type",
                                subValue: followingType,
                                onSubChange: handleSelectFollowingType,
                                subOptions: [
                                  {
                                    id: "all",
                                    label: "All",
                                    onPrefetch: () =>
                                      prefetchSocial("following", "all"),
                                  },
                                  {
                                    id: "User",
                                    label: "Users",
                                    onPrefetch: () =>
                                      prefetchSocial("following", "User"),
                                  },
                                  {
                                    id: "Channel",
                                    label: "Channels",
                                    onPrefetch: () =>
                                      prefetchSocial("following", "Channel"),
                                  },
                                  {
                                    id: "Group",
                                    label: "Groups",
                                    onPrefetch: () =>
                                      prefetchSocial("following", "Group"),
                                  },
                                ],
                              },
                              {
                                id: "followers" as const,
                                label: "Followers",
                                count: resolveSocialCount(
                                  liveSocialCounts?.followers,
                                  data.user.followerCount
                                ),
                                onPrefetch: () =>
                                  prefetchSocial("followers", "User"),
                              },
                            ]
                          : []),
                      ]}
                      value={activeTab}
                      onChange={handleSelectTab}
                    />
                  );
                })()}

                {/* Order Column */}
                <SmoothCollapse open={!isSocialTab} className="min-w-0">
                  <ArenaFilterRail<ProfileSortMode>
                    label="Order"
                    ariaLabel="Sort profile items"
                    options={[
                      { id: "updated", label: "Recently updated" },
                      { id: "alpha", label: "Alphabetical" },
                      { id: "connections", label: "Most connected" },
                    ]}
                    value={sort}
                    onChange={handleSelectSort}
                  />
                </SmoothCollapse>

                {/* Origin Column — glides away cleanly when viewing Following/Followers */}
                {!isRemoteArenaProfile && (
                  <SmoothCollapse open={!isSocialTab} className="min-w-0">
                    <ArenaFilterRail<OriginFilter>
                      label="Origin"
                      ariaLabel="Filter by origin"
                      options={[
                        { id: "all", label: "All" },
                        { id: "local", label: "Local" },
                        { id: "arena_bridged", label: "Are.na" },
                      ]}
                      value={origin}
                      onChange={handleSelectOrigin}
                    />
                  </SmoothCollapse>
                )}
              </div>
            </section>

            {/* Body — smooth overlapping cross-fade across all 5 unified profile views */}
            <SmoothViewStage
              viewKey={activeTab}
              dimmed={!isSocialTab && isRefreshing}
            >
              {activeTab === "following" || activeTab === "followers" ? (
                <FollowingWorkspace
                  embedded
                  username={data.user.username}
                  controlledRelation={
                    activeTab === "followers" ? "followers" : "following"
                  }
                  controlledType={followingType}
                  onCountsLoaded={setLiveSocialCounts}
                />
              ) : activeTab === "channels" ? (
                <section
                  aria-label="Profile channels"
                  aria-busy={isRefreshing || undefined}
                  className={cn(
                    "pt-6 transition-opacity duration-[200ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
                    isRefreshing && "opacity-65"
                  )}
                >
                  <SmoothBanner
                    show={Boolean(mirrorActionNotice)}
                    bannerKey="profile-mirror-notice"
                  >
                    {mirrorActionNotice && (
                      <p
                        role="status"
                        className="mb-4 rounded-[var(--arena-radius-1)] border border-arena-open-border bg-arena-open-bg px-3.5 py-2.5 text-xs text-arena-open-fg"
                      >
                        {mirrorActionNotice}
                      </p>
                    )}
                  </SmoothBanner>
                  <SmoothBanner
                    show={Boolean(mirrorActionError)}
                    bannerKey="profile-mirror-error"
                  >
                    {mirrorActionError && (
                      <p
                        role="alert"
                        className="mb-4 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                      >
                        {mirrorActionError}
                      </p>
                    )}
                  </SmoothBanner>
                {collaborativeChannelCount > 0 && (
                  <div
                    role="tablist"
                    aria-label="Filter profile channels by membership"
                    data-channel-ownership-filter="true"
                    className="mb-5 flex flex-wrap items-center gap-5 border-b border-arena-border pb-2 text-xs"
                  >
                    {(
                      [
                        {
                          id: "all" as const,
                          label: "All",
                          count: data.channels.length,
                        },
                        {
                          id: "owned" as const,
                          label: "Owned",
                          count: ownedChannelCount,
                        },
                        {
                          id: "collaborative" as const,
                          label: "Collaborative",
                          count: collaborativeChannelCount,
                        },
                      ] as const
                    ).map((opt) => {
                      const active = effectiveOwnershipFilter === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setOwnershipFilter(opt.id)}
                          className={cn(
                            "-mb-[9px] inline-flex cursor-pointer items-baseline gap-1.5 border-b-2 pb-2 transition-colors",
                            active
                              ? "border-arena-fg font-medium text-arena-fg"
                              : "border-transparent text-arena-fg-muted hover:text-arena-fg"
                          )}
                        >
                          <span>{opt.label}</span>
                          <span className="arena-mono-axis text-[11px] text-arena-fg-subtle">
                            {opt.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                {filteredProfileChannels.length === 0 ? (
                  <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-6 py-12 text-center">
                    <p className="text-sm text-arena-fg-secondary">
                      {effectiveOwnershipFilter === "owned"
                        ? "No owned channels match these filters."
                        : effectiveOwnershipFilter === "collaborative"
                          ? "No collaborative channels match these filters."
                          : isRemoteArenaProfile
                            ? "No public channels on Are.na."
                            : "No channels match these filters."}
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-6">
                    {visibleChannels.map((channel, channelIdx) => {
                      const isUnmirroredRemote =
                        channel.id.startsWith("arena-ch-") &&
                        channel.bridgeSyncMode === "none";
                      const isMirrored = Boolean(
                        mirroredChannelIds[channel.id] ||
                          (!channel.id.startsWith("arena-ch-") &&
                            channel.bridgeSyncMode !== "none")
                      );
                      const showMirrorFooter = Boolean(
                        isUnmirroredRemote ||
                          isRemoteArenaProfile ||
                          data.mergedArenaRemote ||
                          mirroredChannelIds[channel.id]
                      );
                      const isCollaboratorChannel = isProfileCollaboratorChannel(
                        channel,
                        data.user.username
                      );
                      const mirroring = mirroringChannelId === channel.id;
                      const channelSlugForHref = isUnmirroredRemote
                        ? channel.arenaSlug || channel.slug
                        : channel.slug;
                      const channelHref = `/${encodeURIComponent(channel.ownerUsername)}/${encodeURIComponent(channelSlugForHref)}`;
                      const previewBlocks = (channel.previewBlocks ?? []).slice(0, 3);
                      const relativeUpdated = formatRelativeTime(
                        channel.updatedAt || channel.createdAt
                      );

                      return (
                        <div
                          key={channel.id}
                          className={cn(
                            "group min-w-0 rounded-[var(--arena-radius-1)] border bg-arena-bg transition-colors duration-150",
                            VISIBILITY_BORDER[channel.visibility]
                          )}
                        >
                          <Link
                            href={channelHref}
                            {...createRoutePrefetchHandlers(
                              `${channelRouteKey(channel.arenaSlug || channel.slug)}?owner=${encodeURIComponent(channel.ownerUsername)}`
                            )}
                            className="block p-5"
                          >
                            <div className="grid grid-cols-1 gap-5 min-[769px]:grid-cols-4 min-[769px]:items-center">
                              {/* Col 1 (Left 1/4): Centered Channel Metadata */}
                              <div className="flex min-w-0 flex-col items-center justify-center text-center min-[769px]:px-2">
                                <h2
                                  className={cn(
                                    "arena-wrap-anywhere line-clamp-2 text-[19px] font-normal leading-snug tracking-tight",
                                    VISIBILITY_TEXT[channel.visibility]
                                  )}
                                >
                                  {channel.title}
                                </h2>
                                <p
                                  className={cn(
                                    "mt-2 flex max-w-full flex-wrap items-center justify-center gap-x-1 text-xs font-semibold",
                                    channel.visibility === "closed"
                                      ? "text-arena-fg-secondary"
                                      : VISIBILITY_TEXT[channel.visibility]
                                  )}
                                >
                                  <span className="truncate">
                                    by {channel.ownerUsername}
                                  </span>
                                  {isCollaboratorChannel && (
                                    <span
                                      data-collaborator-label="true"
                                      className="font-normal text-arena-fg-muted"
                                    >
                                      · Collaborator
                                    </span>
                                  )}
                                </p>
                                <p
                                  className={cn(
                                    "arena-mono-axis mt-0.5 text-xs",
                                    channel.visibility === "closed"
                                      ? "text-arena-fg-muted"
                                      : VISIBILITY_TEXT[channel.visibility]
                                  )}
                                >
                                  {channel.blockCount}{" "}
                                  {channel.blockCount === 1
                                    ? "block"
                                    : "blocks"}
                                </p>
                                <p
                                  className={cn(
                                    "mt-0.5 text-xs",
                                    channel.visibility === "closed"
                                      ? "text-arena-fg-muted"
                                      : VISIBILITY_TEXT[channel.visibility]
                                  )}
                                >
                                  {relativeUpdated}
                                </p>
                                {!isUnmirroredRemote &&
                                  channel.arenaChannelId &&
                                  channel.bridgeSyncMode !== "none" && (
                                    <MirroredStatusBadge
                                      compact
                                      mode={channel.bridgeSyncMode}
                                      className="mt-1"
                                    />
                                  )}
                              </div>

                              {/* Cols 2-4 (Right 3/4): 3-Block Horizontal Preview */}
                              <div className="grid grid-cols-3 gap-4 min-[769px]:col-span-3">
                                {[0, 1, 2].map((slot) => {
                                  const preview = previewBlocks[slot];
                                  if (!preview) {
                                    return (
                                      <div
                                        key={slot}
                                        aria-hidden="true"
                                        className="aspect-square bg-transparent"
                                      />
                                    );
                                  }

                                  const thumbUrl = toMediaUrl(
                                    preview.thumbFilePath ||
                                      preview.localFilePath
                                  );

                                  if (thumbUrl) {
                                    return (
                                      <div
                                        key={preview.id}
                                        className="flex aspect-square items-center justify-center overflow-hidden bg-transparent"
                                      >
                                        <ProgressiveBlockImage
                                          src={thumbUrl}
                                          blurSrc={preview.blurDataUrl}
                                          alt={preview.title || preview.type}
                                          priority={channelIdx < 3}
                                        />
                                      </div>
                                    );
                                  }

                                  return (
                                    <div
                                      key={preview.id}
                                      className="flex aspect-square flex-col justify-between overflow-hidden rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-4 text-left"
                                    >
                                      <p className="arena-wrap-anywhere line-clamp-6 text-xs leading-relaxed text-arena-fg-secondary">
                                        {preview.contentMd ||
                                          preview.title ||
                                          preview.type}
                                      </p>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          </Link>

                          {showMirrorFooter && (
                            <div className="flex items-center justify-end gap-2 border-t border-arena-border/70 px-5 py-2">
                              <MirrorChannelButton
                                isMirrored={isMirrored}
                                syncMode={
                                  mirroredChannelIds[channel.id]
                                    ? "pull_mirror"
                                    : channel.bridgeSyncMode
                                }
                                busy={mirroring}
                                size="compact"
                                label="Mirror channel"
                                onClick={() =>
                                  void handleMirrorRemoteChannel(
                                    channel,
                                    isMirrored
                                  )
                                }
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {hasMoreChannels && !loadingMoreChannels && (
                  <InfiniteScrollSentinel
                    className="mt-6"
                    onIntersect={handleLoadMoreChannels}
                    triggerKey={`${channelsBatch.visibleCount}:${filteredProfileChannels.length}:${effectiveOwnershipFilter}`}
                  />
                )}
              </section>
            ) : activeTab === "blocks" ? (
              <section
                aria-label="Profile authored blocks"
                aria-busy={isRefreshing || undefined}
                className={cn(
                  "pt-8 transition-opacity",
                  isRefreshing && "opacity-65"
                )}
              >
                {data.blocks.length === 0 ? (
                  <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-6 py-12 text-center">
                    <p className="text-sm text-arena-fg-secondary">
                      No authored blocks match these filters.
                    </p>
                    <Link
                      href="/"
                      className="mt-4 inline-flex items-center gap-1 text-[13px] font-medium text-arena-fg hover:underline"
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
                          onNavigateChannel={handleNavigateChannel}
                          onConnectionsChanged={reload}
                        />
                      ))}
                    </div>
                    {hasMoreBlocks && !loadingMoreBlocks && (
                      <InfiniteScrollSentinel
                        className="mt-6"
                        onIntersect={handleLoadMoreBlocks}
                        triggerKey={`${blocksBatch.visibleCount}:${data.blocks.length}`}
                      />
                    )}
                  </>
                )}
              </section>
            ) : (
              <section
                aria-label="Collected external blocks"
                aria-busy={isRefreshing || undefined}
                className={cn(
                  "pt-8 transition-opacity",
                  isRefreshing && "opacity-65"
                )}
              >
                {collectedBlocks.length === 0 ? (
                  <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-6 py-10 text-center">
                    <p className="text-sm text-arena-fg-secondary">
                      No collected blocks yet.
                    </p>
                    <Link
                      href="/?mode=explore"
                      className="mt-3.5 inline-flex h-9 items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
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
                          onNavigateChannel={handleNavigateChannel}
                          onConnectionsChanged={reload}
                        />
                      ))}
                    </div>
                    {hasMoreCollected && !loadingMoreCollected && (
                      <InfiniteScrollSentinel
                        className="mt-6"
                        onIntersect={handleLoadMoreCollected}
                        triggerKey={`${collectedBatch.visibleCount}:${collectedBlocks.length}`}
                      />
                    )}
                  </>
                )}
              </section>
            )}
            </SmoothViewStage>
          </>
        )}
      </main>

      {isViewingOwnProfile && !isArenaConnected && data && editProfileOpen && (
        <ProfileEditModal
          username={data.user.username}
          initialDisplayName={data.user.fullName || data.user.username || ""}
          onClose={() => setEditProfileOpen(false)}
          onSaved={handleProfileSaved}
        />
      )}
    </div>
  );
}
