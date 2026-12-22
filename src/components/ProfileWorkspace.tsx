"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Download, ExternalLink, Pencil, RefreshCw } from "lucide-react";
import { useChromeChannelCreated } from "@/components/AppChrome";
import { ArenaFilterRail } from "@/components/ArenaFilterRail";
import { useAuth } from "@/components/AuthProvider";
import { BlockCard } from "@/components/BlockCard";
import { EditToggleModal } from "@/components/EditToggleModal";
import {
  InfiniteScrollSentinel,
  useInfiniteScrollBatch,
} from "@/components/InfiniteScrollSentinel";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { formatRelativeTime } from "@/components/settings/settings-types";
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
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  BlockOrigin,
  BlockSummary,
  ChannelSummary,
  ProfileResponse,
  ProfileSortMode,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { subscribeVaultMutation } from "@/lib/vault-events";

type ProfileTab = "channels" | "blocks" | "collected";
type VisibilityFilter = "all" | ChannelVisibility;
type OriginFilter = "all" | BlockOrigin;

function formatJoinedDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { month: "short", year: "numeric" });
}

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
}

export function ProfileWorkspace({ username }: ProfileWorkspaceProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { openBlockModal } = useLightboxNav();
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
      blocksPage: "1",
      blocksPer: String(DEFAULT_GRID_PAGE_SIZE),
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
  const [prevNavState, setPrevNavState] = useState({ routeKey, username });
  const [reloadTick, setReloadTick] = useState(0);
  const [dbUnavailable, setDbUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canInspectOnBridge, setCanInspectOnBridge] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [mirroringChannelId, setMirroringChannelId] = useState<string | null>(null);
  const [mirrorActionNotice, setMirrorActionNotice] = useState<string | null>(null);
  const [mirrorActionError, setMirrorActionError] = useState<string | null>(null);
  const [loadingMoreBlocks, setLoadingMoreBlocks] = useState(false);
  const [loadingMoreCollected, setLoadingMoreCollected] = useState(false);
  const [blocksServerExhausted, setBlocksServerExhausted] = useState(false);
  const [collectedServerExhausted, setCollectedServerExhausted] = useState(false);
  const activeRequestKeyRef = useRef<string>(`${routeKey}|0`);
  const loadedBlocksPageRef = useRef<number>(1);
  const loadedCollectedPageRef = useRef<number>(1);
  const loadingMoreBlocksRef = useRef<boolean>(false);
  const loadingMoreCollectedRef = useRef<boolean>(false);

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

  const handleOpenEditProfile = () => {
    setEditProfileOpen(true);
  };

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
      setCanInspectOnBridge(false);
    }
    if (usernameChanged) {
      setMirrorActionNotice(null);
      setMirrorActionError(null);
      setEditProfileOpen(false);
    }
  }

  const requestKey = `${routeKey}|${reloadTick}`;
  const loading = loadedKey !== requestKey;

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
    loadedBlocksPageRef.current = 1;
    loadedCollectedPageRef.current = 1;
    loadingMoreBlocksRef.current = false;
    loadingMoreCollectedRef.current = false;

    const applyProfile = (profile: ProfileResponse) => {
      if (cancelled || !profile?.user) return;
      const per = profile.blocksPer ?? DEFAULT_GRID_PAGE_SIZE;
      const collectedList = profile.collectedBlocks ?? [];
      const totalCollected =
        profile.counts.collectedBlocks ?? collectedList.length;
      setDbUnavailable(false);
      setError(null);
      setCanInspectOnBridge(false);
      setData(profile);
      setLoadedKey(currentKey);
      setLoadingMoreBlocks(false);
      setLoadingMoreCollected(false);
      setBlocksServerExhausted(
        profile.blocks.length >= profile.counts.blocks ||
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

  const handleLoadMoreBlocks = () => {
    if (blocksBatch.hasMore) {
      blocksBatch.loadMore();
      return;
    }
    if (
      loadingMoreBlocksRef.current ||
      blocksServerExhausted ||
      !data ||
      data.source === "arena_remote"
    ) {
      return;
    }
    const total = data.counts.blocks;
    if (data.blocks.length >= total) {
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
          incoming.length < per ||
          uniqueAdded === 0 ||
          data.blocks.length + uniqueAdded >= nextTotal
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
              counts: {
                ...prev.counts,
                blocks: nextTotal,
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

  const hasMoreBlocks =
    blocksBatch.hasMore ||
    (!blocksServerExhausted &&
      Boolean(data) &&
      (data?.blocks.length ?? 0) < (data?.counts.blocks ?? 0));
  const hasMoreCollected =
    collectedBatch.hasMore ||
    (!collectedServerExhausted &&
      Boolean(data) &&
      collectedBlocks.length < collectedCount);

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
            <section className="pb-6">
              <div className="flex flex-col justify-between gap-4 md:flex-row md:items-start">
                <div className="min-w-0 space-y-1.5">
                  <p className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                    @{data.user.username}
                  </p>
                  <h1 className="arena-wrap-anywhere text-balance text-2xl font-medium tracking-tight text-arena-fg md:text-4xl">
                    {data.user.fullName || data.user.username}
                  </h1>
                </div>

                {isViewingOwnProfile && (
                  <button
                    type="button"
                    onClick={handleOpenEditProfile}
                    aria-haspopup="dialog"
                    aria-expanded={editProfileOpen}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 self-start rounded-[3px] bg-arena-surface px-3.5 py-2 text-xs font-medium text-arena-fg-secondary transition-colors hover:bg-arena-surface-hover hover:text-arena-fg md:self-auto"
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Edit Profile</span>
                  </button>
                )}
              </div>

              {/* Are.na Side-by-Side Underlined Columns: Info, View, Order, Visibility, Origin */}
              <div className="mt-7 grid grid-cols-1 gap-6 min-[521px]:grid-cols-2 lg:grid-cols-[minmax(200px,1.5fr)_repeat(auto-fit,minmax(130px,1fr))]">
                {/* Info Column */}
                <div className="min-w-0">
                  <p className="mb-2 border-b border-arena-border pb-1.5 text-xs text-arena-fg-muted">
                    Info
                  </p>
                  <div className="space-y-2 border-l border-arena-border pl-2.5 text-xs">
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
                          {typeof data.user.followingCount === "number"
                            ? data.user.followingCount
                            : "—"}
                        </dd>
                      </div>
                      <div className="flex items-baseline justify-between gap-3 leading-6">
                        <dt className="text-arena-fg-muted">Followers</dt>
                        <dd className="arena-mono-axis text-arena-fg">
                          {typeof data.user.followerCount === "number"
                            ? data.user.followerCount
                            : "—"}
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>

                {/* View Column */}
                <ArenaFilterRail<ProfileTab | "following">
                  label="View"
                  ariaLabel="Profile sections"
                  options={[
                    {
                      id: "channels",
                      label: "Channels",
                      count: data.counts.channels,
                    },
                    ...(isRemoteArenaProfile
                      ? []
                      : [
                          {
                            id: "blocks" as const,
                            label: "Blocks",
                            count: data.counts.blocks,
                          },
                          {
                            id: "collected" as const,
                            label: "Collected",
                            count: collectedCount,
                          },
                        ]),
                    ...(showFollowingTab
                      ? [
                          {
                            id: "following" as const,
                            label: "Following",
                            href: `/${encodeURIComponent(data.user.username)}/following`,
                          },
                        ]
                      : []),
                  ]}
                  value={activeTab}
                  onChange={(nextTab) => {
                    if (nextTab === "following") return;
                    updateUrlParams({
                      tab: nextTab === "channels" ? null : nextTab,
                    });
                  }}
                />

                {/* Order Column */}
                <ArenaFilterRail<ProfileSortMode>
                  label="Order"
                  ariaLabel="Sort profile items"
                  options={[
                    { id: "updated", label: "Recently updated" },
                    { id: "alpha", label: "Alphabetical" },
                    { id: "connections", label: "Most connected" },
                  ]}
                  value={sort}
                  onChange={(nextSort) =>
                    updateUrlParams({
                      sort: nextSort === "updated" ? null : nextSort,
                    })
                  }
                />

                {/* Visibility Column (Channels tab) */}
                {activeTab === "channels" && (
                  <ArenaFilterRail<VisibilityFilter>
                    label="Visibility"
                    ariaLabel="Filter by visibility"
                    options={[
                      { id: "all", label: "All" },
                      { id: "open", label: "Open" },
                      { id: "closed", label: "Closed" },
                      { id: "private", label: "Private" },
                    ]}
                    value={visibility}
                    onChange={(nextVis) =>
                      updateUrlParams({
                        visibility: nextVis === "all" ? null : nextVis,
                      })
                    }
                  />
                )}

                {/* Origin Column */}
                {!isRemoteArenaProfile && (
                  <ArenaFilterRail<OriginFilter>
                    label="Origin"
                    ariaLabel="Filter by origin"
                    options={[
                      { id: "all", label: "All" },
                      { id: "local", label: "Local" },
                      { id: "arena_bridged", label: "Are.na" },
                    ]}
                    value={origin}
                    onChange={(nextOrigin) =>
                      updateUrlParams({
                        origin: nextOrigin === "all" ? null : nextOrigin,
                      })
                    }
                  />
                )}
              </div>
            </section>

            {/* Body */}
            {activeTab === "channels" || isRemoteArenaProfile ? (
              <section aria-label="Profile channels" className="pt-6">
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
                  <div className="flex flex-col gap-6">
                    {visibleChannels.map((channel, channelIdx) => {
                      const mirroring = mirroringChannelId === channel.id;
                      const channelHref = isRemoteArenaProfile
                        ? `/bridge?q=${encodeURIComponent(
                            `${channel.ownerUsername}/${channel.arenaSlug || channel.slug}`
                          )}`
                        : `/${encodeURIComponent(channel.ownerUsername)}/${encodeURIComponent(channel.slug)}`;
                      const previewBlocks = (channel.previewBlocks ?? []).slice(0, 3);
                      const relativeUpdated = formatRelativeTime(
                        channel.updatedAt || channel.createdAt
                      );

                      return (
                        <div
                          key={channel.id}
                          className={cn(
                            "group min-w-0 rounded-[var(--arena-radius-1)] border bg-arena-bg transition-colors hover:border-arena-border-strong",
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
                            className="block p-5"
                          >
                            <div className="grid grid-cols-1 gap-5 min-[769px]:grid-cols-4 min-[769px]:items-center">
                              {/* Col 1 (Left 1/4): Centered Channel Metadata */}
                              <div className="flex min-w-0 flex-col items-center justify-center text-center min-[769px]:px-2">
                                <h2
                                  className={cn(
                                    "arena-wrap-anywhere line-clamp-2 text-lg font-normal leading-snug tracking-tight",
                                    VISIBILITY_TEXT[channel.visibility]
                                  )}
                                >
                                  {channel.title}
                                </h2>
                                <p
                                  className={cn(
                                    "mt-2 max-w-full truncate text-xs font-semibold",
                                    channel.visibility === "closed"
                                      ? "text-arena-fg-secondary"
                                      : VISIBILITY_TEXT[channel.visibility]
                                  )}
                                >
                                  by {channel.ownerUsername}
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
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                          src={thumbUrl}
                                          alt={preview.title || preview.type}
                                          loading={channelIdx < 3 ? "eager" : "lazy"}
                                          decoding="async"
                                          referrerPolicy="no-referrer"
                                          className="max-h-full max-w-full object-contain"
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
          </>
        )}
      </main>

      {isViewingOwnProfile && data && editProfileOpen && (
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
