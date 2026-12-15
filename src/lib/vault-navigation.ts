import { formatAutopilotInterval } from "@/lib/autopilot";
import type { SyncStatusResponse } from "@/lib/types";

export const OFFLINE_VIEWS = ["all", "channels", "blocks", "pruned"] as const;
export type OfflineViewTab = (typeof OFFLINE_VIEWS)[number];

export const GUEST_SHOW_LANDING_SPLASH_KEY = "loc-al-show-landing-splash";
export const SESSION_SPLASH_SEEN_KEY = "loc-al-splash-seen";

/**
 * Determine whether the Liquid Glass database splash screen should open
 * automatically on a home page visit based on the active account preference
 * and whether the splash was already shown in the current browser session.
 */
export function shouldAutoOpenLandingSplash(params: {
  pathname: string;
  search: string;
  showLandingSplash: boolean;
  seenThisSession?: boolean;
}): boolean {
  if (!params.showLandingSplash) return false;
  if (params.seenThisSession) return false;
  if (params.pathname !== "/") return false;
  if (params.search.trim().length > 1) return false;
  return true;
}

/**
 * Normalize an incoming `?view=` query parameter for the dedicated Offline view.
 */
export function normalizeOfflineView(
  raw: string | null | undefined
): OfflineViewTab {
  if (raw === "channels" || raw === "blocks" || raw === "pruned") {
    return raw;
  }
  return "all";
}

export interface ResolvedHomeNavigation {
  view: "feed" | "explore";
  exploreKind?: "all" | "channels" | "blocks";
  wasLegacyChannelsRoute: boolean;
}

/**
 * Resolve Home breadcrumb view state after removing the redundant top-level
 * "Channels" tab. Legacy `?view=channels` or `?tab=channels` links map cleanly
 * to `Explore -> Channels` so existing bookmarks never break.
 */
export function resolveHomeNavigationFromQuery(params: {
  view?: string | null;
  tab?: string | null;
  explore?: string | null;
}): ResolvedHomeNavigation {
  const rawView = (params.view ?? params.tab ?? "").trim().toLowerCase();
  if (rawView === "channels") {
    return {
      view: "explore",
      exploreKind: "channels",
      wasLegacyChannelsRoute: true,
    };
  }
  if (rawView === "explore") {
    const rawExplore = (params.explore ?? "").trim().toLowerCase();
    const exploreKind =
      rawExplore === "channels" || rawExplore === "blocks"
        ? rawExplore
        : "all";
    return {
      view: "explore",
      exploreKind,
      wasLegacyChannelsRoute: false,
    };
  }
  return {
    view: "feed",
    wasLegacyChannelsRoute: false,
  };
}

/**
 * Format a compact relative age label for sync telemetry (e.g., "Just now", "4m ago", "2h ago").
 */
export function formatCompactSyncAge(
  iso: string | null | undefined,
  nowMs: number = Date.now()
): string | null {
  if (!iso) return null;
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return null;
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export interface SyncBridgeStatusSummary {
  headline: string;
  detail: string;
  isRunning: boolean;
  isConnected: boolean;
  prunedCount: number;
  syncedChannelCount: number;
}

/**
 * Summarize `/api/sync/status` into clean, unboxed human language for the
 * Dimmed Database Landing Overlay and Hamburger Slide-Out Drawer.
 */
export function summarizeSyncBridgeStatus(
  status: SyncStatusResponse | null,
  nowMs: number = Date.now()
): SyncBridgeStatusSummary {
  if (!status) {
    return {
      headline: "Local Vault Ready",
      detail: "Sign in or link Are.na to track live sync",
      isRunning: false,
      isConnected: false,
      prunedCount: 0,
      syncedChannelCount: 0,
    };
  }

  const prunedCount =
    status.archivedConnections?.length ??
    status.stats?.archivedLocalOnlyCount ??
    0;
  const syncedChannelCount =
    (status.stats?.pullMirrorChannels ?? 0) +
    (status.stats?.bidirectionalChannels ?? 0);
  const activeRun = status.runs?.find((r) => r.status === "running") ?? null;
  const latestRun = status.runs?.[0] ?? null;

  if (!status.connected) {
    return {
      headline: "Are.na Not Linked",
      detail: "Local-only vault active · Connect in Sync Bridge",
      isRunning: false,
      isConnected: false,
      prunedCount,
      syncedChannelCount,
    };
  }

  const cadence =
    status.autopilot && status.autopilot.syncIntervalMinutes > 0
      ? `Autopilot ${formatAutopilotInterval(status.autopilot.syncIntervalMinutes)}`
      : "Manual sync";

  if (activeRun) {
    return {
      headline: "Syncing with Are.na",
      detail: `${activeRun.direction} in progress · ${cadence}`,
      isRunning: true,
      isConnected: true,
      prunedCount,
      syncedChannelCount,
    };
  }

  const age = formatCompactSyncAge(
    latestRun?.finishedAt ?? latestRun?.startedAt ?? status.autopilot?.lastAutoSyncAt,
    nowMs
  );
  const handle = status.credential?.arenaUsername
    ? `@${status.credential.arenaUsername}`
    : "Connected";

  return {
    headline: age ? `Synced ${age}` : handle,
    detail: `${handle} · ${cadence}`,
    isRunning: false,
    isConnected: true,
    prunedCount,
    syncedChannelCount,
  };
}
