"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  Archive,
  ArrowRight,
  HardDrive,
  RefreshCw,
  X,
} from "lucide-react";
import { ArenaIcon } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { useDismissFloatingLayersOnOpen } from "@/hooks/use-floating-layer";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import {
  backdropVariants,
  glassModalVariants,
} from "@/lib/motion";
import { safeReadJson } from "@/lib/route-cache";
import type { SyncStatusResponse, UserPreferencesSummary } from "@/lib/types";
import {
  GUEST_SHOW_LANDING_SPLASH_KEY,
  SESSION_SPLASH_SEEN_KEY,
  shouldAutoOpenLandingSplash,
  summarizeSyncBridgeStatus,
} from "@/lib/vault-navigation";
import { subscribeVaultMutation } from "@/lib/vault-events";
import { cn } from "@/lib/utils";

interface LocalVaultCounts {
  channels: number;
  blocks: number;
  pruned: number;
  loaded: boolean;
}

interface VaultOverlayContextValue {
  open: boolean;
  openSplash: () => void;
  dismiss: () => void;
  showLandingSplash: boolean;
  savingSplashPref: boolean;
  setShowLandingSplash: (next: boolean) => Promise<void>;
  syncStatus: SyncStatusResponse | null;
  counts: LocalVaultCounts;
  refreshVaultSummary: () => Promise<void>;
}

const VaultOverlayContext = createContext<VaultOverlayContextValue | null>(null);

function readGuestSplashPreference(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return window.localStorage.getItem(GUEST_SHOW_LANDING_SPLASH_KEY) !== "false";
  } catch {
    return true;
  }
}

function writeGuestSplashPreference(next: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(GUEST_SHOW_LANDING_SPLASH_KEY, next ? "true" : "false");
  } catch {
    // ignore storage restrictions
  }
}

function readSessionSplashSeen(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(SESSION_SPLASH_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

function markSessionSplashSeen(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(SESSION_SPLASH_SEEN_KEY, "1");
  } catch {
    // ignore storage restrictions
  }
}

export function useVaultOverlay(): VaultOverlayContextValue {
  const ctx = useContext(VaultOverlayContext);
  if (!ctx) {
    return {
      open: false,
      openSplash: () => {},
      dismiss: () => {},
      showLandingSplash: true,
      savingSplashPref: false,
      setShowLandingSplash: async () => {},
      syncStatus: null,
      counts: { channels: 0, blocks: 0, pruned: 0, loaded: false },
      refreshVaultSummary: async () => {},
    };
  }
  return ctx;
}

export function VaultOverlayProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    loading: authLoading,
    authenticated,
    preferences,
    applyAuthSnapshot,
  } = useAuth();

  const [open, setOpen] = useState(false);
  useDismissFloatingLayersOnOpen(open);
  const [guestSplashPref, setGuestSplashPref] = useState<boolean>(true);
  const [savingSplashPref, setSavingSplashPref] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatusResponse | null>(null);
  const [counts, setCounts] = useState<LocalVaultCounts>({
    channels: 0,
    blocks: 0,
    pruned: 0,
    loaded: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const evaluatedHomeVisitRef = useRef(false);
  const splashRef = useRef<HTMLDivElement>(null);
  const summaryFetchedAtRef = useRef<number>(0);
  const summaryInflightRef = useRef<Promise<void> | null>(null);
  const openRef = useRef<boolean>(false);
  const preferencesRef = useRef<UserPreferencesSummary>(preferences);

  const VAULT_SUMMARY_CACHE_TTL_MS = 30_000;

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    preferencesRef.current = preferences;
  }, [preferences]);

  // Sync unauthenticated guest browser preference on client mount
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setGuestSplashPref(readGuestSplashPreference());
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const showLandingSplash = authenticated
    ? (preferences.showLandingSplash ?? true)
    : guestSplashPref;

  const setShowLandingSplash = useCallback(
    async (next: boolean) => {
      if (!authenticated) {
        setGuestSplashPref(next);
        writeGuestSplashPreference(next);
        return;
      }

      const previousValue = preferencesRef.current.showLandingSplash ?? true;
      setSavingSplashPref(true);
      // Optimistically update context against the latest live preferences ref
      applyAuthSnapshot({
        preferences: {
          ...preferencesRef.current,
          showLandingSplash: next,
        },
      });

      try {
        const res = await fetch("/api/auth/preferences", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ showLandingSplash: next }),
        });
        const data = (await res.json().catch(() => null)) as {
          preferences?: UserPreferencesSummary;
        } | null;
        if (res.ok && data?.preferences) {
          applyAuthSnapshot({ preferences: data.preferences });
        } else {
          // Revert only showLandingSplash against live preferences so concurrent edits survive
          applyAuthSnapshot({
            preferences: {
              ...preferencesRef.current,
              showLandingSplash: previousValue,
            },
          });
        }
      } catch {
        applyAuthSnapshot({
          preferences: {
            ...preferencesRef.current,
            showLandingSplash: previousValue,
          },
        });
      } finally {
        setSavingSplashPref(false);
      }
    },
    [authenticated, applyAuthSnapshot]
  );

  const refreshVaultSummary = useCallback(async (force = false) => {
    const now = Date.now();
    if (
      !force &&
      summaryFetchedAtRef.current > 0 &&
      now - summaryFetchedAtRef.current < VAULT_SUMMARY_CACHE_TTL_MS
    ) {
      return;
    }
    if (summaryInflightRef.current) {
      return summaryInflightRef.current;
    }

    setRefreshing(true);
    const task = (async () => {
      try {
        const [syncRes, channelsRes, blocksRes] = await Promise.all([
          fetch("/api/sync/status", { cache: "no-store" }).catch(() => null),
          fetch("/api/channels", { cache: "no-store" }).catch(() => null),
          fetch("/api/blocks?limit=1", { cache: "no-store" }).catch(() => null),
        ]);

        let nextSync: SyncStatusResponse | null = null;
        if (syncRes && syncRes.ok) {
          const parsedSync = await safeReadJson<SyncStatusResponse>(syncRes);
          nextSync =
            typeof parsedSync.connected === "boolean"
              ? (parsedSync as SyncStatusResponse)
              : null;
          setSyncStatus(nextSync);
        } else {
          setSyncStatus(null);
        }

        let channelCount = 0;
        if (channelsRes && channelsRes.ok) {
          const chData = await safeReadJson<{
            channels?: unknown[];
          }>(channelsRes);
          channelCount = Array.isArray(chData?.channels)
            ? chData.channels.length
            : 0;
        }

        let blockCount = 0;
        if (blocksRes && blocksRes.ok) {
          const blkData = await safeReadJson<{
            total?: number;
            blocks?: unknown[];
          }>(blocksRes);
          blockCount =
            typeof blkData?.total === "number"
              ? blkData.total
              : Array.isArray(blkData?.blocks)
                ? blkData.blocks.length
                : 0;
        }

        const prunedCount =
          nextSync?.archivedConnections?.length ??
          nextSync?.stats?.archivedLocalOnlyCount ??
          0;

        setCounts({
          channels: channelCount,
          blocks: blockCount,
          pruned: prunedCount,
          loaded: true,
        });
        summaryFetchedAtRef.current = Date.now();
      } catch {
        // Keep last known vault summary counts if any transient error occurs
      } finally {
        summaryInflightRef.current = null;
        setRefreshing(false);
      }
    })();

    summaryInflightRef.current = task;
    return task;
  }, []);

  // Open the Liquid Glass splash screen at most once per browser session on home visits
  useEffect(() => {
    if (pathname !== "/") {
      evaluatedHomeVisitRef.current = false;
      return;
    }
    if (authLoading || typeof window === "undefined") return;
    if (evaluatedHomeVisitRef.current) return;

    const effectivePref = authenticated
      ? (preferences.showLandingSplash ?? true)
      : readGuestSplashPreference();

    if (
      !shouldAutoOpenLandingSplash({
        pathname,
        search: window.location.search,
        showLandingSplash: effectivePref,
        seenThisSession: readSessionSplashSeen(),
      })
    ) {
      evaluatedHomeVisitRef.current = true;
      return;
    }

    const timer = window.setTimeout(() => {
      evaluatedHomeVisitRef.current = true;
      markSessionSplashSeen();
      setOpen(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pathname, authLoading, authenticated, preferences.showLandingSplash]);

  // Strictly defer the 3 summary fetches until the splash overlay opens (cached 30s)
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        void refreshVaultSummary(false);
      }
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, refreshVaultSummary]);

  // Bust the 30s TTL immediately on any vault mutation and live-refresh if open
  useEffect(() => {
    return subscribeVaultMutation(() => {
      summaryFetchedAtRef.current = 0;
      if (openRef.current) {
        void refreshVaultSummary(true);
      }
    });
  }, [refreshVaultSummary]);

  const dismiss = useCallback(() => {
    markSessionSplashSeen();
    setOpen(false);
  }, []);

  const openSplash = useCallback(() => {
    setOpen(true);
  }, []);

  useModalAccessibility({
    containerRef: splashRef,
    open,
    onClose: dismiss,
  });

  const syncSummary = useMemo(
    () => summarizeSyncBridgeStatus(syncStatus),
    [syncStatus]
  );

  const navigateAndClose = useCallback(
    (href: string) => {
      setOpen(false);
      router.push(href);
    },
    [router]
  );

  const value = useMemo<VaultOverlayContextValue>(
    () => ({
      open,
      openSplash,
      dismiss,
      showLandingSplash,
      savingSplashPref,
      setShowLandingSplash,
      syncStatus,
      counts,
      refreshVaultSummary,
    }),
    [
      open,
      openSplash,
      dismiss,
      showLandingSplash,
      savingSplashPref,
      setShowLandingSplash,
      syncStatus,
      counts,
      refreshVaultSummary,
    ]
  );

  return (
    <VaultOverlayContext.Provider value={value}>
      {children}

      <AnimatePresence>
        {open && (
          <motion.div
            key="vault-landing-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="loc.al database landing overview"
            variants={backdropVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            onClick={(e) => {
              if (e.target === e.currentTarget) dismiss();
            }}
            className="arena-scrim fixed inset-0 z-[80] flex items-center justify-center p-4 sm:p-6"
          >
            <LiquidGlassSurface
              ref={splashRef}
              variant="modal"
              specularSheen
              variants={glassModalVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="relative w-full max-w-[540px] overflow-hidden rounded-2xl p-6 sm:p-8"
            >
              {/* Header row */}
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5 text-arena-fg">
                  <ArenaIcon name="ArenaLogo" size={18} label="loc.al" />
                  <span className="text-lg font-bold tracking-tight">
                    loc.al
                  </span>
                </div>

                <button
                  type="button"
                  onClick={dismiss}
                  aria-label="Close splash screen"
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-arena-border/60 bg-arena-bg/40 text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* Three ultra-simple primary vault destinations */}
              <div className="arena-liquid-glass-well mt-6 divide-y divide-arena-border/60 rounded-[var(--arena-radius-1)]">
                {/* 1. Pruned Files */}
                <button
                  type="button"
                  onClick={() => navigateAndClose("/offline?view=pruned")}
                  className="group flex w-full cursor-pointer items-center justify-between gap-4 px-4 py-3.5 text-left transition-colors hover:bg-arena-surface/60 first:rounded-t-[var(--arena-radius-1)]"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <Archive
                      className="mt-0.5 h-4 w-4 shrink-0 text-arena-fg-secondary"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <div className="flex items-baseline gap-2">
                        <span className="text-sm font-semibold text-arena-fg">
                          Pruned Files
                        </span>
                        <span className="arena-mono-axis text-[0.78125rem] font-medium text-arena-open-fg">
                          {counts.loaded ? counts.pruned : "—"}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[0.78125rem] text-arena-fg-muted">
                        Archived locally · SHA-256
                      </p>
                    </div>
                  </div>
                  <ArrowRight
                    className="h-4 w-4 shrink-0 text-arena-fg-subtle transition-colors group-hover:text-arena-fg"
                    aria-hidden="true"
                  />
                </button>

                {/* 2. Sync Bridge live status */}
                <button
                  type="button"
                  onClick={() => navigateAndClose("/settings#autopilot")}
                  className="group flex w-full cursor-pointer items-center justify-between gap-4 px-4 py-3.5 text-left transition-colors hover:bg-arena-surface/60"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <RefreshCw
                      className={cn(
                        "mt-0.5 h-4 w-4 shrink-0 text-arena-fg-secondary",
                        (syncSummary.isRunning || refreshing) &&
                          "animate-spin motion-reduce:animate-none"
                      )}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <span className="block text-sm font-semibold text-arena-fg">
                        Sync Bridge
                      </span>
                      <p className="arena-mono-axis mt-0.5 truncate text-[0.78125rem] text-arena-fg-muted">
                        {syncSummary.headline}
                      </p>
                    </div>
                  </div>
                  <ArrowRight
                    className="h-4 w-4 shrink-0 text-arena-fg-subtle transition-colors group-hover:text-arena-fg"
                    aria-hidden="true"
                  />
                </button>

                {/* 3. Offline View */}
                <button
                  type="button"
                  onClick={() => navigateAndClose("/offline")}
                  className="group flex w-full cursor-pointer items-center justify-between gap-4 px-4 py-3.5 text-left transition-colors hover:bg-arena-surface/60 last:rounded-b-[var(--arena-radius-1)]"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <HardDrive
                      className="mt-0.5 h-4 w-4 shrink-0 text-arena-fg-secondary"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-sm font-semibold text-arena-fg">
                          Offline View
                        </span>
                        <span className="arena-mono-axis text-[0.78125rem] text-arena-fg-muted">
                          {counts.loaded
                            ? `${counts.channels} channels · ${counts.blocks} blocks`
                            : "—"}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[0.78125rem] text-arena-fg-muted">
                        Local disk mirror
                      </p>
                    </div>
                  </div>
                  <ArrowRight
                    className="h-4 w-4 shrink-0 text-arena-fg-subtle transition-colors group-hover:text-arena-fg"
                    aria-hidden="true"
                  />
                </button>
              </div>

              {/* Footer: per-account home visit toggle + primary Feed CTA */}
              <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-arena-border/50 pt-4">
                <button
                  type="button"
                  role="switch"
                  aria-checked={showLandingSplash}
                  disabled={savingSplashPref}
                  onClick={() => void setShowLandingSplash(!showLandingSplash)}
                  className="group inline-flex cursor-pointer items-center gap-2.5 text-left disabled:opacity-60"
                >
                  <span
                    className={cn(
                      "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border p-0.5 transition-colors",
                      showLandingSplash
                        ? "justify-end border-arena-fg bg-arena-fg"
                        : "justify-start border-arena-border-strong bg-arena-surface"
                    )}
                  >
                    <span
                      className={cn(
                        "block h-3.5 w-3.5 rounded-full shadow-sm",
                        showLandingSplash
                          ? "bg-arena-bg"
                          : "bg-arena-fg-muted"
                      )}
                    />
                  </span>
                  <span className="text-xs text-arena-fg-secondary transition-colors group-hover:text-arena-fg">
                    Show on visit
                  </span>
                </button>

                <button
                  type="button"
                  onClick={dismiss}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-[var(--arena-radius-1)] bg-arena-fg px-5 py-2.5 text-xs font-semibold text-arena-bg transition-opacity hover:opacity-90"
                >
                  <span>Enter Feed</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </LiquidGlassSurface>
          </motion.div>
        )}
      </AnimatePresence>
    </VaultOverlayContext.Provider>
  );
}
