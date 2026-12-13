"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Bell,
  Check,
  ChevronDown,
  ExternalLink,
  KeyRound,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sun,
  User,
  Users,
  X,
} from "lucide-react";
import { ArenaConnectModal } from "@/components/ArenaConnectModal";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { NewChannelModal } from "@/components/NewChannelModal";
import { useTheme } from "@/hooks/use-theme";
import { toMediaUrl } from "@/lib/media-url";
import {
  ARENA_THEME_METADATA,
  type ChannelVisibility,
} from "@/lib/tokens";
import type {
  ArenaNotificationItem,
  BlockSummary,
  BridgeJobStatus,
  ChannelSummary,
  FeedGroupItem,
  LocalSystemNotificationItem,
  NotificationsResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";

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

function formatRelativeTime(iso: string | number): string {
  const ms = typeof iso === "number" ? iso : new Date(iso).getTime();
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
  });
}

export interface TopBarProps {
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  onChannelCreated?: (channel: ChannelSummary) => void;
}

export function TopBar({
  searchQuery,
  onSearchChange,
  onChannelCreated,
}: TopBarProps) {
  const router = useRouter();
  const { theme, themePreference, isDark, toggleTheme } = useTheme();
  const { openBlockModal } = useLightboxNav();
  const {
    authenticated,
    user: authUser,
    arenaConnection,
    signOut,
    promptSignIn,
  } = useAuth();

  const [localQuery, setLocalQuery] = useState(searchQuery ?? "");
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [arenaModalOpen, setArenaModalOpen] = useState(false);

  // Instant search dropdown state
  const [searchFocused, setSearchFocused] = useState(false);
  const [previewChannels, setPreviewChannels] = useState<ChannelSummary[]>([]);
  const [previewBlocks, setPreviewBlocks] = useState<BlockSummary[]>([]);
  const [previewLoadedQuery, setPreviewLoadedQuery] = useState("");
  const searchBoxRef = useRef<HTMLDivElement>(null);

  // Activity / Notifications popover state
  const [activityOpen, setActivityOpen] = useState(false);
  const [activityGroups, setActivityGroups] = useState<FeedGroupItem[]>([]);
  const [bridgeJobs, setBridgeJobs] = useState<BridgeJobStatus[]>([]);
  const [arenaNotifications, setArenaNotifications] = useState<
    ArenaNotificationItem[]
  >([]);
  const [systemNotifications, setSystemNotifications] = useState<
    LocalSystemNotificationItem[]
  >([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [activityLoaded, setActivityLoaded] = useState(false);
  const activityRef = useRef<HTMLDivElement>(null);

  // Profile dropdown state
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);

  const isControlled = onSearchChange !== undefined;
  const activeQuery = isControlled ? (searchQuery ?? "") : localQuery;
  const trimmedQuery = activeQuery.trim();
  const showSearchDropdown = searchFocused && trimmedQuery.length > 0;
  const previewLoading =
    showSearchDropdown && previewLoadedQuery !== trimmedQuery;

  const effectiveUnreadCount =
    authenticated && arenaConnection?.connected ? unreadCount : 0;

  // Background unread count check for signed-in Are.na users
  useEffect(() => {
    if (!authenticated || !arenaConnection?.connected) {
      return;
    }
    let cancelled = false;
    fetch("/api/arena/notifications?limit=6", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: NotificationsResponse | null) => {
        if (cancelled || !data) return;
        setUnreadCount(data.arenaUnreadCount ?? 0);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [authenticated, arenaConnection?.connected]);

  // Debounced instant search preview
  useEffect(() => {
    if (!searchFocused || !trimmedQuery) return;
    let cancelled = false;

    const timer = window.setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(trimmedQuery)}&limit=6`, {
        cache: "no-store",
      })
        .then((res) => (res.ok ? res.json() : null))
        .then(
          (
            data: {
              channels?: ChannelSummary[];
              blocks?: BlockSummary[];
            } | null
          ) => {
            if (cancelled) return;
            setPreviewChannels((data?.channels ?? []).slice(0, 4));
            setPreviewBlocks((data?.blocks ?? []).slice(0, 4));
            setPreviewLoadedQuery(trimmedQuery);
          }
        )
        .catch(() => {
          if (!cancelled) {
            setPreviewChannels([]);
            setPreviewBlocks([]);
            setPreviewLoadedQuery(trimmedQuery);
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchFocused, trimmedQuery]);

  // Load notifications & recent activity when bell popover opens
  const loadActivityPopover = useCallback(async () => {
    try {
      const [notifData, feedData, syncData] = await Promise.all([
        authenticated
          ? fetch("/api/arena/notifications?limit=8", { cache: "no-store" })
              .then((res) => (res.ok ? res.json() : null))
              .catch(() => null)
          : Promise.resolve(null),
        fetch("/api/feed?limit=6", { cache: "no-store" })
          .then((res) => (res.ok ? res.json() : null))
          .catch(() => null),
        fetch("/api/bridge/sync", { cache: "no-store" })
          .then((res) => (res.ok ? res.json() : null))
          .catch(() => null),
      ]);

      const typedNotif = notifData as NotificationsResponse | null;
      if (typedNotif) {
        setArenaNotifications(typedNotif.arenaNotifications ?? []);
        setSystemNotifications((typedNotif.systemNotifications ?? []).slice(0, 4));
        setUnreadCount(typedNotif.arenaUnreadCount ?? 0);
      } else {
        setArenaNotifications([]);
        setSystemNotifications([]);
      }

      setActivityGroups(
        ((feedData as { groups?: FeedGroupItem[] } | null)?.groups ?? []).slice(
          0,
          5
        )
      );
      setBridgeJobs(
        ((syncData as { jobs?: BridgeJobStatus[] } | null)?.jobs ?? []).slice(
          0,
          4
        )
      );
    } finally {
      setActivityLoaded(true);
    }
  }, [authenticated]);

  useEffect(() => {
    if (!activityOpen) return;
    void loadActivityPopover();
  }, [activityOpen, loadActivityPopover]);

  // Dismiss dropdowns on click-outside or Escape
  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (searchBoxRef.current && !searchBoxRef.current.contains(target)) {
        setSearchFocused(false);
      }
      if (activityRef.current && !activityRef.current.contains(target)) {
        setActivityOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSearchFocused(false);
        setActivityOpen(false);
        setProfileOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const handleQueryInput = (nextValue: string) => {
    if (isControlled) {
      onSearchChange(nextValue);
    } else {
      setLocalQuery(nextValue);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSearchFocused(false);
    router.push(
      trimmedQuery ? `/search?q=${encodeURIComponent(trimmedQuery)}` : "/search"
    );
  };

  const handleChannelCreated = (channel: ChannelSummary) => {
    if (onChannelCreated) {
      onChannelCreated(channel);
    } else {
      router.push(`/${channel.ownerUsername}/${channel.slug}`);
    }
  };

  const handleMarkAllRead = async () => {
    if (!authenticated || markingAllRead) return;
    setMarkingAllRead(true);
    try {
      const res = await fetch("/api/arena/notifications/read", {
        method: "POST",
      });
      if (res.ok) {
        setUnreadCount(0);
        setArenaNotifications((prev) =>
          prev.map((item) => ({ ...item, isRead: true }))
        );
      }
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleMarkSingleRead = async (id: number) => {
    if (!authenticated) return;
    const res = await fetch(`/api/arena/notifications/${id}/read`, {
      method: "POST",
    });
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as {
        unreadCount?: number;
      } | null;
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
    }
  };

  const ownerUsername = authUser?.username ?? "local";
  const ownerDisplay = authUser?.fullName || `@${ownerUsername}`;
  const themeLabel =
    ARENA_THEME_METADATA.find((item) => item.id === themePreference)?.label ??
    theme;

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-arena-border bg-arena-bg/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-2.5 px-4 py-3 sm:gap-4 sm:px-6">
          {/* Left: Are.na Mark -> Feed */}
          <Link
            href="/"
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-base font-medium tracking-tight text-arena-fg"
          >
            <ArenaIcon name="ArenaLogo" size={14} label="loc.al" />
            <span className="hidden xs:inline sm:inline">loc.al</span>
          </Link>

          {/* Center: Global Search with Live Dropdown Preview */}
          <div
            ref={searchBoxRef}
            className="relative flex min-w-0 flex-1 items-center justify-center"
          >
            <form
              onSubmit={handleSearchSubmit}
              className="relative w-full max-w-lg"
              role="search"
            >
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-arena-fg-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={activeQuery}
                onFocus={() => setSearchFocused(true)}
                onChange={(e) => handleQueryInput(e.target.value)}
                placeholder="Search channels and blocks..."
                aria-label="Search loc.al channels and blocks"
                className="w-full rounded-[3px] border border-arena-border bg-arena-surface py-1.5 pr-8 pl-8 text-sm text-arena-fg placeholder:text-arena-fg-subtle transition-colors focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
              />
              {activeQuery && (
                <button
                  type="button"
                  onClick={() => handleQueryInput("")}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}

              {/* Live Search Preview Dropdown */}
              {showSearchDropdown && (
                <div
                  role="region"
                  aria-label="Instant search results"
                  className="absolute top-full right-0 left-0 z-50 mt-1.5 overflow-hidden rounded-[3px] border border-arena-border-strong bg-arena-bg shadow-lg"
                >
                  {previewLoading ? (
                    <p className="px-3.5 py-4 text-xs text-arena-fg-muted">
                      Searching &ldquo;{trimmedQuery}&rdquo;...
                    </p>
                  ) : previewChannels.length === 0 &&
                    previewBlocks.length === 0 ? (
                    <p className="px-3.5 py-4 text-xs text-arena-fg-muted">
                      No quick matches for &ldquo;{trimmedQuery}&rdquo;.
                    </p>
                  ) : (
                    <div className="max-h-[420px] divide-y divide-arena-border overflow-y-auto">
                      {previewChannels.length > 0 && (
                        <div className="py-1.5">
                          <p className="px-3.5 py-1 text-[10px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                            Channels
                          </p>
                          {previewChannels.map((ch) => (
                            <Link
                              key={ch.id}
                              href={`/${ch.ownerUsername}/${ch.slug}`}
                              onClick={() => setSearchFocused(false)}
                              className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs transition-colors hover:bg-arena-surface"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <span className={VISIBILITY_TEXT[ch.visibility]}>
                                  <ArenaIcon
                                    name={VISIBILITY_ICON[ch.visibility]}
                                    size={11}
                                  />
                                </span>
                                <span
                                  className={cn(
                                    "truncate font-medium",
                                    VISIBILITY_TEXT[ch.visibility]
                                  )}
                                >
                                  {ch.title}
                                </span>
                              </span>
                              <span className="arena-mono-axis shrink-0 text-[11px] text-arena-fg-muted">
                                {ch.blockCount}
                              </span>
                            </Link>
                          ))}
                        </div>
                      )}

                      {previewBlocks.length > 0 && (
                        <div className="py-1.5">
                          <p className="px-3.5 py-1 text-[10px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                            Blocks
                          </p>
                          {previewBlocks.map((block) => {
                            const thumb = toMediaUrl(
                              block.thumbFilePath || block.localFilePath
                            );
                            return (
                              <button
                                key={block.id}
                                type="button"
                                onClick={() => {
                                  setSearchFocused(false);
                                  openBlockModal(
                                    block.id,
                                    previewBlocks.map((b) => b.id)
                                  );
                                }}
                                className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2 text-left text-xs transition-colors hover:bg-arena-surface"
                              >
                                <span className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-[10px] text-arena-fg-muted">
                                  {thumb ? (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                      src={thumb}
                                      alt=""
                                      referrerPolicy="no-referrer"
                                      className="h-full w-full object-cover"
                                    />
                                  ) : (
                                    block.type.slice(0, 3)
                                  )}
                                </span>
                                <span className="min-w-0 flex-1 truncate font-medium text-arena-fg">
                                  {block.title ||
                                    block.contentMd?.slice(0, 48) ||
                                    `Untitled ${block.type}`}
                                </span>
                                <span className="shrink-0 text-[11px] text-arena-fg-muted">
                                  {block.type}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="border-t border-arena-border bg-arena-surface px-3.5 py-2">
                    <button
                      type="submit"
                      className="flex w-full cursor-pointer items-center justify-between text-xs font-medium text-arena-fg hover:underline"
                    >
                      <span className="truncate">
                        View all results for &ldquo;{trimmedQuery}&rdquo;
                      </span>
                      <ArrowRight
                        className="h-3.5 w-3.5 shrink-0"
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                </div>
              )}
            </form>
          </div>

          {/* Right: + New Channel, Bridge & Groups (desktop), Notifications Bell, Auth/Profile Controls */}
          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => {
                if (!authenticated) {
                  promptSignIn("create a new channel");
                  return;
                }
                setNewChannelOpen(true);
              }}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-fg bg-arena-fg px-2.5 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 sm:px-3"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">New Channel</span>
            </button>

            <Link
              href="/bridge"
              className="hidden shrink-0 whitespace-nowrap px-2 py-1.5 text-xs text-arena-fg-secondary transition-colors hover:text-arena-fg lg:inline-flex"
            >
              Bridge
            </Link>

            <Link
              href="/groups"
              className="hidden shrink-0 items-center gap-1.5 whitespace-nowrap px-2 py-1.5 text-xs text-arena-fg-secondary transition-colors hover:text-arena-fg lg:inline-flex"
            >
              <ArenaIcon name="Team" size={12} />
              <span>Groups</span>
            </Link>

            {/* Notifications & Activity Bell Popover */}
            <div ref={activityRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setActivityOpen((prev) => !prev);
                  setProfileOpen(false);
                }}
                aria-label={
                  effectiveUnreadCount > 0
                    ? `Notifications (${effectiveUnreadCount} unread)`
                    : "Notifications and recent activity"
                }
                aria-expanded={activityOpen}
                aria-haspopup="dialog"
                className={cn(
                  "relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-[3px] border p-2 text-arena-fg transition-colors",
                  activityOpen
                    ? "border-arena-border-strong bg-arena-surface"
                    : "border-arena-border bg-arena-bg hover:border-arena-border-strong hover:bg-arena-surface"
                )}
              >
                <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                {effectiveUnreadCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="arena-mono-axis absolute -top-1.5 -right-1.5 flex min-w-[16px] items-center justify-center rounded-[2px] bg-arena-notification px-1 text-[10px] font-medium leading-4 text-white"
                  >
                    {effectiveUnreadCount > 99 ? "99+" : effectiveUnreadCount}
                  </span>
                )}
              </button>

              {activityOpen && (
                <div
                  role="dialog"
                  aria-label="Notifications and recent activity"
                  className="absolute right-0 z-50 mt-1.5 w-[min(92vw,22rem)] overflow-hidden rounded-[3px] border border-arena-border-strong bg-arena-bg shadow-lg"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-arena-border px-3.5 py-2.5">
                    <span className="text-xs font-medium text-arena-fg">
                      Notifications
                      {effectiveUnreadCount > 0 && (
                        <span className="arena-mono-axis ml-1.5 text-[11px] text-arena-notification">
                          ({effectiveUnreadCount})
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-2.5">
                      {effectiveUnreadCount > 0 && (
                        <button
                          type="button"
                          disabled={markingAllRead}
                          onClick={() => void handleMarkAllRead()}
                          className="cursor-pointer text-[11px] text-arena-fg-muted hover:text-arena-fg hover:underline disabled:opacity-50"
                        >
                          {markingAllRead ? "Marking..." : "Mark all read"}
                        </button>
                      )}
                      <Link
                        href="/notifications"
                        onClick={() => setActivityOpen(false)}
                        className="text-[11px] font-medium text-arena-fg hover:underline"
                      >
                        View all
                      </Link>
                    </div>
                  </div>

                  <div className="max-h-96 divide-y divide-arena-border overflow-y-auto">
                    {!activityLoaded ? (
                      <p className="px-3.5 py-6 text-center text-xs text-arena-fg-muted">
                        Loading notifications...
                      </p>
                    ) : arenaNotifications.length === 0 &&
                      systemNotifications.length === 0 &&
                      activityGroups.length === 0 &&
                      bridgeJobs.length === 0 ? (
                      <p className="px-3.5 py-6 text-center text-xs text-arena-fg-muted">
                        No recent notifications or activity yet.
                      </p>
                    ) : (
                      <>
                        {/* Live Are.na Notifications */}
                        {arenaNotifications.length > 0 && (
                          <div>
                            <div className="bg-arena-surface/70 px-3.5 py-1.5 text-[10px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                              Are.na Notifications
                            </div>
                            <div className="divide-y divide-arena-border">
                              {arenaNotifications.slice(0, 6).map((item) => (
                                <div
                                  key={item.id}
                                  className={cn(
                                    "flex items-start justify-between gap-2 px-3.5 py-2.5 text-xs",
                                    !item.isRead && "bg-arena-surface/50"
                                  )}
                                >
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <p className="arena-wrap-anywhere leading-snug text-arena-fg-secondary">
                                      <span className="font-medium text-arena-fg">
                                        {item.actor.name}
                                      </span>{" "}
                                      {item.actionLabel}{" "}
                                      {item.targetTitle || item.itemTitle ? (
                                        <span className="font-medium text-arena-fg">
                                          {item.targetTitle || item.itemTitle}
                                        </span>
                                      ) : null}
                                    </p>
                                    {item.commentBody && (
                                      <p className="arena-wrap-anywhere line-clamp-2 border-l-2 border-arena-border pl-2 text-[11px] text-arena-fg-muted">
                                        {item.commentBody}
                                      </p>
                                    )}
                                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-arena-fg-subtle">
                                      <span className="arena-mono-axis">
                                        {formatRelativeTime(item.createdAt)}
                                      </span>
                                      {item.arenaUrl && (
                                        <a
                                          href={item.arenaUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="inline-flex items-center gap-0.5 hover:text-arena-fg hover:underline"
                                        >
                                          <span>Are.na</span>
                                          <ExternalLink
                                            className="h-2.5 w-2.5"
                                            aria-hidden="true"
                                          />
                                        </a>
                                      )}
                                    </div>
                                  </div>
                                  {!item.isRead && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleMarkSingleRead(item.id)
                                      }
                                      aria-label="Mark notification read"
                                      title="Mark read"
                                      className="mt-0.5 shrink-0 cursor-pointer rounded-[2px] border border-arena-border p-1 text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                                    >
                                      <Check
                                        className="h-3 w-3"
                                        aria-hidden="true"
                                      />
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Local System Events (Sync / Auto-Prune / Token) */}
                        {systemNotifications.length > 0 && (
                          <div>
                            <div className="bg-arena-surface/70 px-3.5 py-1.5 text-[10px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                              Sync &amp; Archive Events
                            </div>
                            <div className="divide-y divide-arena-border">
                              {systemNotifications.map((sys) => (
                                <Link
                                  key={sys.id}
                                  href={sys.href}
                                  onClick={() => setActivityOpen(false)}
                                  className="block px-3.5 py-2.5 text-xs transition-colors hover:bg-arena-surface"
                                >
                                  <p
                                    className={cn(
                                      "arena-wrap-anywhere font-medium",
                                      sys.severity === "error"
                                        ? "text-arena-private-fg"
                                        : sys.severity === "warning"
                                          ? "text-arena-alert"
                                          : "text-arena-fg"
                                    )}
                                  >
                                    {sys.title}
                                  </p>
                                  <p className="arena-wrap-anywhere mt-0.5 text-[11px] text-arena-fg-muted">
                                    {sys.detail}
                                  </p>
                                  <p className="arena-mono-axis mt-1 text-[10px] text-arena-fg-subtle">
                                    {formatRelativeTime(sys.createdAt)}
                                  </p>
                                </Link>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Local Channel Activity */}
                        {activityGroups.length > 0 && (
                          <div>
                            <div className="bg-arena-surface/70 px-3.5 py-1.5 text-[10px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                              Local Activity
                            </div>
                            <div className="divide-y divide-arena-border">
                              {activityGroups.map((group) => (
                                <Link
                                  key={group.id}
                                  href={`/${group.channel.ownerUsername}/${group.channel.slug}`}
                                  onClick={() => setActivityOpen(false)}
                                  className="block px-3.5 py-2.5 text-xs transition-colors hover:bg-arena-surface"
                                >
                                  <p className="arena-wrap-anywhere leading-snug text-arena-fg-secondary">
                                    <span className="font-medium text-arena-fg">
                                      {group.actorFullName || group.actorUsername}
                                    </span>{" "}
                                    connected{" "}
                                    <span className="arena-mono-axis">
                                      {group.connectedCount}
                                    </span>{" "}
                                    {group.connectedCount === 1
                                      ? "block"
                                      : "blocks"}{" "}
                                    to{" "}
                                    <span
                                      className={cn(
                                        "font-medium",
                                        VISIBILITY_TEXT[group.channel.visibility]
                                      )}
                                    >
                                      {group.channel.title}
                                    </span>
                                  </p>
                                  <p className="arena-mono-axis mt-1 text-[11px] text-arena-fg-subtle">
                                    {formatRelativeTime(group.latestConnectedAt)}
                                  </p>
                                </Link>
                              ))}
                            </div>
                          </div>
                        )}

                        {bridgeJobs.length > 0 && (
                          <div className="bg-arena-surface/60">
                            <div className="flex items-center justify-between px-3.5 py-1.5 text-[10px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                              <span>Bridge Jobs</span>
                              <Link
                                href="/bridge"
                                onClick={() => setActivityOpen(false)}
                                className="hover:text-arena-fg hover:underline"
                              >
                                Manage
                              </Link>
                            </div>
                            {bridgeJobs.map((job) => (
                              <Link
                                key={job.jobId}
                                href="/bridge"
                                onClick={() => setActivityOpen(false)}
                                className="flex items-center justify-between gap-2 border-t border-arena-border px-3.5 py-2 text-xs transition-colors hover:bg-arena-surface"
                              >
                                <span className="min-w-0 truncate text-arena-fg-secondary">
                                  {job.name}
                                </span>
                                <span className="arena-mono-axis shrink-0 text-[11px] capitalize text-arena-fg-muted">
                                  {job.state}
                                </span>
                              </Link>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Guest Auth Links OR Signed-In Profile Menu */}
            {!authenticated || !authUser ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleTheme}
                  aria-label={`Cycle theme (current: ${themeLabel})`}
                  title={`Theme: ${themeLabel}`}
                  className="inline-flex shrink-0 cursor-pointer items-center justify-center rounded-[3px] border border-arena-border bg-arena-bg p-2 text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
                >
                  {isDark ? (
                    <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
                <Link
                  href="/settings"
                  aria-label="Appearance and settings"
                  title="Settings & Themes"
                  className="inline-flex shrink-0 items-center justify-center rounded-[3px] border border-arena-border bg-arena-bg p-2 text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:bg-arena-surface hover:text-arena-fg"
                >
                  <Settings className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
                <Link
                  href="/login"
                  className="inline-flex shrink-0 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface sm:px-3"
                >
                  Sign in
                </Link>
                <Link
                  href="/setup"
                  className="hidden shrink-0 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-surface px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg sm:inline-flex"
                >
                  Setup
                </Link>
              </div>
            ) : (
              <div ref={profileRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setProfileOpen((prev) => !prev);
                    setActivityOpen(false);
                  }}
                  aria-label="Profile menu"
                  aria-expanded={profileOpen}
                  aria-haspopup="menu"
                  className={cn(
                    "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-[3px] border px-2.5 py-1.5 text-xs font-medium text-arena-fg transition-colors",
                    profileOpen
                      ? "border-arena-border-strong bg-arena-surface"
                      : "border-arena-border bg-arena-bg hover:border-arena-border-strong hover:bg-arena-surface"
                  )}
                >
                  <User className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="hidden max-w-[110px] truncate xl:inline">
                    {ownerDisplay}
                  </span>
                  <ChevronDown
                    className="h-3 w-3 text-arena-fg-muted"
                    aria-hidden="true"
                  />
                </button>

                {profileOpen && (
                  <div
                    role="menu"
                    aria-label="Profile options"
                    className="absolute right-0 z-50 mt-1.5 w-64 rounded-[3px] border border-arena-border-strong bg-arena-bg py-1 shadow-lg"
                  >
                    <div className="border-b border-arena-border px-3.5 py-2">
                      <p className="truncate text-xs font-medium text-arena-fg">
                        {ownerDisplay}
                      </p>
                      <p className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
                        @{ownerUsername}
                        {authUser.role === "admin" ? " · admin" : ""}
                      </p>
                      {arenaConnection?.connected && (
                        <p className="arena-mono-axis mt-0.5 truncate text-[10px] text-arena-open-fg">
                          Are.na @{arenaConnection.arenaUsername || "connected"}{" "}
                          ({arenaConnection.scope})
                        </p>
                      )}
                    </div>

                    <Link
                      role="menuitem"
                      href={`/${encodeURIComponent(ownerUsername)}`}
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
                    >
                      <User
                        className="h-3.5 w-3.5 text-arena-fg-muted"
                        aria-hidden="true"
                      />
                      <span>Profile Index</span>
                    </Link>

                    <Link
                      role="menuitem"
                      href={`/${encodeURIComponent(ownerUsername)}/following`}
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
                    >
                      <Users
                        className="h-3.5 w-3.5 text-arena-fg-muted"
                        aria-hidden="true"
                      />
                      <span>Following</span>
                    </Link>

                    <Link
                      role="menuitem"
                      href="/groups"
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface lg:hidden"
                    >
                      <ArenaIcon name="Team" size={13} />
                      <span>Are.na Groups</span>
                    </Link>

                    <Link
                      role="menuitem"
                      href="/bridge"
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface lg:hidden"
                    >
                      <ArrowRight
                        className="h-3.5 w-3.5 text-arena-fg-muted"
                        aria-hidden="true"
                      />
                      <span>Are.na Bridge</span>
                    </Link>

                    <Link
                      role="menuitem"
                      href="/notifications"
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Bell
                          className="h-3.5 w-3.5 text-arena-fg-muted"
                          aria-hidden="true"
                        />
                        <span>Notifications</span>
                      </span>
                      {effectiveUnreadCount > 0 && (
                        <span className="arena-mono-axis text-[11px] font-medium text-arena-notification">
                          {effectiveUnreadCount}
                        </span>
                      )}
                    </Link>

                    <div className="my-1 border-t border-arena-border" />

                    <Link
                      role="menuitem"
                      href="/settings"
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
                    >
                      <Settings
                        className="h-3.5 w-3.5 text-arena-fg-muted"
                        aria-hidden="true"
                      />
                      <span>Settings &amp; Themes</span>
                    </Link>

                    <Link
                      role="menuitem"
                      href="/settings/sync"
                      onClick={() => setProfileOpen(false)}
                      className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
                    >
                      <RefreshCw
                        className="h-3.5 w-3.5 text-arena-fg-muted"
                        aria-hidden="true"
                      />
                      <span>Sync &amp; Archive</span>
                    </Link>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProfileOpen(false);
                        setArenaModalOpen(true);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-left text-xs text-arena-fg transition-colors hover:bg-arena-surface"
                    >
                      <span className="inline-flex items-center gap-2">
                        <KeyRound
                          className="h-3.5 w-3.5 text-arena-fg-muted"
                          aria-hidden="true"
                        />
                        <span>Are.na Connection</span>
                      </span>
                      <span className="arena-mono-axis text-[10px] text-arena-fg-muted">
                        {arenaConnection?.connected ? "Connected" : "Connect"}
                      </span>
                    </button>

                    <div className="my-1 border-t border-arena-border" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={toggleTheme}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-left text-xs text-arena-fg transition-colors hover:bg-arena-surface"
                    >
                      <span className="inline-flex items-center gap-2">
                        {isDark ? (
                          <Sun
                            className="h-3.5 w-3.5 text-arena-fg-muted"
                            aria-hidden="true"
                          />
                        ) : (
                          <Moon
                            className="h-3.5 w-3.5 text-arena-fg-muted"
                            aria-hidden="true"
                          />
                        )}
                        <span>Cycle Theme</span>
                      </span>
                      <span className="arena-mono-axis text-[11px] capitalize text-arena-fg-muted">
                        {themePreference === "twilight"
                          ? `twilight (${theme})`
                          : themeLabel}
                      </span>
                    </button>

                    <div className="my-1 border-t border-arena-border" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProfileOpen(false);
                        void signOut();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2 px-3.5 py-2 text-left text-xs text-arena-fg-secondary transition-colors hover:bg-arena-surface hover:text-arena-private-fg"
                    >
                      <LogOut
                        className="h-3.5 w-3.5 text-arena-fg-muted"
                        aria-hidden="true"
                      />
                      <span>Sign out</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <NewChannelModal
        open={newChannelOpen}
        onClose={() => setNewChannelOpen(false)}
        onCreated={handleChannelCreated}
      />

      <ArenaConnectModal
        open={arenaModalOpen}
        onClose={() => setArenaModalOpen(false)}
        onSynced={() => router.refresh()}
      />
    </>
  );
}
