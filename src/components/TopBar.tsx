"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence } from "motion/react";
import {
  ArrowRight,
  Bell,
  FolderPlus,
  LogOut,
  Moon,
  Plus,
  PlusSquare,
  Search,
  Settings,
  Sun,
  User,
  X,
} from "lucide-react";
import { useAppChromeSearch } from "@/components/AppChrome";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { ArenaOriginMark } from "@/components/ArenaOriginMark";
import { useAuth } from "@/components/AuthProvider";
import { useLightboxNav } from "@/components/LightboxNavProvider";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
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
  SearchUserResult,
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
  const [previewUsers, setPreviewUsers] = useState<SearchUserResult[]>([]);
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
              users?: SearchUserResult[];
              channels?: ChannelSummary[];
              blocks?: BlockSummary[];
            } | null
          ) => {
            if (cancelled) return;
            setPreviewUsers((data?.users ?? []).slice(0, 4));
            setPreviewChannels((data?.channels ?? []).slice(0, 4));
            setPreviewBlocks((data?.blocks ?? []).slice(0, 4));
            setPreviewLoadedQuery(trimmedQuery);
          }
        )
        .catch((err) => {
          if (cancelled || (err instanceof Error && err.name === "AbortError")) {
            return;
          }
          setPreviewUsers([]);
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
    <div ref={searchBoxRef} className="relative min-w-0 flex-1 max-w-xl">
      <form onSubmit={handleSearchSubmit} role="search" className="relative">
        <input
          ref={searchInputRef}
          type="search"
          value={activeQuery}
          onFocus={() => setSearchFocused(true)}
          onChange={(e) => handleQueryInput(e.target.value)}
          placeholder="Search loc.al"
          aria-label="Search loc.al users, channels, and blocks"
          className="h-9 w-full rounded-[var(--arena-radius-1)] border-0 bg-transparent px-2.5 pr-8 text-[15px] text-arena-fg placeholder:text-arena-fg-muted transition-colors hover:bg-arena-surface/70 focus:bg-arena-surface focus:outline-none"
        />
        {activeQuery ? (
          <button
            type="button"
            onClick={() => handleQueryInput("")}
            aria-label="Clear search"
            className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-arena-fg-muted hover:text-arena-fg"
          >
            <X className="h-4 w-4" aria-hidden="true" />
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
                    <p className="px-3.5 py-4 text-[13px] text-arena-fg-muted">
                      Searching &ldquo;{trimmedQuery}&rdquo;...
                    </p>
                  ) : previewUsers.length === 0 &&
                    previewChannels.length === 0 &&
                    previewBlocks.length === 0 ? (
                    <p className="px-3.5 py-4 text-[13px] text-arena-fg-muted">
                      No quick matches for &ldquo;{trimmedQuery}&rdquo;.
                    </p>
                  ) : (
                    <div className="max-h-[420px] divide-y divide-arena-border overflow-y-auto">
                      {previewUsers.length > 0 && (
                        <div className="py-1.5">
                          <p className="px-3.5 py-1 text-[11px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                            Users
                          </p>
                          {previewUsers.map((u) => {
                            const avatar =
                              toMediaUrl(u.avatarPath) || u.avatarUrl || null;
                            const displayName = u.fullName || u.username;
                            const initials = displayName
                              .trim()
                              .slice(0, 2)
                              .toUpperCase();
                            return (
                              <Link
                                key={u.id}
                                href={`/${encodeURIComponent(u.username)}`}
                                onClick={() => setSearchFocused(false)}
                                className="flex items-center justify-between gap-2.5 px-3.5 py-2 text-[13px] transition-colors hover:bg-arena-surface"
                              >
                                <span className="flex min-w-0 items-center gap-2.5">
                                  <span className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full border border-arena-border bg-arena-surface text-[11px] font-medium text-arena-fg-muted">
                                    {avatar ? (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img
                                        src={avatar}
                                        alt=""
                                        referrerPolicy="no-referrer"
                                        className="h-full w-full object-cover"
                                      />
                                    ) : (
                                      initials
                                    )}
                                  </span>
                                  <span className="min-w-0">
                                    <span className="block truncate font-medium text-arena-fg">
                                      {displayName}
                                    </span>
                                    <span className="arena-mono-axis block truncate text-xs text-arena-fg-muted">
                                      @{u.username}
                                    </span>
                                  </span>
                                </span>
                                <span className="flex shrink-0 items-center gap-1.5 text-xs text-arena-fg-muted">
                                  {(u.source === "arena_remote" ||
                                    u.arenaUserId != null) && (
                                    <ArenaOriginMark />
                                  )}
                                  {typeof u.channelCount === "number" && (
                                    <span className="arena-mono-axis">
                                      {u.channelCount}
                                    </span>
                                  )}
                                </span>
                              </Link>
                            );
                          })}
                        </div>
                      )}

                      {previewChannels.length > 0 && (
                        <div className="py-1.5">
                          <p className="px-3.5 py-1 text-[11px] font-medium uppercase tracking-wider text-arena-fg-subtle">
                            Channels
                          </p>
                          {previewChannels.map((ch) => (
                            <Link
                              key={ch.id}
                              href={`/${encodeURIComponent(ch.ownerUsername)}/${encodeURIComponent(ch.slug)}`}
                              onClick={() => setSearchFocused(false)}
                              className="flex items-center justify-between gap-2 px-3.5 py-2 text-[13px] transition-colors hover:bg-arena-surface"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <span className={VISIBILITY_TEXT[ch.visibility]}>
                                  <ArenaIcon
                                    name={VISIBILITY_ICON[ch.visibility]}
                                    size={12}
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
                              <span className="arena-mono-axis shrink-0 text-xs text-arena-fg-muted">
                                {ch.blockCount}
                              </span>
                            </Link>
                          ))}
                        </div>
                      )}

                      {previewBlocks.length > 0 && (
                        <div className="py-1.5">
                          <p className="px-3.5 py-1 text-[11px] font-medium uppercase tracking-wider text-arena-fg-subtle">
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
                                className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2 text-left text-[13px] transition-colors hover:bg-arena-surface"
                              >
                                <span className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface text-[11px] text-arena-fg-muted">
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
                                <span className="shrink-0 text-xs text-arena-fg-muted">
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
                      className="flex w-full cursor-pointer items-center justify-between text-[13px] font-medium text-arena-fg hover:underline"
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
  const isNotificationsActive =
    pathname === "/notifications" || pathname.startsWith("/notifications/");
  const isSettingsActive =
    pathname === "/settings" || pathname.startsWith("/settings/");
  const { theme, themePreference, isDark, toggleTheme } = useTheme();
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
  const searchHandleRef = useRef<TopBarSearchHandle | null>(null);
  const isClient = useIsClient();

  // Desktop-only unread count state (60s client TTL cache)
  const [unreadCount, setUnreadCount] = useState(0);

  // Profile & create popover state (desktop header & mobile bottom dock sheet)
  const [profileOpen, setProfileOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const desktopCreateRef = useRef<HTMLDivElement>(null);
  const desktopCreatePopoverRef = useRef<HTMLDivElement>(null);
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
    estimatedSize: { width: 240, height: 112 },
    align: "end",
    gap: 8,
    padding: 12,
  });

  const profileMenuPos = useClampedPopoverPosition({
    open: profileOpen,
    enabled: isClient,
    triggerRef: profileRef,
    popoverRef: profilePopoverRef,
    estimatedSize: { width: 224, height: 220 },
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
    estimatedSize: { width: 224, height: 220 },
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
    desktopCreateOpen ||
    profileOpen ||
    mobileMenuOpen ||
    mobileCreateOpen;

  // Close open popovers cleanly on route navigation so menus never linger or snap mid-transition
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    if (desktopCreateOpen) setDesktopCreateOpen(false);
    if (profileOpen) setProfileOpen(false);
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
        desktopCreateRef.current &&
        !desktopCreateRef.current.contains(target) &&
        !desktopCreatePopoverRef.current?.contains(target)
      ) {
        setDesktopCreateOpen(false);
      }
      if (
        profileRef.current &&
        !profileRef.current.contains(target) &&
        !profilePopoverRef.current?.contains(target)
      ) {
        setProfileOpen(false);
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
        setDesktopCreateOpen(false);
        setProfileOpen(false);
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
        setDesktopCreateOpen(false);
        setMobileMenuOpen(false);
        setMobileCreateOpen(false);
        setProfileOpen(false);
        searchHandleRef.current?.close();
        if (!authenticated) {
          promptSignIn("create a new channel");
          return;
        }
        setNewChannelOpen(true);
      },
      openArenaConnect: () => {
        setDesktopCreateOpen(false);
        setMobileMenuOpen(false);
        setMobileCreateOpen(false);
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
    setDesktopCreateOpen(false);
    setMobileMenuOpen(false);
    setMobileCreateOpen(false);
    setProfileOpen(false);
    if (!authenticated) {
      promptSignIn("create a new channel");
      return;
    }
    setNewChannelOpen(true);
  };

  const handleOpenAddBlock = () => {
    setDesktopCreateOpen(false);
    setMobileMenuOpen(false);
    setMobileCreateOpen(false);
    setProfileOpen(false);
    if (!authenticated) {
      promptSignIn("add a block");
      return;
    }
    setAddBlockOpen(true);
  };

  const ownerUsername = authUser?.username ?? "local";
  const ownerDisplay = authUser?.fullName || `@${ownerUsername}`;
  const avatarSrc = authUser?.avatarPath
    ? authUser.avatarPath.startsWith("http")
      ? authUser.avatarPath
      : toMediaUrl(authUser.avatarPath)
    : null;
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
          <p className="truncate text-[13px] font-medium text-arena-fg">
            {ownerDisplay}
          </p>
          <p className="arena-mono-axis truncate text-xs text-arena-fg-muted">
            @{ownerUsername}
            {authUser.role === "admin" ? " · admin" : ""}
          </p>
        </div>
      ) : (
        <div className="border-b border-arena-border px-3.5 py-2.5">
          <p className="text-[13px] font-medium text-arena-fg">loc.al Guest</p>
          <p className="mt-0.5 text-xs text-arena-fg-muted">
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
        className="flex items-center gap-2.5 px-3.5 py-2 text-[13px] text-arena-fg transition-colors hover:bg-arena-surface"
      >
        <User className="h-4 w-4 text-arena-fg-muted" aria-hidden="true" />
        <span>Profile</span>
      </Link>

      {surface === "desktop" && (
        <Link
          role="menuitem"
          href="/notifications"
          aria-current={isNotificationsActive ? "page" : undefined}
          onClick={onNavigate}
          className={cn(
            "flex items-center justify-between gap-2 px-3.5 py-2 text-[13px] transition-colors hover:bg-arena-surface",
            isNotificationsActive
              ? "bg-arena-surface/80 font-medium text-arena-fg"
              : "text-arena-fg"
          )}
        >
          <span className="inline-flex items-center gap-2.5">
            <Bell
              className="h-4 w-4 text-arena-fg-muted"
              aria-hidden="true"
            />
            <span>Notifications</span>
          </span>
          {effectiveUnreadCount > 0 && (
            <span className="arena-mono-axis text-xs font-medium text-arena-notification">
              {effectiveUnreadCount}
            </span>
          )}
        </Link>
      )}

      <div className="my-1 border-t border-arena-border" />

      <Link
        role="menuitem"
        href="/settings"
        aria-current={isSettingsActive ? "page" : undefined}
        onClick={onNavigate}
        className={cn(
          "flex items-center gap-2.5 px-3.5 py-2 text-[13px] transition-colors hover:bg-arena-surface",
          isSettingsActive
            ? "bg-arena-surface/80 font-medium text-arena-fg"
            : "text-arena-fg"
        )}
      >
        <Settings
          className="h-4 w-4 text-arena-fg-muted"
          aria-hidden="true"
        />
        <span>Settings</span>
      </Link>

      <button
        type="button"
        role="menuitem"
        onClick={toggleTheme}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-left text-[13px] text-arena-fg transition-colors hover:bg-arena-surface"
      >
        <span className="inline-flex items-center gap-2.5">
          {isDark ? (
            <Sun
              className="h-4 w-4 text-arena-fg-muted"
              aria-hidden="true"
            />
          ) : (
            <Moon
              className="h-4 w-4 text-arena-fg-muted"
              aria-hidden="true"
            />
          )}
          <span>Cycle Theme</span>
        </span>
        <span className="arena-mono-axis text-xs capitalize text-arena-fg-muted">
          {themePreference === "twilight"
            ? `twilight (${theme})`
            : themeLabel}
        </span>
      </button>

      {authenticated && authUser ? (
        <>
          <div className="my-1 border-t border-arena-border" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onNavigate();
              void signOut();
            }}
            className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2 text-left text-[13px] text-arena-fg-secondary transition-colors hover:bg-arena-surface hover:text-arena-private-fg"
          >
            <LogOut
              className="h-4 w-4 text-arena-fg-muted"
              aria-hidden="true"
            />
            <span>Sign out</span>
          </button>
        </>
      ) : surface === "mobile" ? (
        <>
          <div className="my-1 border-t border-arena-border" />
          <div className="px-3.5 py-2">
            <Link
              role="menuitem"
              href="/login"
              onClick={onNavigate}
              className="block rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-2.5 py-1.5 text-center text-[13px] font-medium text-arena-bg transition-opacity hover:opacity-90"
            >
              Sign in
            </Link>
          </div>
        </>
      ) : null}
    </>
  );

  return (
    <>
      {/* Desktop Fixed 58px Seamless Matte Canvas Header (> 520px) — Pure Matte Tier 0, No Bottom Border */}
      <header className="fixed inset-x-0 top-0 z-[30] hidden h-[58px] bg-arena-bg min-[521px]:block">
        <div className="flex h-full w-full items-center justify-between gap-4 px-[var(--arena-topbar-px)]">
          {/* Left: Are.na Mark with explicit 20px (gap-5) breathing room before Search */}
          <div className="flex min-w-0 flex-1 items-center gap-5">
            <Link
              href="/"
              aria-label="loc.al Home"
              className="inline-flex shrink-0 items-center text-arena-fg transition-opacity duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)] hover:opacity-75"
            >
              <ArenaIcon name="ArenaLogo" size={22} label="loc.al" />
            </Link>

            <TopBarSearchBox
              pathname={pathname}
              searchQuery={searchQuery}
              onSearchChange={onSearchChange}
              searchHandleRef={searchHandleRef}
            />
          </div>

          {/* Right: Unified + Create Menu & Circular Avatar Orb */}
          <div className="flex shrink-0 items-center gap-2.5">
            <div ref={desktopCreateRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  setDesktopCreateOpen((prev) => !prev);
                }}
                aria-label="Create block or channel"
                aria-expanded={desktopCreateOpen}
                aria-haspopup="menu"
                title="Add block or new channel"
                className={cn(
                  "inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] text-arena-fg transition-colors duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)]",
                  desktopCreateOpen
                    ? "bg-arena-surface-hover"
                    : "bg-arena-surface hover:bg-arena-surface-hover"
                )}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
              </button>

              {isClient &&
                createPortal(
                  <AnimatePresence>
                    {desktopCreateOpen && (
                      <LiquidGlassSurface
                        key="topbar-desktop-create-menu"
                        ref={desktopCreatePopoverRef}
                        variant="popover"
                        role="menu"
                        aria-label="Create block or channel"
                        variants={glassPopoverVariants}
                        initial="hidden"
                        animate="visible"
                        exit="exit"
                        style={{
                          top: desktopCreatePos ? desktopCreatePos.top : -9999,
                          left: desktopCreatePos
                            ? desktopCreatePos.left
                            : -9999,
                          maxWidth: desktopCreatePos
                            ? desktopCreatePos.maxWidth
                            : undefined,
                          visibility: desktopCreatePos ? "visible" : "hidden",
                        }}
                        className="fixed z-[50] w-60 divide-y divide-arena-border/60 overflow-hidden rounded-xl py-1"
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={handleOpenAddBlock}
                          className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-arena-surface"
                        >
                          <PlusSquare
                            className="h-4 w-4 shrink-0 text-arena-fg-muted"
                            aria-hidden="true"
                          />
                          <span className="min-w-0">
                            <span className="block text-[13px] font-medium text-arena-fg">
                              Add block
                            </span>
                            <span className="block text-xs text-arena-fg-muted">
                              Note, link, image, or file
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={handleOpenNewChannel}
                          className="flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-arena-surface"
                        >
                          <FolderPlus
                            className="h-4 w-4 shrink-0 text-arena-fg-muted"
                            aria-hidden="true"
                          />
                          <span className="min-w-0">
                            <span className="block text-[13px] font-medium text-arena-fg">
                              New channel
                            </span>
                            <span className="block text-xs text-arena-fg-muted">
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
                className="shrink-0 whitespace-nowrap px-1.5 py-1 text-[13px] text-arena-fg-muted transition-colors hover:text-arena-fg"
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
                }}
                aria-label="Profile and settings menu"
                aria-expanded={profileOpen}
                aria-haspopup="menu"
                className={cn(
                  "relative inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border text-xs font-medium text-arena-fg transition-colors duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)]",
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
                  <User className="h-4 w-4 text-arena-fg-muted" aria-hidden="true" />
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
                        className="fixed z-[50] w-56 overflow-hidden rounded-xl py-1"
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

      {/* 58px spacer for fixed desktop canvas header */}
      <div aria-hidden="true" className="hidden h-[58px] min-[521px]:block" />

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
                      <span className="block text-[13px] font-medium text-arena-fg">
                        Add block
                      </span>
                      <span className="block text-xs text-arena-fg-muted">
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
                      <span className="block text-[13px] font-medium text-arena-fg">
                        New channel
                      </span>
                      <span className="block text-xs text-arena-fg-muted">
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
