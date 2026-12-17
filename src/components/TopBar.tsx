"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence } from "motion/react";
import {
  Archive,
  ArrowRight,
  Bell,
  Check,
  ExternalLink,
  FolderPlus,
  HardDrive,
  KeyRound,
  LogOut,
  Moon,
  PanelTop,
  Plus,
  PlusSquare,
  RefreshCw,
  Search,
  Settings,
  Sun,
  User,
  Users,
  X,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { useVaultOverlay } from "@/components/VaultOverlayProvider";
import { useTheme } from "@/hooks/use-theme";
import { toMediaUrl } from "@/lib/media-url";
import { glassPopoverUpVariants, glassPopoverVariants } from "@/lib/motion";
import {
  createRoutePrefetchHandlers,
  invalidateRouteCache,
  profileRouteKey,
  safeReadJson,
} from "@/lib/route-cache";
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

const AddBlockModal = dynamic(
  () => import("@/components/AddBlockModal").then((m) => m.AddBlockModal),
  { ssr: false }
);

const NewChannelModal = dynamic(
  () => import("@/components/NewChannelModal").then((m) => m.NewChannelModal),
  { ssr: false }
);

const ArenaConnectModal = dynamic(
  () =>
    import("@/components/ArenaConnectModal").then((m) => m.ArenaConnectModal),
  { ssr: false }
);

const UNREAD_COUNT_TTL_MS = 60_000;
const unreadCountCache = new Map<
  string,
  { count: number; fetchedAt: number }
>();

export interface TopBarShortcutsHandle {
  focusSearch: () => boolean;
  openAddBlock: () => void;
  openNewChannel: () => void;
  openArenaConnect: () => void;
}

export interface TopBarProps {
  shortcutsRef?: React.RefObject<TopBarShortcutsHandle | null>;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  defaultChannelId?: string | null;
  onChannelCreated?: (channel: ChannelSummary) => void;
}

export function TopBar({
  shortcutsRef,
  searchQuery,
  onSearchChange,
  defaultChannelId = null,
  onChannelCreated,
}: TopBarProps) {
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  const isBridgeActive =
    pathname === "/bridge" || pathname.startsWith("/bridge/");
  const isOfflineActive =
    pathname === "/offline" || pathname.startsWith("/offline/");
  const isGroupsActive =
    pathname === "/groups" || pathname.startsWith("/groups/");
  const { theme, themePreference, isDark, toggleTheme } = useTheme();
  const { openBlockModal } = useLightboxNav();
  const { openSplash, counts: vaultCounts } = useVaultOverlay();
  const {
    authenticated,
    user: authUser,
    arenaConnection,
    signOut,
    promptSignIn,
  } = useAuth();

  const [localQuery, setLocalQuery] = useState(searchQuery ?? "");
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [addBlockOpen, setAddBlockOpen] = useState(false);
  const [desktopCreateOpen, setDesktopCreateOpen] = useState(false);
  const [mobileCreateOpen, setMobileCreateOpen] = useState(false);
  const [arenaModalOpen, setArenaModalOpen] = useState(false);
  const desktopCreateRef = useRef<HTMLDivElement>(null);

  // Instant search dropdown state
  const [searchFocused, setSearchFocused] = useState(false);
  const [previewChannels, setPreviewChannels] = useState<ChannelSummary[]>([]);
  const [previewBlocks, setPreviewBlocks] = useState<BlockSummary[]>([]);
  const [previewLoadedQuery, setPreviewLoadedQuery] = useState("");
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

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

  // Profile dropdown state (desktop header & mobile bottom dock sheet)
  const [profileOpen, setProfileOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);

  const isControlled = onSearchChange !== undefined;
  const activeQuery = isControlled ? (searchQuery ?? "") : localQuery;
  const trimmedQuery = activeQuery.trim();
  const showSearchDropdown = searchFocused && trimmedQuery.length > 0;
  const previewLoading =
    showSearchDropdown && previewLoadedQuery !== trimmedQuery;

  const effectiveUnreadCount =
    authenticated && arenaConnection?.connected ? unreadCount : 0;

  const unreadCacheUserKey = authUser?.id ?? null;

  // Background unread count check for signed-in Are.na users (60s client TTL cache keyed by user ID)
  useEffect(() => {
    if (!authenticated || !arenaConnection?.connected || !unreadCacheUserKey) {
      return;
    }

    const cached = unreadCountCache.get(unreadCacheUserKey);
    const now = Date.now();
    if (cached && now - cached.fetchedAt < UNREAD_COUNT_TTL_MS) {
      const timer = window.setTimeout(() => {
        setUnreadCount(cached.count);
      }, 0);
      return () => window.clearTimeout(timer);
    }

    let cancelled = false;
    fetch("/api/arena/notifications?limit=6", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: NotificationsResponse | null) => {
        if (cancelled || !data) return;
        const nextCount = data.arenaUnreadCount ?? 0;
        unreadCountCache.set(unreadCacheUserKey, {
          count: nextCount,
          fetchedAt: Date.now(),
        });
        setUnreadCount(nextCount);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [authenticated, arenaConnection?.connected, unreadCacheUserKey]);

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
        const nextUnread = typedNotif.arenaUnreadCount ?? 0;
        setArenaNotifications(typedNotif.arenaNotifications ?? []);
        setSystemNotifications((typedNotif.systemNotifications ?? []).slice(0, 4));
        setUnreadCount(nextUnread);
        if (unreadCacheUserKey) {
          unreadCountCache.set(unreadCacheUserKey, {
            count: nextUnread,
            fetchedAt: Date.now(),
          });
        }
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
  }, [authenticated, unreadCacheUserKey]);

  useEffect(() => {
    if (!activityOpen) return;
    void loadActivityPopover();
  }, [activityOpen, loadActivityPopover]);

  const anyMenuOpen =
    searchFocused ||
    activityOpen ||
    profileOpen ||
    desktopCreateOpen ||
    mobileMenuOpen ||
    mobileCreateOpen;

  // Close open popovers cleanly on route navigation so menus never linger or snap mid-transition
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    if (searchFocused) setSearchFocused(false);
    if (activityOpen) setActivityOpen(false);
    if (profileOpen) setProfileOpen(false);
    if (desktopCreateOpen) setDesktopCreateOpen(false);
    if (mobileMenuOpen) setMobileMenuOpen(false);
    if (mobileCreateOpen) setMobileCreateOpen(false);
  }

  // Dismiss dropdowns on click-outside or Escape (only attached when a menu is open)
  useEffect(() => {
    if (!anyMenuOpen) return;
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
      if (
        desktopCreateRef.current &&
        !desktopCreateRef.current.contains(target)
      ) {
        setDesktopCreateOpen(false);
      }
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(target)) {
        setMobileMenuOpen(false);
        setMobileCreateOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSearchFocused(false);
        setActivityOpen(false);
        setProfileOpen(false);
        setDesktopCreateOpen(false);
        setMobileMenuOpen(false);
        setMobileCreateOpen(false);
        return;
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [anyMenuOpen]);

  useEffect(() => {
    if (!shortcutsRef) return;
    shortcutsRef.current = {
      focusSearch: () => {
        if (searchInputRef.current && searchInputRef.current.offsetParent !== null) {
          searchInputRef.current.focus();
          setSearchFocused(true);
          return true;
        }
        return false;
      },
      openAddBlock: () => {
        setDesktopCreateOpen(false);
        setMobileCreateOpen(false);
        setProfileOpen(false);
        setActivityOpen(false);
        setSearchFocused(false);
        setAddBlockOpen(true);
      },
      openNewChannel: () => {
        setMobileMenuOpen(false);
        setMobileCreateOpen(false);
        setDesktopCreateOpen(false);
        setProfileOpen(false);
        setActivityOpen(false);
        setSearchFocused(false);
        if (!authenticated) {
          promptSignIn("create a new channel");
          return;
        }
        setNewChannelOpen(true);
      },
      openArenaConnect: () => {
        setMobileMenuOpen(false);
        setMobileCreateOpen(false);
        setDesktopCreateOpen(false);
        setProfileOpen(false);
        setActivityOpen(false);
        setSearchFocused(false);
        setArenaModalOpen(true);
      },
    };
    return () => {
      shortcutsRef.current = null;
    };
  }, [shortcutsRef, authenticated, promptSignIn]);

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
    invalidateRouteCache("/api/channels");
    invalidateRouteCache("/api/feed");
    invalidateRouteCache("/api/users");
    if (onChannelCreated) {
      onChannelCreated(channel);
    } else {
      router.push(
        `/${encodeURIComponent(channel.ownerUsername)}/${encodeURIComponent(channel.slug)}`
      );
    }
  };

  const handleOpenNewChannel = () => {
    setMobileMenuOpen(false);
    setMobileCreateOpen(false);
    setDesktopCreateOpen(false);
    setProfileOpen(false);
    if (!authenticated) {
      promptSignIn("create a new channel");
      return;
    }
    setNewChannelOpen(true);
  };

  const handleOpenAddBlock = () => {
    setMobileMenuOpen(false);
    setMobileCreateOpen(false);
    setDesktopCreateOpen(false);
    setProfileOpen(false);
    if (!authenticated) {
      promptSignIn("add a block");
      return;
    }
    setAddBlockOpen(true);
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
        if (unreadCacheUserKey) {
          unreadCountCache.set(unreadCacheUserKey, {
            count: 0,
            fetchedAt: Date.now(),
          });
        }
        setArenaNotifications((prev) =>
          prev.map((item) => ({ ...item, isRead: true }))
        );
      }
    } catch {
      // Transient network failure while marking notifications read; keep current state
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleMarkSingleRead = async (id: number) => {
    if (!authenticated) return;
    try {
      const res = await fetch(`/api/arena/notifications/${id}/read`, {
        method: "POST",
      });
      if (res.ok) {
        const data = await safeReadJson<{
          unreadCount?: number;
        }>(res);
        setArenaNotifications((prev) =>
          prev.map((item) =>
            item.id === id ? { ...item, isRead: true } : item
          )
        );
        setUnreadCount((prev) => {
          const nextCount =
            typeof data?.unreadCount === "number"
              ? data.unreadCount
              : Math.max(0, prev - 1);
          if (unreadCacheUserKey) {
            unreadCountCache.set(unreadCacheUserKey, {
              count: nextCount,
              fetchedAt: Date.now(),
            });
          }
          return nextCount;
        });
      }
    } catch {
      // Transient network failure while marking notification read
    }
  };

  const ownerUsername = authUser?.username ?? "local";
  const ownerDisplay = authUser?.fullName || `@${ownerUsername}`;
  const avatarSrc = authUser?.avatarPath ? toMediaUrl(authUser.avatarPath) : null;
  const initials = (authUser?.fullName || authUser?.username || "L")
    .trim()
    .slice(0, 2)
    .toUpperCase();
  const themeLabel =
    ARENA_THEME_METADATA.find((item) => item.id === themePreference)?.label ??
    theme;

  const renderProfileMenuItems = (onNavigate: () => void) => (
    <>
      {authenticated && authUser ? (
        <div className="border-b border-arena-border px-3.5 py-2.5">
          <p className="truncate text-xs font-medium text-arena-fg">
            {ownerDisplay}
          </p>
          <p className="arena-mono-axis truncate text-[11px] text-arena-fg-muted">
            @{ownerUsername}
            {authUser.role === "admin" ? " · admin" : ""}
          </p>
          {arenaConnection?.connected && (
            <p className="arena-mono-axis mt-0.5 truncate text-[10px] text-arena-open-fg">
              {arenaConnection.arenaUsername &&
              arenaConnection.arenaUsername.toLowerCase() ===
                ownerUsername.toLowerCase()
                ? `Are.na connected (${arenaConnection.scope})`
                : `Are.na @${arenaConnection.arenaUsername || "connected"} (${arenaConnection.scope})`}
            </p>
          )}
        </div>
      ) : (
        <div className="border-b border-arena-border px-3.5 py-2.5">
          <p className="text-xs font-medium text-arena-fg">loc.al Guest</p>
          <p className="mt-0.5 text-[11px] text-arena-fg-muted">
            Browse openly or sign in to create channels &amp; sync.
          </p>
        </div>
      )}

      <Link
        role="menuitem"
        href={`/${encodeURIComponent(ownerUsername)}`}
        {...createRoutePrefetchHandlers(
          profileRouteKey(
            ownerUsername,
            "sort=updated&visibility=all&origin=all"
          )
        )}
        onClick={onNavigate}
        className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
      >
        <User className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
        <span>Profile Index</span>
      </Link>

      <Link
        role="menuitem"
        href={`/${encodeURIComponent(ownerUsername)}/following`}
        onClick={onNavigate}
        className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
      >
        <Users className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
        <span>Following</span>
      </Link>

      <Link
        role="menuitem"
        href="/groups"
        onClick={onNavigate}
        className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface lg:hidden"
      >
        <ArenaIcon name="Team" size={13} />
        <span>Are.na Groups</span>
      </Link>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onNavigate();
          openSplash();
        }}
        className="flex w-full cursor-pointer items-center gap-2 px-3.5 py-2 text-left text-xs text-arena-fg transition-colors hover:bg-arena-surface/70"
      >
        <PanelTop
          className="h-3.5 w-3.5 text-arena-fg-muted"
          aria-hidden="true"
        />
        <span>Splash Screen</span>
      </button>

      <Link
        role="menuitem"
        href="/settings#autopilot"
        onClick={onNavigate}
        className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface/70"
      >
        <RefreshCw
          className="h-3.5 w-3.5 text-arena-fg-muted"
          aria-hidden="true"
        />
        <span>Sync Settings</span>
      </Link>

      <Link
        role="menuitem"
        href="/offline"
        onClick={onNavigate}
        className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface/70 md:hidden"
      >
        <HardDrive
          className="h-3.5 w-3.5 text-arena-fg-muted"
          aria-hidden="true"
        />
        <span>Offline View</span>
      </Link>

      <Link
        role="menuitem"
        href="/offline?view=pruned"
        onClick={onNavigate}
        className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface/70"
      >
        <span className="inline-flex items-center gap-2">
          <Archive
            className="h-3.5 w-3.5 text-arena-fg-muted"
            aria-hidden="true"
          />
          <span>Pruned Files</span>
        </span>
        {vaultCounts.loaded && (
          <span className="arena-mono-axis text-[11px] font-medium text-arena-open-fg">
            {vaultCounts.pruned}
          </span>
        )}
      </Link>

      <Link
        role="menuitem"
        href="/notifications"
        onClick={onNavigate}
        className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface min-[521px]:hidden"
      >
        <span className="inline-flex items-center gap-2">
          <Bell className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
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
        onClick={onNavigate}
        className="flex items-center gap-2 px-3.5 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
      >
        <Settings
          className="h-3.5 w-3.5 text-arena-fg-muted"
          aria-hidden="true"
        />
        <span>Settings</span>
      </Link>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onNavigate();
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

      {authenticated && authUser ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onNavigate();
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
      ) : (
        <div className="flex items-center gap-2 px-3.5 py-2">
          <Link
            role="menuitem"
            href="/login"
            onClick={onNavigate}
            className="flex-1 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-2.5 py-1.5 text-center text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 min-[521px]:hidden"
          >
            Sign in
          </Link>
          <Link
            role="menuitem"
            href="/setup"
            onClick={onNavigate}
            className="flex-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-2.5 py-1.5 text-center text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
          >
            Setup
          </Link>
        </div>
      )}
    </>
  );

  return (
    <>
      {/* Desktop Fixed 55px Are.na Top Bar (> 520px) */}
      <LiquidGlassSurface
        as="header"
        variant="bar"
        className="arena-liquid-glass-bar fixed inset-x-0 top-0 z-[30] hidden h-[55px] border-x-0 border-t-0 min-[521px]:block"
      >
        <div className="flex h-full w-full items-center justify-between gap-4 px-5 sm:px-6">
          {/* Left: Are.na Mark + Quiet Inline Search */}
          <div className="flex min-w-0 flex-1 items-center gap-3.5">
            <Link
              href="/"
              aria-label="loc.al Home"
              className="inline-flex shrink-0 items-center text-arena-fg transition-opacity hover:opacity-75"
            >
              <ArenaIcon name="ArenaLogo" size={16} label="loc.al" />
            </Link>

            <div ref={searchBoxRef} className="relative min-w-0 flex-1 max-w-md">
              <form onSubmit={handleSearchSubmit} role="search" className="relative">
                <input
                  ref={searchInputRef}
                  type="search"
                  value={activeQuery}
                  onFocus={() => setSearchFocused(true)}
                  onChange={(e) => handleQueryInput(e.target.value)}
                  placeholder="Search loc.al"
                  aria-label="Search loc.al channels and blocks"
                  className="w-full rounded-[var(--arena-radius-1)] border border-transparent bg-transparent py-1 pr-8 pl-1 text-sm text-arena-fg placeholder:text-arena-fg-muted transition-colors focus:border-arena-border focus:bg-arena-surface focus:px-2.5 focus:pr-8 focus:outline-none"
                />
                {activeQuery ? (
                  <button
                    type="button"
                    onClick={() => handleQueryInput("")}
                    aria-label="Clear search"
                    className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                ) : !searchFocused ? (
                  <kbd
                    aria-hidden="true"
                    className="arena-mono-axis pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-1.5 py-0.5 text-[10px] leading-none text-arena-fg-subtle"
                  >
                    /
                  </kbd>
                ) : null}

                {/* Live Search Preview Dropdown */}
                <AnimatePresence>
                {showSearchDropdown && (
                  <LiquidGlassSurface
                    key="topbar-search-dropdown"
                    variant="popover"
                    role="region"
                    aria-label="Instant search results"
                    variants={glassPopoverVariants}
                    initial="hidden"
                    animate="visible"
                    exit="exit"
                    className="arena-liquid-glass-subtle origin-top absolute top-full right-0 left-0 z-[50] mt-2 overflow-hidden rounded-xl"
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
                                href={`/${encodeURIComponent(ch.ownerUsername)}/${encodeURIComponent(ch.slug)}`}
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
                                      previewBlocks.map((b) => b.id),
                                      undefined,
                                      block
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
                  </LiquidGlassSurface>
                )}
                </AnimatePresence>
              </form>
            </div>
          </div>

          {/* Right: Dedicated Sync Bridge, Offline, Groups, New +, Bell, Profile Orb */}
          <div className="flex shrink-0 items-center gap-2.5">
            <Link
              href="/bridge"
              aria-current={isBridgeActive ? "page" : undefined}
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2 py-1 text-xs transition-colors hover:text-arena-fg",
                isBridgeActive
                  ? "font-medium text-arena-fg"
                  : "text-arena-fg-muted"
              )}
            >
              <span>Bridge</span>
            </Link>

            <Link
              href="/offline"
              aria-current={isOfflineActive ? "page" : undefined}
              className={cn(
                "hidden shrink-0 whitespace-nowrap px-1.5 py-1 text-xs transition-colors hover:text-arena-fg md:inline-flex",
                isOfflineActive
                  ? "font-medium text-arena-fg"
                  : "text-arena-fg-muted"
              )}
            >
              Offline
            </Link>

            <Link
              href="/groups"
              aria-current={isGroupsActive ? "page" : undefined}
              className={cn(
                "hidden shrink-0 items-center gap-1.5 whitespace-nowrap px-1.5 py-1 text-xs transition-colors hover:text-arena-fg lg:inline-flex",
                isGroupsActive
                  ? "font-medium text-arena-fg"
                  : "text-arena-fg-muted"
              )}
            >
              <span>Groups</span>
            </Link>

            <div ref={desktopCreateRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setDesktopCreateOpen((prev) => !prev);
                  setActivityOpen(false);
                  setProfileOpen(false);
                }}
                aria-label="Create new block or channel"
                aria-expanded={desktopCreateOpen}
                aria-haspopup="menu"
                className={cn(
                  "inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border px-2.5 py-1 text-xs font-medium text-arena-fg transition-colors",
                  desktopCreateOpen
                    ? "border-arena-fg bg-arena-surface-hover"
                    : "border-arena-border bg-arena-surface hover:border-arena-border-strong hover:bg-arena-surface-hover"
                )}
              >
                <span>New</span>
                <Plus
                  className="h-3.5 w-3.5 text-arena-fg-muted"
                  aria-hidden="true"
                />
              </button>

              <AnimatePresence>
              {desktopCreateOpen && (
                <LiquidGlassSurface
                  key="desktop-create-menu"
                  variant="popover"
                  role="menu"
                  aria-label="Create menu"
                  variants={glassPopoverVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  className="arena-liquid-glass-subtle origin-top-right absolute right-0 z-[50] mt-2 w-56 divide-y divide-arena-border/60 overflow-hidden rounded-xl py-1"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleOpenAddBlock}
                    className="flex w-full cursor-pointer items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-arena-surface/70"
                  >
                    <PlusSquare
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-arena-fg-muted"
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-arena-fg">
                        Add block
                      </span>
                      <span className="block text-[11px] text-arena-fg-muted">
                        Note, link, image, or file
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleOpenNewChannel}
                    className="flex w-full cursor-pointer items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-arena-surface/70"
                  >
                    <FolderPlus
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-arena-fg-muted"
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block text-xs font-medium text-arena-fg">
                        New channel
                      </span>
                      <span className="block text-[11px] text-arena-fg-muted">
                        Create a new collection
                      </span>
                    </span>
                  </button>
                </LiquidGlassSurface>
              )}
              </AnimatePresence>
            </div>

            {/* Notifications & Activity Bell Popover */}
            <div ref={activityRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setActivityOpen((prev) => !prev);
                  setProfileOpen(false);
                  setDesktopCreateOpen(false);
                }}
                aria-label={
                  effectiveUnreadCount > 0
                    ? `Notifications (${effectiveUnreadCount} unread)`
                    : "Notifications and recent activity"
                }
                aria-expanded={activityOpen}
                aria-haspopup="dialog"
                className={cn(
                  "relative inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] text-arena-fg-muted transition-colors hover:bg-arena-surface hover:text-arena-fg",
                  activityOpen && "bg-arena-surface text-arena-fg"
                )}
              >
                <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                {effectiveUnreadCount > 0 && (
                  <span
                    aria-hidden="true"
                    className="arena-mono-axis absolute -top-1 -right-1 flex min-w-[15px] items-center justify-center rounded-[2px] bg-arena-notification px-1 text-[10px] font-medium leading-4 text-white"
                  >
                    {effectiveUnreadCount > 99 ? "99+" : effectiveUnreadCount}
                  </span>
                )}
              </button>

              <AnimatePresence>
              {activityOpen && (
                <LiquidGlassSurface
                  key="topbar-activity-popover"
                  variant="popover"
                  role="dialog"
                  aria-label="Notifications and recent activity"
                  variants={glassPopoverVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  className="arena-liquid-glass-subtle origin-top-right absolute right-0 z-[50] mt-2 w-80 overflow-hidden rounded-xl sm:w-[22rem]"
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

                        {activityGroups.length > 0 && (
                          <div>
                            <div className="bg-arena-surface/70 px-3.5 py-1.5 text-[10px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                              Local Activity
                            </div>
                            <div className="divide-y divide-arena-border">
                              {activityGroups.map((group) => (
                                <Link
                                  key={group.id}
                                  href={`/${encodeURIComponent(group.channel.ownerUsername)}/${encodeURIComponent(group.channel.slug)}`}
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
                </LiquidGlassSurface>
              )}
              </AnimatePresence>
            </div>

            {!authenticated && (
              <Link
                href="/login"
                className="shrink-0 whitespace-nowrap px-1.5 py-1 text-xs text-arena-fg-muted transition-colors hover:text-arena-fg"
              >
                Sign in
              </Link>
            )}

            {/* Circular Profile / Settings Menu Orb */}
            <div ref={profileRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((prev) => !prev);
                  setActivityOpen(false);
                  setDesktopCreateOpen(false);
                }}
                aria-label="Profile and settings menu"
                aria-expanded={profileOpen}
                aria-haspopup="menu"
                className={cn(
                  "inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border text-[11px] font-medium text-arena-fg transition-colors",
                  profileOpen
                    ? "border-arena-fg bg-arena-surface"
                    : "border-arena-border-strong bg-arena-surface hover:border-arena-fg"
                )}
              >
                {avatarSrc ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={avatarSrc}
                    alt={ownerDisplay}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : authenticated && authUser ? (
                  <span>{initials}</span>
                ) : (
                  <User className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
                )}
              </button>

              <AnimatePresence>
              {profileOpen && (
                <LiquidGlassSurface
                  key="topbar-profile-menu"
                  variant="popover"
                  role="menu"
                  aria-label="Profile options"
                  variants={glassPopoverVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  className="arena-liquid-glass-subtle origin-top-right absolute right-0 z-[50] mt-2 w-64 overflow-hidden rounded-xl py-1"
                >
                  {renderProfileMenuItems(() => setProfileOpen(false))}
                </LiquidGlassSurface>
              )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </LiquidGlassSurface>

      {/* 55px spacer for fixed desktop top bar */}
      <div aria-hidden="true" className="hidden h-[55px] min-[521px]:block" />

      {/* Mobile Fixed 5-Slot Bottom Navigation Bar (<= 520px) */}
      <nav
        ref={mobileMenuRef}
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-[40] pb-[env(safe-area-inset-bottom)] min-[521px]:hidden"
      >
        {/* Subtle bottom gradient fade mask matching Are.na mobile chrome */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-[linear-gradient(to_bottom,transparent,var(--arena-bg))]"
        />

        <AnimatePresence>
        {mobileCreateOpen && (
          <LiquidGlassSurface
            key="mobile-create-sheet"
            variant="popover"
            role="menu"
            aria-label="Create block or channel"
            variants={glassPopoverUpVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="arena-liquid-glass origin-bottom absolute bottom-full left-1/2 z-[50] mb-2.5 w-64 max-w-[calc(100%-1.5rem)] -translate-x-1/2 divide-y divide-arena-border/60 overflow-hidden rounded-2xl py-1"
          >
            <button
              type="button"
              role="menuitem"
              onClick={handleOpenAddBlock}
              className="flex min-h-[48px] w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-arena-surface/70 active:bg-arena-surface/70"
            >
              <PlusSquare
                className="h-4 w-4 shrink-0 text-arena-fg-muted"
                aria-hidden="true"
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-arena-fg">
                  Add block
                </span>
                <span className="block text-[11px] text-arena-fg-muted">
                  Note, link, image, or file
                </span>
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={handleOpenNewChannel}
              className="flex min-h-[48px] w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-arena-surface/70 active:bg-arena-surface/70"
            >
              <FolderPlus
                className="h-4 w-4 shrink-0 text-arena-fg-muted"
                aria-hidden="true"
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-arena-fg">
                  New channel
                </span>
                <span className="block text-[11px] text-arena-fg-muted">
                  Create a new collection
                </span>
              </span>
            </button>
          </LiquidGlassSurface>
        )}
        </AnimatePresence>

        <AnimatePresence>
        {mobileMenuOpen && (
          <LiquidGlassSurface
            key="mobile-profile-sheet"
            variant="popover"
            role="menu"
            aria-label="Mobile profile and settings menu"
            variants={glassPopoverUpVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="arena-liquid-glass origin-bottom-right absolute right-3 bottom-full z-[50] mb-2.5 w-64 max-w-[calc(100%-1.5rem)] overflow-hidden rounded-2xl py-1"
          >
            {renderProfileMenuItems(() => setMobileMenuOpen(false))}
          </LiquidGlassSurface>
        )}
        </AnimatePresence>

        <LiquidGlassSurface
          variant="bar"
          className="arena-liquid-glass-bar relative grid h-[55px] grid-cols-5 items-center border-x-0 border-b-0"
        >
          {/* Slot 1: Home */}
          <Link
            href="/"
            aria-label="loc.al Home"
            onClick={() => {
              setMobileMenuOpen(false);
              setMobileCreateOpen(false);
            }}
            className="flex h-full min-h-[44px] items-center justify-center text-arena-fg transition-opacity active:opacity-70"
          >
            <ArenaIcon name="ArenaLogo" size={18} label="loc.al" />
          </Link>

          {/* Slot 2: Search */}
          <Link
            href="/search"
            aria-label="Search loc.al"
            onClick={() => {
              setMobileMenuOpen(false);
              setMobileCreateOpen(false);
            }}
            className="flex h-full min-h-[44px] items-center justify-center text-arena-fg-secondary transition-colors hover:text-arena-fg"
          >
            <Search className="h-[18px] w-[18px]" aria-hidden="true" />
          </Link>

          {/* Slot 3: + Add block or channel */}
          <button
            type="button"
            onClick={() => {
              setMobileCreateOpen((prev) => !prev);
              setMobileMenuOpen(false);
            }}
            aria-label="Add block or channel"
            aria-expanded={mobileCreateOpen}
            aria-haspopup="menu"
            className={cn(
              "flex h-full min-h-[44px] cursor-pointer items-center justify-center transition-colors",
              mobileCreateOpen
                ? "text-arena-fg"
                : "text-arena-fg-secondary hover:text-arena-fg"
            )}
          >
            <Plus
              className={cn(
                "h-5 w-5 transition-transform duration-150",
                mobileCreateOpen && "rotate-45"
              )}
              aria-hidden="true"
            />
          </button>

          {/* Slot 4: Notifications count pill */}
          <Link
            href="/notifications"
            aria-label={
              effectiveUnreadCount > 0
                ? `Notifications (${effectiveUnreadCount} unread)`
                : "Notifications"
            }
            onClick={() => {
              setMobileMenuOpen(false);
              setMobileCreateOpen(false);
            }}
            className="flex h-full min-h-[44px] items-center justify-center"
          >
            <span
              className={cn(
                "arena-mono-axis inline-flex h-[24px] min-w-[24px] items-center justify-center rounded-[var(--arena-radius-1)] px-1.5 text-xs font-medium leading-none transition-colors",
                effectiveUnreadCount > 0
                  ? "bg-arena-notification text-white"
                  : "border border-arena-border bg-arena-surface text-arena-fg-muted"
              )}
            >
              {effectiveUnreadCount > 99 ? "99+" : effectiveUnreadCount}
            </span>
          </Link>

          {/* Slot 5: Account / Settings avatar (opens quick-menu sheet) */}
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen((prev) => !prev);
              setMobileCreateOpen(false);
            }}
            aria-label="Account and settings menu"
            aria-expanded={mobileMenuOpen}
            aria-haspopup="menu"
            className="relative flex h-full min-h-[44px] cursor-pointer items-center justify-center"
          >
            <span
              className={cn(
                "relative inline-flex h-7 w-7 items-center justify-center overflow-hidden rounded-full border text-[11px] font-medium text-arena-fg",
                mobileMenuOpen
                  ? "border-arena-fg bg-arena-surface"
                  : "border-arena-border-strong bg-arena-surface"
              )}
            >
              {avatarSrc ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={avatarSrc}
                  alt={ownerDisplay}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              ) : authenticated && authUser ? (
                <span>{initials}</span>
              ) : (
                <User className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
              )}
            </span>
          </button>
        </LiquidGlassSurface>
      </nav>

      {addBlockOpen && (
        <AddBlockModal
          open={addBlockOpen}
          defaultChannelId={defaultChannelId}
          onClose={() => setAddBlockOpen(false)}
          onCreated={() => {
            invalidateRouteCache("/api/channels");
            invalidateRouteCache("/api/feed");
            invalidateRouteCache("/api/blocks");
            invalidateRouteCache("/api/users");
          }}
        />
      )}

      {newChannelOpen && (
        <NewChannelModal
          open={newChannelOpen}
          onClose={() => setNewChannelOpen(false)}
          onCreated={handleChannelCreated}
        />
      )}

      {arenaModalOpen && (
        <ArenaConnectModal
          open={arenaModalOpen}
          onClose={() => setArenaModalOpen(false)}
          onSynced={() => {
            invalidateRouteCache("/api/channels");
            invalidateRouteCache("/api/feed");
            invalidateRouteCache("/api/arena/feed");
            invalidateRouteCache("/api/sync");
            invalidateRouteCache("/api/blocks");
            invalidateRouteCache("/api/users");
            router.refresh();
          }}
        />
      )}
    </>
  );
}
