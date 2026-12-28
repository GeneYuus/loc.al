import { formatStableDate } from "@/lib/count-utils";

export type SettingsSectionId =
  | "account"
  | "appearance"
  | "sync"
  | "archive";

export type SettingsSyncSubTabId =
  | "autopilot"
  | "auto-prune"
  | "discovery-cache"
  | "storage-cap";

export type SettingsNavIconName =
  | "User"
  | "Palette"
  | "RefreshCw"
  | "HardDrive";

export interface SettingsNavItem {
  id: SettingsSectionId;
  label: string;
  shortLabel: string;
  icon: SettingsNavIconName;
}

export interface SettingsNavGroup {
  id: string;
  items: readonly SettingsNavItem[];
}

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    id: "main",
    items: [
      {
        id: "account",
        label: "Account & Are.na",
        shortLabel: "Account",
        icon: "User",
      },
      {
        id: "appearance",
        label: "Appearance",
        shortLabel: "Appearance",
        icon: "Palette",
      },
      {
        id: "sync",
        label: "Sync & Storage",
        shortLabel: "Sync",
        icon: "RefreshCw",
      },
      {
        id: "archive",
        label: "Archive",
        shortLabel: "Archive",
        icon: "HardDrive",
      },
    ],
  },
] as const;

export const SETTINGS_SYNC_SUB_TABS: readonly {
  id: SettingsSyncSubTabId;
  label: string;
}[] = [
  { id: "autopilot", label: "Autopilot" },
  { id: "auto-prune", label: "Auto-Prune" },
  { id: "discovery-cache", label: "Discovery Cache" },
  { id: "storage-cap", label: "Local Storage Cap" },
] as const;

export const SETTINGS_SECTION_IDS: readonly SettingsSectionId[] =
  SETTINGS_NAV_GROUPS.flatMap((g) => g.items.map((item) => item.id));

export function isSettingsSectionId(
  value: string | null | undefined
): value is SettingsSectionId {
  if (!value) return false;
  return (SETTINGS_SECTION_IDS as readonly string[]).includes(value);
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;
  return formatStableDate(ms, "full");
}

export function formatUpcomingTime(
  iso: string | null | undefined,
  intervalMinutes: number
): string {
  if (intervalMinutes <= 0) return "Off";
  if (!iso) return "Due on next tick";
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "Due on next tick";
  const diffMs = ms - Date.now();
  if (diffMs <= 60_000) return "within 1m";
  const diffMin = Math.ceil(diffMs / 60_000);
  if (diffMin < 60) return `in ${diffMin}m`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `in ${diffHr}h`;
  return `in ${Math.round(diffHr / 24)}d`;
}

export function formatDuration(
  startedAt: string,
  finishedAt: string | null
): string {
  if (!finishedAt) return "Running";
  const deltaMs = Math.max(
    0,
    new Date(finishedAt).getTime() - new Date(startedAt).getTime()
  );
  if (deltaMs < 1000) return `${deltaMs}ms`;
  const sec = Math.round(deltaMs / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}
