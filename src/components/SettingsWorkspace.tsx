"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import {
  ChevronLeft,
  ChevronRight,
  Compass,
  HardDrive,
  Link2,
  type LucideIcon,
  Palette,
  RefreshCw,
  SlidersHorizontal,
  User,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { ArenaIcon } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { AppearanceSplashSection } from "@/components/settings/AppearanceSplashSection";
import { ArenaConnectionSection } from "@/components/settings/ArenaConnectionSection";
import { AutoPruneQuotaSection } from "@/components/settings/AutoPruneQuotaSection";
import { AutopilotChannelsSection } from "@/components/settings/AutopilotChannelsSection";
import { GeneralProfileSection } from "@/components/settings/GeneralProfileSection";
import { SystemArchiveSection } from "@/components/settings/SystemArchiveSection";
import {
  isSettingsSectionId,
  SETTINGS_NAV_GROUPS,
  type SettingsNavIconName,
  type SettingsSectionId,
} from "@/components/settings/settings-types";
import { useTheme } from "@/hooks/use-theme";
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
  Link2,
  RefreshCw,
  HardDrive,
  Compass,
  SlidersHorizontal,
};

function resolveSettingsSectionTarget(
  params: { get: (name: string) => string | null },
  rawHash: string
): SettingsSectionId | null {
  const cleanHash = rawHash.replace(/^#/, "");
  const rawSection = params.get("section");
  const rawTab = params.get("tab");

  if (isSettingsSectionId(rawSection)) {
    return rawSection;
  }
  if (rawTab === "profile") {
    return "general";
  }
  if (rawTab === "appearance") {
    return "appearance";
  }
  if (isSettingsSectionId(cleanHash)) {
    return cleanHash;
  }
  return null;
}

export function SettingsWorkspace() {
  const searchParams = useSearchParams();
  const { authenticated } = useAuth();
  const { theme, themePreference } = useTheme();

  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    () =>
      resolveSettingsSectionTarget(
        searchParams,
        typeof window !== "undefined" ? window.location.hash : ""
      ) ?? "general"
  );
  const [mobileView, setMobileView] = useState<"list" | "detail">(() => {
    const initialTarget = resolveSettingsSectionTarget(
      searchParams,
      typeof window !== "undefined" ? window.location.hash : ""
    );
    return initialTarget ? "detail" : "list";
  });

  // Sync section when Next.js searchParams change (e.g. ?section= or ?tab=)
  const searchKey = searchParams.toString();
  const [lastSearchKey, setLastSearchKey] = useState(searchKey);
  if (searchKey !== lastSearchKey) {
    setLastSearchKey(searchKey);
    const nextTarget = resolveSettingsSectionTarget(searchParams, "");
    if (nextTarget) {
      setActiveSection(nextTarget);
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
    if (!authenticated || activeSection !== "auto-prune") return;
    const controller = new AbortController();
    void fetchQuota(false, controller.signal, { skipRemoteProbe: true });
    return () => {
      controller.abort();
    };
  }, [authenticated, activeSection, fetchQuota]);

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
        setActiveSection(target);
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
      if (window.scrollY > 0) {
        window.scrollTo({ top: 0, behavior: "auto" });
      }
    }
  }, []);

  const allNavItems = SETTINGS_NAV_GROUPS.flatMap((g) => g.items);
  const activeItem =
    allNavItems.find((item) => item.id === activeSection) ?? allNavItems[0];

  const renderActiveSection = () => {
    switch (activeSection) {
      case "general":
        return <GeneralProfileSection />;
      case "appearance":
        return <AppearanceSplashSection />;
      case "arena-connection":
        return (
          <ArenaConnectionSection
            status={effectiveStatus}
            statusLoaded={effectiveStatusLoaded}
            onRefreshStatus={fetchSyncStatus}
          />
        );
      case "autopilot":
        return (
          <AutopilotChannelsSection
            status={effectiveStatus}
            statusLoaded={effectiveStatusLoaded}
            onRefreshStatus={fetchSyncStatus}
          />
        );
      case "auto-prune":
        return (
          <AutoPruneQuotaSection
            status={effectiveStatus}
            quota={effectiveQuota}
            onRefreshStatus={fetchSyncStatus}
          />
        );
      case "discovery-cache":
        return <DiscoveryCacheSettingsPanel embedded />;
      case "system":
        return <SystemArchiveSection />;
    }
  };

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-settings-shell pb-[max(5.5rem,calc(4.25rem+env(safe-area-inset-bottom)))] min-[521px]:pb-16">
        {/* Compact Page Header */}
        <header
          className={cn(
            "mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-arena-surface pb-5",
            mobileView === "detail" && "max-[900px]:hidden"
          )}
        >
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 text-xs text-arena-fg-muted">
              <ArenaIcon name="ArenaLogo" size={12} />
              <span className="capitalize">
                {theme}
                {themePreference === "twilight" ? " · Twilight" : ""}
              </span>
            </div>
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
            <div className="mb-1 flex items-center gap-2 border-b border-arena-surface pb-3 min-[901px]:hidden">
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

            <AnimatePresence mode="wait" initial={false}>
              <motion.section
                key={activeSection}
                id={activeSection}
                role="tabpanel"
                aria-labelledby={`settings-tab-${activeSection}`}
                variants={settingsPanelVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
                className="arena-settings-section"
              >
                {renderActiveSection()}
              </motion.section>
            </AnimatePresence>
          </div>
        </div>
      </main>
    </div>
  );
}
