"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { ChevronRight } from "lucide-react";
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
  SETTINGS_SECTION_IDS,
  type SettingsSectionId,
} from "@/components/settings/settings-types";
import { useTheme } from "@/hooks/use-theme";
import {
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  invalidateRouteCache,
  RouteFetchError,
} from "@/lib/route-cache";
import type { QuotaSummaryResponse, SyncStatusResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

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

export function SettingsWorkspace() {
  const searchParams = useSearchParams();
  const { authenticated } = useAuth();
  const { theme, themePreference } = useTheme();

  const [activeSection, setActiveSection] =
    useState<SettingsSectionId>("general");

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

  // Jump helper with hash sync
  const jumpToSection = useCallback((id: SettingsSectionId, smooth = true) => {
    setActiveSection(id);
    if (typeof window !== "undefined") {
      const targetHash = `#${id}`;
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, "", `${window.location.pathname}${targetHash}`);
      }
      const el = document.getElementById(id);
      if (el) {
        el.scrollIntoView({
          behavior: smooth ? "smooth" : "auto",
          block: "start",
        });
      }
    }
  }, []);

  // Honor initial #hash, ?section=<id>, or legacy ?tab=profile|appearance
  useEffect(() => {
    if (typeof window === "undefined") return;
    const rawHash = window.location.hash.replace(/^#/, "");
    const rawSection = searchParams.get("section");
    const rawTab = searchParams.get("tab");

    let target: SettingsSectionId | null = null;
    if (isSettingsSectionId(rawHash)) {
      target = rawHash;
    } else if (isSettingsSectionId(rawSection)) {
      target = rawSection;
    } else if (rawTab === "profile") {
      target = "general";
    } else if (rawTab === "appearance") {
      target = "appearance";
    }

    if (target) {
      const resolvedTarget = target;
      const timer = window.setTimeout(() => {
        setActiveSection(resolvedTarget);
        const el = document.getElementById(resolvedTarget);
        el?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 90);
      return () => window.clearTimeout(timer);
    }
  }, [searchParams]);

  // IntersectionObserver scroll-spy across all 7 anchored sections
  useEffect(() => {
    if (typeof window === "undefined" || !("IntersectionObserver" in window)) {
      return;
    }
    const elements = SETTINGS_SECTION_IDS.map((id) =>
      document.getElementById(id)
    ).filter((el): el is HTMLElement => el !== null);
    if (elements.length === 0) return;

    const visibleRatios = new Map<SettingsSectionId, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.id;
          if (isSettingsSectionId(id)) {
            if (entry.isIntersecting) {
              visibleRatios.set(id, entry.intersectionRatio);
            } else {
              visibleRatios.delete(id);
            }
          }
        }
        if (visibleRatios.size > 0) {
          // Pick the topmost visible section in document order
          for (const id of SETTINGS_SECTION_IDS) {
            if (visibleRatios.has(id)) {
              setActiveSection(id);
              break;
            }
          }
        }
      },
      {
        rootMargin: "-80px 0px -55% 0px",
        threshold: [0, 0.1, 0.25, 0.5],
      }
    );

    for (const el of elements) {
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  const allNavItems = SETTINGS_NAV_GROUPS.flatMap((g) => g.items);

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="arena-settings-shell pb-[max(5.5rem,calc(4.25rem+env(safe-area-inset-bottom)))] min-[521px]:pb-16">
        {/* Compact Page Header */}
        <header className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-arena-surface pb-5">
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

        {/* Mobile / Tablet Compact Horizontal Scroll-Snap Rail */}
        <nav
          aria-label="Settings sections"
          className="mb-6 flex snap-x gap-1.5 overflow-x-auto border-b border-arena-surface pb-3 min-[901px]:hidden"
        >
          {allNavItems.map((item) => {
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-active={active ? "true" : undefined}
                aria-current={active ? "location" : undefined}
                onClick={() => jumpToSection(item.id)}
                className={cn(
                  "shrink-0 snap-start cursor-pointer whitespace-nowrap rounded-[var(--arena-radius-1)] px-3 py-1.5 text-xs transition-colors",
                  active
                    ? "bg-arena-gray-2 font-medium text-arena-fg"
                    : "bg-arena-bg text-arena-fg-secondary hover:bg-arena-gray-1 hover:text-arena-fg"
                )}
              >
                {item.shortLabel}
              </button>
            );
          })}
        </nav>

        {/* Are.na 12-Column Settings Grid */}
        <div className="arena-settings-grid">
          {/* Desktop Sticky Left Rail */}
          <aside className="arena-settings-rail max-[900px]:hidden">
            <nav aria-label="Settings navigation">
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
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-active={active ? "true" : undefined}
                          aria-current={active ? "location" : undefined}
                          onClick={() => jumpToSection(item.id)}
                          className="arena-settings-nav-item"
                        >
                          <span className="truncate">{item.label}</span>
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

          {/* Center Settings Column */}
          <div className="arena-settings-column">
            <section id="general" className="arena-settings-section">
              <GeneralProfileSection />
            </section>

            <section
              id="appearance"
              className="arena-settings-section border-t border-arena-surface pt-8"
            >
              <AppearanceSplashSection />
            </section>

            <section
              id="arena-connection"
              className="arena-settings-section border-t border-arena-surface pt-8"
            >
              <ArenaConnectionSection
                status={effectiveStatus}
                statusLoaded={effectiveStatusLoaded}
                onRefreshStatus={fetchSyncStatus}
              />
            </section>

            <section
              id="autopilot"
              className="arena-settings-section border-t border-arena-surface pt-8"
            >
              <AutopilotChannelsSection
                status={effectiveStatus}
                statusLoaded={effectiveStatusLoaded}
                onRefreshStatus={fetchSyncStatus}
              />
            </section>

            <section
              id="auto-prune"
              className="arena-settings-section border-t border-arena-surface pt-8"
            >
              <AutoPruneQuotaSection
                status={effectiveStatus}
                quota={effectiveQuota}
                onRefreshStatus={fetchSyncStatus}
              />
            </section>

            <section
              id="discovery-cache"
              className="arena-settings-section border-t border-arena-surface pt-8"
            >
              <DiscoveryCacheSettingsPanel embedded />
            </section>

            <section
              id="system"
              className="arena-settings-section border-t border-arena-surface pt-8"
            >
              <SystemArchiveSection />
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
