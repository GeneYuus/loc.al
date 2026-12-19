"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence } from "motion/react";
import {
  Archive,
  ArrowLeftRight,
  ArrowRight,
  Bell,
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
import { useAppChromeSearch } from "@/components/AppChrome";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { useVaultOverlay } from "@/components/VaultOverlayProvider";
import { useClampedPopoverPosition } from "@/hooks/use-clamped-popover-position";
import {
  useExclusiveFloatingLayer,
  useIsClient,
} from "@/hooks/use-floating-layer";
import { useTheme } from "@/hooks/use-theme";
import { toMediaUrl } from "@/lib/media-url";
import { glassPopoverUpVariants, glassPopoverVariants } from "@/lib/motion";
import {
  createRoutePrefetchHandlers,
  invalidateRouteCache,
  profileRouteKey,
} from "@/lib/route-cache";
import {
  ARENA_THEME_METADATA,
  type ChannelVisibility,
} from "@/lib/tokens";
import type {
  BlockSummary,
  ChannelSummary,
  NotificationsResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  emitVaultMutation,
  subscribeVaultMutation,
} from "@/lib/vault-events";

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

interface TopBarSearchHandle {
  focus: () => boolean;
  close: () => void;
}

const TopBarSearchBox = React.memo(function TopBarSearchBox({
  pathname,
  searchQuery: propSearchQuery,
  onSearchChange: propOnSearchChange,
  searchHandleRef,
}: {
  pathname: string;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  searchHandleRef: React.RefObject<TopBarSearchHandle | null>;
}) {
  const router = useRouter();
  const { openBlockModal } = useLightboxNav();
  const chromeSearch = useAppChromeSearch();

  const effectiveOnSearchChange =
    propOnSearchChange ?? chromeSearch.onSearchChange;
  const effectiveSearchQuery =
    propOnSearchChange !== undefined
      ? propSearchQuery
      : chromeSearch.searchQuery;

  const [localQuery, setLocalQuery] = useState(effectiveSearchQuery ?? "");
  const [searchFocused, setSearchFocused] = useState(false);
  const [previewChannels, setPreviewChannels] = useState<ChannelSummary[]>([]);
  const [previewBlocks, setPreviewBlocks] = useState<BlockSummary[]>([]);
  const [previewLoadedQuery, setPreviewLoadedQuery] = useState("");
  const [searchVaultRevision, setSearchVaultRevision] = useState(0);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const searchDropdownRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const isClient = useIsClient();

  const isControlled = effectiveOnSearchChange !== undefined;
  const activeQuery = isControlled ? (effectiveSearchQuery ?? "") : localQuery;
  const trimmedQuery = activeQuery.trim();
  const showSearchDropdown = searchFocused && trimmedQuery.length > 0;
  const previewLoading =
    showSearchDropdown && previewLoadedQuery !== trimmedQuery;

  const closeSearch = useCallback(() => {
    setSearchFocused(false);
  }, []);

  useExclusiveFloatingLayer(
    showSearchDropdown,
    closeSearch,
    "topbar-search-dropdown"
  );

  const searchDropdownPos = useClampedPopoverPosition({
    open: showSearchDropdown,
    enabled: isClient,
    triggerRef: searchBoxRef,
    popoverRef: searchDropdownRef,
    estimatedSize: { width: 380, height: 320 },
    align: "start",
    gap: 8,
    padding: 12,
    matchTriggerWidth: true,
  });

  // Close instant search dropdown cleanly on route change
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    if (searchFocused) setSearchFocused(false);
  }

  // Expose focus/close helpers to TopBar shortcuts without lifting search state
  useEffect(() => {
    searchHandleRef.current = {
      focus: () => {
        if (
          searchInputRef.current &&
          searchInputRef.current.offsetParent !== null
        ) {
          searchInputRef.current.focus();
          setSearchFocused(true);
          return true;
        }
        return false;
      },
      close: () => {
        setSearchFocused(false);
      },
    };
    return () => {
      searchHandleRef.current = null;
    };
  }, [searchHandleRef]);

  // Immediately invalidate quick search preview whenever the local vault mutates
  useEffect(() => {
    return subscribeVaultMutation(() => {
      setPreviewLoadedQuery("");
      setSearchVaultRevision((n) => n + 1);
    });
  }, []);

  // Debounced instant search preview with AbortController cancellation
  useEffect(() => {
    if (!searchFocused || !trimmedQuery) return;
    let cancelled = false;
    const controller = new AbortController();

    const timer = window.setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(trimmedQuery)}&limit=6`, {
        cache: "no-store",
        signal: controller.signal,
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
        .catch((err) => {
          if (cancelled || (err instanceof Error && err.name === "AbortError")) {
            return;
          }
          setPreviewChannels([]);
          setPreviewBlocks([]);
          setPreviewLoadedQuery(trimmedQuery);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchFocused, trimmedQuery, searchVaultRevision]);

  // Dismiss search dropdown on outside click or Escape (only attached when focused)
  useEffect(() => {
    if (!searchFocused) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (searchBoxRef.current?.contains(target)) return;
      if (searchDropdownRef.current?.contains(target)) return;
      setSearchFocused(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSearchFocused(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [searchFocused]);

  const handleQueryInput = (nextValue: string) => {
    if (isControlled && effectiveOnSearchChange) {
      effectiveOnSearchChange(nextValue);
    } else {
      setLocalQuery(nextValue);
    }
  };

  const navigateToSearch = useCallback(() => {
    setSearchFocused(false);
    router.push(
      trimmedQuery ? `/search?q=${encodeURIComponent(trimmedQuery)}` : "/search"
    );
  }, [router, trimmedQuery]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    navigateToSearch();
  };

  return (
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
          className="w-full border-0 bg-transparent py-1 pr-7 pl-0 text-sm text-arena-fg placeholder:text-arena-fg-muted focus:outline-none"
        />
        {activeQuery ? (
          <button
            type="button"
            onClick={() => handleQueryInput("")}
            aria-label="Clear search"
            className="absolute top-1/2 right-1 -translate-y-1/2 cursor-pointer text-arena-fg-muted hover:text-arena-fg"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : null}

        {/* Live Search Preview Dropdown — Portaled to document.body at z-[50] */}
        {isClient &&
          createPortal(
            <AnimatePresence>
              {showSearchDropdown && (
                <LiquidGlassSurface
                  key="topbar-search-dropdown"
                  ref={searchDropdownRef}
                  variant="popover"
                  role="region"
                  aria-label="Instant search results"
                  variants={glassPopoverVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  style={{
                    top: searchDropdownPos ? searchDropdownPos.top : -9999,
                    left: searchDropdownPos ? searchDropdownPos.left : -9999,
                    width: searchDropdownPos
                      ? Math.min(
                          Math.max(searchDropdownPos.triggerWidth, 320),
                          searchDropdownPos.maxWidth
                        )
                      : undefined,
                    maxWidth: searchDropdownPos
                      ? searchDropdownPos.maxWidth
                      : undefined,
                    visibility: searchDropdownPos ? "visible" : "hidden",
                  }}
                  className="fixed z-[50] overflow-hidden rounded-xl"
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
                      type="button"
                      onClick={navigateToSearch}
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
            </AnimatePresence>,
            document.body
          )}
      </form>
    </div>
  );
});

function TopBarInner({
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
  const isNotificationsActive =
    pathname === "/notifications" || pathname.startsWith("/notifications/");
  const { theme, themePreference, isDark, toggleTheme } = useTheme();
  const { openSplash, counts: vaultCounts } = useVaultOverlay();
  const {
    authenticated,
    user: authUser,
    arenaConnection,
    signOut,
    promptSignIn,
  } = useAuth();

  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [addBlockOpen, setAddBlockOpen] = useState(false);
  const [desktopCreateOpen, setDesktopCreateOpen] = useState(false);
  const [mobileCreateOpen, setMobileCreateOpen] = useState(false);
  const [arenaModalOpen, setArenaModalOpen] = useState(false);
  const desktopCreateRef = useRef<HTMLDivElement>(null);
  const desktopCreatePopoverRef = useRef<HTMLDivElement>(null);
  const searchHandleRef = useRef<TopBarSearchHandle | null>(null);
  const isClient = useIsClient();

  // Desktop-only unread count state (60s client TTL cache)
  const [unreadCount, setUnreadCount] = useState(0);

  // Profile dropdown state (desktop header & mobile bottom dock sheet)
  const [profileOpen, setProfileOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  const profilePopoverRef = useRef<HTMLDivElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const mobileDockPillRef = useRef<HTMLDivElement>(null);
  const mobileCreatePopoverRef = useRef<HTMLDivElement>(null);
  const mobileMenuPopoverRef = useRef<HTMLDivElement>(null);

  const closeDesktopCreate = useCallback(() => setDesktopCreateOpen(false), []);
  const closeProfile = useCallback(() => setProfileOpen(false), []);
  const closeMobileCreate = useCallback(() => setMobileCreateOpen(false), []);
  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), []);

  useExclusiveFloatingLayer(
    desktopCreateOpen,
    closeDesktopCreate,
    "topbar-desktop-create"
  );
  useExclusiveFloatingLayer(
    profileOpen,
    closeProfile,
    "topbar-desktop-profile"
  );
  useExclusiveFloatingLayer(
    mobileCreateOpen,
    closeMobileCreate,
    "topbar-mobile-create"
  );
  useExclusiveFloatingLayer(
    mobileMenuOpen,
    closeMobileMenu,
    "topbar-mobile-profile"
  );

  const desktopCreatePos = useClampedPopoverPosition({
    open: desktopCreateOpen,
    enabled: isClient,
    triggerRef: desktopCreateRef,
    popoverRef: desktopCreatePopoverRef,
    estimatedSize: { width: 224, height: 124 },
    align: "end",
    gap: 8,
    padding: 12,
  });

  const profileMenuPos = useClampedPopoverPosition({
    open: profileOpen,
    enabled: isClient,
    triggerRef: profileRef,
    popoverRef: profilePopoverRef,
    estimatedSize: { width: 256, height: 360 },
    align: "end",
    gap: 8,
    padding: 12,
  });

  const mobileCreatePos = useClampedPopoverPosition({
    open: mobileCreateOpen,
    enabled: isClient,
    triggerRef: mobileDockPillRef,
    popoverRef: mobileCreatePopoverRef,
    estimatedSize: { width: 256, height: 112 },
    align: "center",
    preferPlacement: "top",
    gap: 12,
    padding: 12,
  });

  const mobileProfilePos = useClampedPopoverPosition({
    open: mobileMenuOpen,
    enabled: isClient,
    triggerRef: mobileDockPillRef,
    popoverRef: mobileMenuPopoverRef,
    estimatedSize: { width: 256, height: 360 },
    align: "end",
    preferPlacement: "top",
    gap: 12,
    padding: 12,
  });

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

  const anyMenuOpen =
    profileOpen ||
    desktopCreateOpen ||
    mobileMenuOpen ||
    mobileCreateOpen;

  // Close open popovers cleanly on route navigation so menus never linger or snap mid-transition
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    if (profileOpen) setProfileOpen(false);
    if (desktopCreateOpen) setDesktopCreateOpen(false);
    if (mobileMenuOpen) setMobileMenuOpen(false);
    if (mobileCreateOpen) setMobileCreateOpen(false);
  }

  // Dismiss dropdowns on click-outside or Escape (only attached when a menu is open)
  useEffect(() => {
    if (!anyMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        profileRef.current &&
        !profileRef.current.contains(target) &&
        !profilePopoverRef.current?.contains(target)
      ) {
        setProfileOpen(false);
      }
      if (
        desktopCreateRef.current &&
        !desktopCreateRef.current.contains(target) &&
        !desktopCreatePopoverRef.current?.contains(target)
      ) {
        setDesktopCreateOpen(false);
      }
      if (
        mobileMenuRef.current &&
        !mobileMenuRef.current.contains(target) &&
        !mobileMenuPopoverRef.current?.contains(target) &&
        !mobileCreatePopoverRef.current?.contains(target)
      ) {
        setMobileMenuOpen(false);
        setMobileCreateOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setProfileOpen(false);
        setDesktopCreateOpen(false);
        setMobileMenuOpen(false);
        setMobileCreateOpen(false);
        return;
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [anyMenuOpen]);

  useEffect(() => {
    if (!shortcutsRef) return;
    shortcutsRef.current = {
      focusSearch: () => searchHandleRef.current?.focus() ?? false,
      openAddBlock: () => {
        setDesktopCreateOpen(false);
        setMobileCreateOpen(false);
        setProfileOpen(false);
        searchHandleRef.current?.close();
        setAddBlockOpen(true);
      },
      openNewChannel: () => {
        setMobileMenuOpen(false);
        setMobileCreateOpen(false);
        setDesktopCreateOpen(false);
        setProfileOpen(false);
        searchHandleRef.current?.close();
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
        searchHandleRef.current?.close();
        setArenaModalOpen(true);
      },
    };
    return () => {
      shortcutsRef.current = null;
    };
  }, [shortcutsRef, authenticated, promptSignIn]);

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

  const renderProfileMenuItems = (
    onNavigate: () => void,
    surface: "desktop" | "mobile"
  ) => (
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

      <div className="my-1 border-t border-arena-border" />

      <Link
        role="menuitem"
        href="/bridge"
        aria-current={isBridgeActive ? "page" : undefined}
        onClick={onNavigate}
        className={cn(
          "flex items-center gap-2 px-3.5 py-2 text-xs transition-colors hover:bg-arena-surface",
          isBridgeActive
            ? "bg-arena-surface/80 font-medium text-arena-fg"
            : "text-arena-fg"
        )}
      >
        <ArrowLeftRight
          className="h-3.5 w-3.5 text-arena-fg-muted"
          aria-hidden="true"
        />
        <span>Sync Bridge</span>
      </Link>

      <Link
        role="menuitem"
        href="/offline"
        aria-current={isOfflineActive ? "page" : undefined}
        onClick={onNavigate}
        className={cn(
          "flex items-center gap-2 px-3.5 py-2 text-xs transition-colors hover:bg-arena-surface",
          isOfflineActive
            ? "bg-arena-surface/80 font-medium text-arena-fg"
            : "text-arena-fg"
        )}
      >
        <HardDrive
          className="h-3.5 w-3.5 text-arena-fg-muted"
          aria-hidden="true"
        />
        <span>Offline Vault</span>
      </Link>

      <Link
        role="menuitem"
        href="/groups"
        aria-current={isGroupsActive ? "page" : undefined}
        onClick={onNavigate}
        className={cn(
          "flex items-center gap-2 px-3.5 py-2 text-xs transition-colors hover:bg-arena-surface",
          isGroupsActive
            ? "bg-arena-surface/80 font-medium text-arena-fg"
            : "text-arena-fg"
        )}
      >
        <ArenaIcon name="Team" size={13} />
        <span>Are.na Groups</span>
      </Link>

      {surface === "desktop" && (
        <Link
          role="menuitem"
          href="/notifications"
          aria-current={isNotificationsActive ? "page" : undefined}
          onClick={onNavigate}
          className={cn(
            "flex items-center justify-between gap-2 px-3.5 py-2 text-xs transition-colors hover:bg-arena-surface",
            isNotificationsActive
              ? "bg-arena-surface/80 font-medium text-arena-fg"
              : "text-arena-fg"
          )}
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
      )}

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
      {/* Desktop Fixed 55px Seamless Matte Canvas Header (> 520px) — Pure Matte Tier 0, No Bottom Border */}
      <header className="fixed inset-x-0 top-0 z-[30] hidden h-[55px] bg-arena-bg min-[521px]:block">
        <div className="flex h-full w-full items-center justify-between gap-4 px-5 sm:px-6">
          {/* Left: Are.na Mark + Quiet Borderless Search */}
          <div className="flex min-w-0 flex-1 items-center gap-3.5">
            <Link
              href="/"
              aria-label="loc.al Home"
              className="inline-flex shrink-0 items-center text-arena-fg transition-opacity hover:opacity-75"
            >
              <ArenaIcon name="ArenaLogo" size={16} label="loc.al" />
            </Link>

            <TopBarSearchBox
              pathname={pathname}
              searchQuery={searchQuery}
              onSearchChange={onSearchChange}
              searchHandleRef={searchHandleRef}
            />
          </div>

          {/* Right: Direct + New channel, Quiet New + Menu & Circular Avatar Orb */}
          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              onClick={handleOpenNewChannel}
              aria-label="New channel"
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap px-1 py-1 text-xs font-medium text-arena-fg-secondary transition-colors hover:text-arena-fg"
            >
              <Plus
                className="h-3.5 w-3.5 text-arena-fg-muted"
                aria-hidden="true"
              />
              <span>New channel</span>
            </button>

            <div ref={desktopCreateRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setDesktopCreateOpen((prev) => !prev);
                  setProfileOpen(false);
                }}
                aria-label="Create new block or channel"
                aria-expanded={desktopCreateOpen}
                aria-haspopup="menu"
                className={cn(
                  "inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[var(--arena-radius-1)] px-2 py-1 text-xs font-medium transition-colors",
                  desktopCreateOpen
                    ? "bg-arena-surface text-arena-fg"
                    : "text-arena-fg-secondary hover:bg-arena-surface/70 hover:text-arena-fg"
                )}
              >
                <span>New</span>
                <Plus
                  className="h-3.5 w-3.5 text-arena-fg-muted"
                  aria-hidden="true"
                />
              </button>

              {isClient &&
                createPortal(
                  <AnimatePresence>
                    {desktopCreateOpen && (
                      <LiquidGlassSurface
                        key="desktop-create-menu"
                        ref={desktopCreatePopoverRef}
                        variant="popover"
                        role="menu"
                        aria-label="Create menu"
                        variants={glassPopoverVariants}
                        initial="hidden"
                        animate="visible"
                        exit="exit"
                        style={{
                          top: desktopCreatePos ? desktopCreatePos.top : -9999,
                          left: desktopCreatePos ? desktopCreatePos.left : -9999,
                          maxWidth: desktopCreatePos
                            ? desktopCreatePos.maxWidth
                            : undefined,
                          visibility: desktopCreatePos ? "visible" : "hidden",
                        }}
                        className="fixed z-[50] w-56 divide-y divide-arena-border/60 overflow-hidden rounded-xl py-1"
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
                  </AnimatePresence>,
                  document.body
                )}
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
                  setDesktopCreateOpen(false);
                }}
                aria-label="Profile and settings menu"
                aria-expanded={profileOpen}
                aria-haspopup="menu"
                className={cn(
                  "relative inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border text-[11px] font-medium text-arena-fg transition-colors",
                  profileOpen
                    ? "border-arena-fg bg-arena-surface"
                    : "border-arena-border bg-arena-surface hover:border-arena-fg"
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

              {isClient &&
                createPortal(
                  <AnimatePresence>
                    {profileOpen && (
                      <LiquidGlassSurface
                        key="topbar-profile-menu"
                        ref={profilePopoverRef}
                        variant="popover"
                        role="menu"
                        aria-label="Profile options"
                        variants={glassPopoverVariants}
                        initial="hidden"
                        animate="visible"
                        exit="exit"
                        style={{
                          top: profileMenuPos ? profileMenuPos.top : -9999,
                          left: profileMenuPos ? profileMenuPos.left : -9999,
                          maxWidth: profileMenuPos
                            ? profileMenuPos.maxWidth
                            : undefined,
                          visibility: profileMenuPos ? "visible" : "hidden",
                        }}
                        className="fixed z-[50] w-64 overflow-hidden rounded-xl py-1"
                      >
                        {renderProfileMenuItems(
                          () => setProfileOpen(false),
                          "desktop"
                        )}
                      </LiquidGlassSurface>
                    )}
                  </AnimatePresence>,
                  document.body
                )}
            </div>
          </div>
        </div>
      </header>

      {/* 55px spacer for fixed desktop canvas header */}
      <div aria-hidden="true" className="hidden h-[55px] min-[521px]:block" />

      {/* Mobile Floating 4-Slot Subtle Frosted Pill Dock (<= 520px) */}
      <nav
        ref={mobileMenuRef}
        aria-label="Mobile navigation"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-[40] px-4 pb-[max(12px,env(safe-area-inset-bottom))] min-[521px]:hidden"
      >
        {isClient &&
          createPortal(
            <AnimatePresence>
              {mobileCreateOpen && (
                <LiquidGlassSurface
                  key="mobile-create-sheet"
                  ref={mobileCreatePopoverRef}
                  variant="popover"
                  role="menu"
                  aria-label="Create block or channel"
                  variants={glassPopoverUpVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  style={{
                    top: mobileCreatePos ? mobileCreatePos.top : -9999,
                    left: mobileCreatePos ? mobileCreatePos.left : -9999,
                    maxWidth: mobileCreatePos
                      ? mobileCreatePos.maxWidth
                      : undefined,
                    visibility: mobileCreatePos ? "visible" : "hidden",
                  }}
                  className="pointer-events-auto fixed z-[50] mb-3 w-64 max-w-[calc(100%-1.5rem)] divide-y divide-arena-border/60 overflow-hidden rounded-2xl py-1 min-[521px]:hidden"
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
            </AnimatePresence>,
            document.body
          )}

        {isClient &&
          createPortal(
            <AnimatePresence>
              {mobileMenuOpen && (
                <LiquidGlassSurface
                  key="mobile-profile-sheet"
                  ref={mobileMenuPopoverRef}
                  variant="popover"
                  role="menu"
                  aria-label="Mobile profile and settings menu"
                  variants={glassPopoverUpVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  style={{
                    top: mobileProfilePos ? mobileProfilePos.top : -9999,
                    left: mobileProfilePos ? mobileProfilePos.left : -9999,
                    maxWidth: mobileProfilePos
                      ? mobileProfilePos.maxWidth
                      : undefined,
                    visibility: mobileProfilePos ? "visible" : "hidden",
                  }}
                  className="pointer-events-auto fixed z-[50] mb-3 w-64 max-w-[calc(100%-2rem)] overflow-hidden rounded-2xl py-1 min-[521px]:hidden"
                >
                  {renderProfileMenuItems(() => setMobileMenuOpen(false), "mobile")}
                </LiquidGlassSurface>
              )}
            </AnimatePresence>,
            document.body
          )}

        <LiquidGlassSurface
          ref={mobileDockPillRef}
          variant="pill"
          specularSheen
          className="pointer-events-auto mx-auto grid h-[48px] max-w-[308px] grid-cols-4 items-center rounded-full px-1.5"
        >
          {/* Slot 1: Home */}
          <Link
            href="/"
            aria-label="loc.al Home"
            aria-current={pathname === "/" ? "page" : undefined}
            onClick={() => {
              setMobileMenuOpen(false);
              setMobileCreateOpen(false);
            }}
            className={cn(
              "flex h-full min-h-[44px] items-center justify-center rounded-full transition-opacity active:opacity-70",
              pathname === "/"
                ? "text-arena-fg"
                : "text-arena-fg-secondary hover:text-arena-fg"
            )}
          >
            <ArenaIcon name="ArenaLogo" size={17} label="loc.al" />
          </Link>

          {/* Slot 2: Search */}
          <Link
            href="/search"
            aria-label="Search loc.al"
            aria-current={pathname === "/search" ? "page" : undefined}
            onClick={() => {
              setMobileMenuOpen(false);
              setMobileCreateOpen(false);
            }}
            className={cn(
              "flex h-full min-h-[44px] items-center justify-center rounded-full transition-colors",
              pathname === "/search"
                ? "text-arena-fg"
                : "text-arena-fg-secondary hover:text-arena-fg"
            )}
          >
            <Search className="h-[17px] w-[17px]" aria-hidden="true" />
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
              "flex h-full min-h-[44px] cursor-pointer items-center justify-center rounded-full transition-colors",
              mobileCreateOpen
                ? "text-arena-fg"
                : "text-arena-fg-secondary hover:text-arena-fg"
            )}
          >
            {mobileCreateOpen ? (
              <X className="h-[18px] w-[18px]" aria-hidden="true" />
            ) : (
              <Plus className="h-[18px] w-[18px]" aria-hidden="true" />
            )}
          </button>

          {/* Slot 4: Account / Settings avatar orb (opens quick-menu sheet) */}
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen((prev) => !prev);
              setMobileCreateOpen(false);
            }}
            aria-label="Account and settings menu"
            aria-expanded={mobileMenuOpen}
            aria-haspopup="menu"
            className="relative flex h-full min-h-[44px] cursor-pointer items-center justify-center rounded-full"
          >
            <span
              className={cn(
                "relative inline-flex h-[26px] w-[26px] items-center justify-center overflow-hidden rounded-full border text-[10px] font-medium text-arena-fg transition-colors",
                mobileMenuOpen
                  ? "border-arena-fg bg-arena-surface"
                  : "border-arena-border bg-arena-surface"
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
            invalidateRouteCache("/api/arena/feed");
            emitVaultMutation({ kind: "sync-completed" });
            router.refresh();
          }}
        />
      )}
    </>
  );
}

export const TopBar = React.memo(TopBarInner);
TopBar.displayName = "TopBar";
