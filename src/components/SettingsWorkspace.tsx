"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  HardDrive,
  LogOut,
  type LucideIcon,
  Palette,
  RefreshCw,
  User,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useAuth } from "@/components/AuthProvider";
import { AppearanceSplashSection } from "@/components/settings/AppearanceSplashSection";
import { ArenaConnectionSection } from "@/components/settings/ArenaConnectionSection";
import { AutoPruneQuotaSection } from "@/components/settings/AutoPruneQuotaSection";
import { AutopilotChannelsSection } from "@/components/settings/AutopilotChannelsSection";
import { GeneralProfileSection } from "@/components/settings/GeneralProfileSection";
import { StorageCapSection } from "@/components/settings/StorageCapSection";
import { SystemArchiveSection } from "@/components/settings/SystemArchiveSection";
import {
  isSettingsSectionId,
  SETTINGS_NAV_GROUPS,
  SETTINGS_SYNC_SUB_TABS,
  type SettingsNavIconName,
  type SettingsSectionId,
  type SettingsSyncSubTabId,
} from "@/components/settings/settings-types";
import { SmoothViewStage } from "@/components/SmoothTransitions";
import { settingsPanelVariants } from "@/lib/motion";
import {
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  RouteFetchError,
} from "@/lib/route-cache";
import type { QuotaSummaryResponse, SyncStatusResponse } from "@/lib/types";
import { cn } from "@/lib/utils";
import { subscribeVaultMutation } from "@/lib/vault-events";

const DiscoveryCacheSettingsPanel = dynamic(
  () =>
    import("@/components/DiscoveryCacheSettingsPanel").then(
      (m) => m.DiscoveryCacheSettingsPanel
    ),
  {
    ssr: false,
    loading: () => (
      <p className="text-xs text-arena-fg-muted">Loading Discovery cache…</p>
    ),
  }
);

const SYNC_STATUS_KEY = "/api/sync/status";
const SYNC_QUOTA_KEY = "/api/sync/quota";

const SETTINGS_ICON_MAP: Record<SettingsNavIconName, LucideIcon> = {
  User,
  Palette,
  RefreshCw,
  HardDrive,
};

export interface ResolvedSettingsTarget {
  section: SettingsSectionId;
  syncTab?: SettingsSyncSubTabId;
}

function mapLegacySettingsToken(
  raw: string | null | undefined
): ResolvedSettingsTarget | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (!value) return null;

  if (
    value === "account" ||
    value === "general" ||
    value === "profile" ||
    value === "arena-connection"
  ) {
    return { section: "account" };
  }
  if (value === "appearance") {
    return { section: "appearance" };
  }
  if (value === "sync") {
    return { section: "sync" };
  }
  if (value === "autopilot") {
    return { section: "sync", syncTab: "autopilot" };
  }
  if (value === "auto-prune") {
    return { section: "sync", syncTab: "auto-prune" };
  }
  if (value === "discovery-cache") {
    return { section: "sync", syncTab: "discovery-cache" };
  }
  if (value === "storage-cap") {
    return { section: "sync", syncTab: "storage-cap" };
  }
  if (value === "archive" || value === "system") {
    return { section: "archive" };
  }
  if (isSettingsSectionId(value)) {
    return { section: value };
  }
  return null;
}

export function resolveSettingsSectionTarget(
  params: { get: (name: string) => string | null },
  rawHash: string
): ResolvedSettingsTarget | null {
  const cleanHash = rawHash.replace(/^#/, "");
  const rawSection = params.get("section");
  const rawTab = params.get("tab");

  return (
    mapLegacySettingsToken(rawSection) ??
    mapLegacySettingsToken(rawTab) ??
    mapLegacySettingsToken(cleanHash)
  );
}

export function SettingsWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { authenticated, signOut } = useAuth();

  const initialTarget = resolveSettingsSectionTarget(
    searchParams,
    typeof window !== "undefined" ? window.location.hash : ""
  );

  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    () => initialTarget?.section ?? "account"
  );
  const [activeSyncTab, setActiveSyncTab] = useState<SettingsSyncSubTabId>(
    () => initialTarget?.syncTab ?? "autopilot"
  );
  const [mobileView, setMobileView] = useState<"list" | "detail">(() =>
    initialTarget ? "detail" : "list"
  );
  const [signingOut, setSigningOut] = useState(false);

  // Sync section when Next.js searchParams change (e.g. ?section= or ?tab=)
  const searchKey = searchParams.toString();
  const [lastSearchKey, setLastSearchKey] = useState(searchKey);
  if (searchKey !== lastSearchKey) {
    setLastSearchKey(searchKey);
    const nextTarget = resolveSettingsSectionTarget(searchParams, "");
    if (nextTarget) {
      setActiveSection(nextTarget.section);
      if (nextTarget.syncTab) {
        setActiveSyncTab(nextTarget.syncTab);
      }
      setMobileView("detail");
    }
  }

  // Shared Sync & Quota state hydrated once via SWR
  const cachedStatus =
    getCachedRoute<SyncStatusResponse | null>(SYNC_STATUS_KEY, {
      touch: false,
    })?.data ?? null;
  const cachedQuota =
    getCachedRoute<QuotaSummaryResponse | null>(SYNC_QUOTA_KEY, {
      touch: false,
    })?.data ?? null;

  const [status, setStatus] = useState<SyncStatusResponse | null>(cachedStatus);
  const [quota, setQuota] = useState<QuotaSummaryResponse | null>(cachedQuota);
  const [statusLoaded, setStatusLoaded] = useState(Boolean(cachedStatus));
  const statusRequestSeqRef = useRef(0);
  const quotaRequestSeqRef = useRef(0);

  const fetchQuota = useCallback(
    async (
      force = false,
      signal?: AbortSignal,
      options?: { skipRemoteProbe?: boolean }
    ) => {
      const reqSeq = ++quotaRequestSeqRef.current;
      if (force) {
        invalidateRouteCache(SYNC_QUOTA_KEY);
      }

      const url = options?.skipRemoteProbe
        ? `${SYNC_QUOTA_KEY}?skipRemoteProbe=1`
        : SYNC_QUOTA_KEY;

      const applyQuota = (quotaData: QuotaSummaryResponse | null) => {
        if (quotaRequestSeqRef.current !== reqSeq) return;
        if (quotaData) {
          setQuota(quotaData);
        }
      };

      try {
        const quotaData = await fetchRouteSWR<QuotaSummaryResponse>(
          SYNC_QUOTA_KEY,
          () => fetchJsonRoute<QuotaSummaryResponse>(url, { signal }),
          { force, signal, onUpdate: applyQuota }
        ).catch(() => null);
        applyQuota(quotaData);
      } catch {
        // Ignore transient or aborted quota fetches
      }
    },
    []
  );

  const fetchSyncStatus = useCallback(
    async (
      force = false,
      options?: {
        includeQuota?: boolean;
        skipRemoteProbe?: boolean;
        signal?: AbortSignal;
      }
    ) => {
      const includeQuota = options?.includeQuota ?? true;
      const signal = options?.signal;
      const reqSeq = ++statusRequestSeqRef.current;
      if (force) {
        invalidateRouteCache(SYNC_STATUS_KEY);
        if (includeQuota) {
          invalidateRouteCache(SYNC_QUOTA_KEY);
        }
      }

      const applyStatus = (data: SyncStatusResponse | null) => {
        if (statusRequestSeqRef.current !== reqSeq) return;
        setStatus(data);
        setStatusLoaded(true);
      };

      try {
        const statusPromise = fetchRouteSWR<SyncStatusResponse>(
          SYNC_STATUS_KEY,
          () => fetchJsonRoute<SyncStatusResponse>(SYNC_STATUS_KEY, { signal }),
          { force, signal, onUpdate: applyStatus }
        ).catch((err: unknown) => {
          if (err instanceof RouteFetchError && err.status === 401) {
            return null;
          }
          return null;
        });

        const quotaPromise = includeQuota
          ? fetchQuota(force, signal, {
              skipRemoteProbe: options?.skipRemoteProbe,
            })
          : Promise.resolve();

        const [statusData] = await Promise.all([statusPromise, quotaPromise]);

        applyStatus(statusData);
        if (statusData === null && statusRequestSeqRef.current === reqSeq) {
          setQuota(null);
        }
      } catch {
        if (statusRequestSeqRef.current === reqSeq) {
          setStatusLoaded(true);
        }
      }
    },
    [fetchQuota]
  );

  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      void fetchSyncStatus(false, {
        includeQuota: true,
        signal: controller.signal,
      });
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [authenticated, fetchSyncStatus]);

  // Keep Settings live-indexed whenever channels, mirrors, or syncs change anywhere
  useEffect(() => {
    if (!authenticated) return;
    return subscribeVaultMutation((event) => {
      const includeQuota =
        event.kind === "channel-deleted" ||
        event.kind === "mirror-removed" ||
        event.kind === "sync-completed";
      void fetchSyncStatus(true, {
        includeQuota,
        skipRemoteProbe: true,
      });
    });
  }, [authenticated, fetchSyncStatus]);

  const effectiveStatus = authenticated ? status : null;
  const effectiveQuota = authenticated ? quota : null;
  const effectiveStatusLoaded = !authenticated || statusLoaded;

  // Poll sync status while a run is actively queued or running (visibility-aware,
  // settled setTimeout, and decoupled from heavy /api/sync/quota polling)
  const hasActiveRun = Boolean(
    effectiveStatus?.runs?.some(
      (run) => run.status === "running" || run.status === "queued"
    )
  );
  const wasActiveRunRef = useRef(false);

  useEffect(() => {
    if (authenticated && wasActiveRunRef.current && !hasActiveRun) {
      // Refresh local quota counts after a sync run finishes without firing a live remote probe
      void fetchQuota(true, undefined, { skipRemoteProbe: true });
    }
    wasActiveRunRef.current = hasActiveRun;
  }, [authenticated, hasActiveRun, fetchQuota]);

  useEffect(() => {
    if (
      !authenticated ||
      activeSection !== "sync" ||
      activeSyncTab !== "auto-prune"
    ) {
      return;
    }
    const controller = new AbortController();
    void fetchQuota(false, controller.signal, { skipRemoteProbe: true });
    return () => {
      controller.abort();
    };
  }, [authenticated, activeSection, activeSyncTab, fetchQuota]);

  useEffect(() => {
    if (!authenticated || !hasActiveRun) return;
    let cancelled = false;
    let timerId: number | null = null;
    let activeController: AbortController | null = null;

    const scheduleNext = () => {
      if (cancelled || document.hidden) return;
      timerId = window.setTimeout(() => {
        timerId = null;
        void tick();
      }, 3500);
    };

    const tick = async () => {
      if (cancelled || document.hidden) return;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      await fetchSyncStatus(true, {
        includeQuota: false,
        signal: controller.signal,
      });
      scheduleNext();
    };

    const handleVisibilityChange = () => {
      if (cancelled) return;
      if (document.hidden) {
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
      } else if (timerId === null) {
        void tick();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    scheduleNext();

    return () => {
      cancelled = true;
      activeController?.abort();
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [authenticated, hasActiveRun, fetchSyncStatus]);

  // Listen to hashchange & popstate for external links and browser Back/Forward
  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncFromLocation = () => {
      const params = new URLSearchParams(window.location.search);
      const target = resolveSettingsSectionTarget(params, window.location.hash);
      if (target) {
        setActiveSection(target.section);
        if (target.syncTab) {
          setActiveSyncTab(target.syncTab);
        }
        setMobileView("detail");
      }
    };

    window.addEventListener("hashchange", syncFromLocation);
    window.addEventListener("popstate", syncFromLocation);
    return () => {
      window.removeEventListener("hashchange", syncFromLocation);
      window.removeEventListener("popstate", syncFromLocation);
    };
  }, []);

  const selectSection = useCallback((id: SettingsSectionId) => {
    setActiveSection(id);
    setMobileView("detail");
    if (typeof window !== "undefined") {
      const targetUrl = `/settings#${id}`;
      if (
        window.location.pathname !== "/settings" ||
        window.location.search !== "" ||
        window.location.hash !== `#${id}`
      ) {
        window.history.replaceState(null, "", targetUrl);
      }
      if (window.scrollY > 120) {
        window.scrollTo({ top: 0, behavior: "auto" });
      }
    }
  }, []);

  const selectSyncSubTab = useCallback((subTab: SettingsSyncSubTabId) => {
    setActiveSection("sync");
    setActiveSyncTab(subTab);
    setMobileView("detail");
    if (typeof window !== "undefined") {
      const targetUrl = `/settings#${subTab}`;
      if (
        window.location.pathname !== "/settings" ||
        window.location.search !== "" ||
        window.location.hash !== `#${subTab}`
      ) {
        window.history.replaceState(null, "", targetUrl);
      }
    }
  }, []);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
      router.push("/");
    } finally {
      setSigningOut(false);
    }
  };

  const allNavItems = SETTINGS_NAV_GROUPS.flatMap((g) => g.items);
  const activeItem =
    allNavItems.find((item) => item.id === activeSection) ?? allNavItems[0];

  const renderActiveSection = () => {
    switch (activeSection) {
      case "account":
        return (
          <div className="space-y-8">
            <GeneralProfileSection />

            <div className="border-t border-arena-border pt-6">
              <ArenaConnectionSection
                status={effectiveStatus}
                statusLoaded={effectiveStatusLoaded}
                onRefreshStatus={fetchSyncStatus}
              />
            </div>

            {authenticated && (
              <div className="border-t border-arena-border pt-6">
                <div className="arena-settings-card flex-col items-start sm:flex-row sm:items-center">
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-sm font-medium text-arena-fg">Session</p>
                    <p className="text-xs text-arena-fg-muted">
                      Sign out of this browser. Your local archive and channels remain preserved.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={signingOut}
                    onClick={() => void handleSignOut()}
                    className="arena-settings-btn border border-arena-private-border bg-arena-bg text-arena-private-fg hover:bg-arena-private-bg"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{signingOut ? "Signing out…" : "Sign out"}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      case "appearance":
        return <AppearanceSplashSection />;
      case "sync":
        return (
          <div className="space-y-6">
            <div className="space-y-3">
              <h2 className="arena-settings-heading">Sync &amp; Storage</h2>
              <div
                role="tablist"
                aria-label="Sync and storage sections"
                className="inline-flex flex-wrap items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-1"
              >
                {SETTINGS_SYNC_SUB_TABS.map((tab) => {
                  const selected = activeSyncTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      id={`sync-subtab-${tab.id}`}
                      aria-selected={selected}
                      aria-controls={`sync-subpanel-${tab.id}`}
                      onClick={() => selectSyncSubTab(tab.id)}
                      className={cn(
                        "min-h-[30px] cursor-pointer rounded-[var(--arena-radius-1)] px-3 py-1 text-xs font-medium transition-colors",
                        selected
                          ? "bg-arena-bg text-arena-fg shadow-[inset_0_0_0_1px_var(--arena-border)]"
                          : "text-arena-fg-muted hover:text-arena-fg"
                      )}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <SmoothViewStage viewKey={activeSyncTab}>
              <div
                id={`sync-subpanel-${activeSyncTab}`}
                role="tabpanel"
                aria-labelledby={`sync-subtab-${activeSyncTab}`}
                className="min-w-0"
              >
                {activeSyncTab === "autopilot" && (
                  <AutopilotChannelsSection
                    status={effectiveStatus}
                    statusLoaded={effectiveStatusLoaded}
                    onRefreshStatus={fetchSyncStatus}
                  />
                )}
                {activeSyncTab === "auto-prune" && (
                  <AutoPruneQuotaSection
                    status={effectiveStatus}
                    quota={effectiveQuota}
                    onRefreshStatus={fetchSyncStatus}
                  />
                )}
                {activeSyncTab === "discovery-cache" && (
                  <DiscoveryCacheSettingsPanel embedded />
                )}
                {activeSyncTab === "storage-cap" && (
                  <details
                    open
                    className="rounded-lg border border-arena-surface bg-arena-surface/30 p-4"
                  >
                    <summary className="cursor-pointer select-none text-sm font-medium text-arena-text">
                      Local Storage Cap &amp; Auto-Eviction
                    </summary>
                    <div className="mt-4 border-t border-arena-surface pt-4">
                      <StorageCapSection />
                    </div>
                  </details>
                )}
              </div>
            </SmoothViewStage>
          </div>
        );
      case "archive":
        return <SystemArchiveSection />;
    }
  };

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-settings-shell">
        {/* Compact Page Header */}
        <header
          className={cn(
            "mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-arena-border pb-5",
            mobileView === "detail" && "max-[900px]:hidden"
          )}
        >
          <div className="min-w-0">
            <h1 className="text-balance text-2xl font-medium tracking-tight text-arena-fg md:text-3xl">
              Settings
            </h1>
          </div>
        </header>

        {/* Are.na 12-Column Section-Switched Settings Grid */}
        <div className="arena-settings-grid">
          {/* Desktop Sticky Left Rail & Mobile List View */}
          <aside
            className={cn(
              "arena-settings-rail",
              mobileView === "detail" && "max-[900px]:hidden"
            )}
          >
            <nav
              aria-label="Settings navigation"
              role="tablist"
              aria-orientation="vertical"
            >
              {SETTINGS_NAV_GROUPS.map((group, groupIndex) => (
                <div key={group.id}>
                  {groupIndex > 0 && (
                    <div
                      aria-hidden="true"
                      className="arena-settings-nav-divider"
                    />
                  )}
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      const active = activeSection === item.id;
                      const Icon = SETTINGS_ICON_MAP[item.icon];
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="tab"
                          id={`settings-tab-${item.id}`}
                          aria-selected={active}
                          aria-controls={item.id}
                          data-active={active ? "true" : undefined}
                          aria-current={active ? "page" : undefined}
                          onClick={() => selectSection(item.id)}
                          className="arena-settings-nav-item max-[900px]:min-h-[44px]"
                        >
                          <span className="flex min-w-0 items-center gap-2.5">
                            <Icon
                              className={cn(
                                "h-4 w-4 shrink-0 transition-colors",
                                active
                                  ? "text-arena-fg"
                                  : "text-arena-fg-muted"
                              )}
                              aria-hidden="true"
                            />
                            <span className="truncate">{item.label}</span>
                          </span>
                          <ChevronRight
                            className="h-4 w-4 shrink-0 text-arena-fg-muted"
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </nav>
          </aside>

          {/* Right Active Section Column & Mobile Detail View */}
          <div
            className={cn(
              "arena-settings-column",
              mobileView === "list" && "max-[900px]:hidden"
            )}
          >
            {/* Mobile Compact Back Bar (<= 900px) */}
            <div className="mb-1 flex items-center gap-2 border-b border-arena-border pb-3 min-[901px]:hidden">
              <button
                type="button"
                onClick={() => {
                  setMobileView("list");
                  if (typeof window !== "undefined" && window.scrollY > 0) {
                    window.scrollTo({ top: 0, behavior: "auto" });
                  }
                }}
                className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 text-sm text-arena-fg-muted transition-colors hover:text-arena-fg"
              >
                <ChevronLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Settings</span>
              </button>
              <span className="text-sm text-arena-fg-subtle" aria-hidden="true">
                /
              </span>
              <span className="truncate text-sm font-medium text-arena-fg">
                {activeItem.label}
              </span>
            </div>

            <div className="relative grid min-w-0 items-start">
              <AnimatePresence initial={false}>
                <motion.section
                  key={activeSection}
                  id={activeSection}
                  role="tabpanel"
                  aria-labelledby={`settings-tab-${activeSection}`}
                  variants={settingsPanelVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                  className="arena-settings-section col-start-1 row-start-1 w-full min-w-0"
                >
                  {renderActiveSection()}
                </motion.section>
              </AnimatePresence>
            </div>
          </div>
        </div>

      </main>
    </div>
  );
}
