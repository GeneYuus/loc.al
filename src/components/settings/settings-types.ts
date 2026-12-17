export type SettingsSectionId =
  | "general"
  | "appearance"
  | "arena-connection"
  | "autopilot"
  | "auto-prune"
  | "discovery-cache"
  | "system";

export type SettingsNavIconName =
  | "User"
  | "Palette"
  | "Link2"
  | "RefreshCw"
  | "HardDrive"
  | "Compass"
  | "SlidersHorizontal";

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
    id: "account",
    items: [
      {
        id: "general",
        label: "General & Profile",
        shortLabel: "General",
        icon: "User",
      },
      {
        id: "appearance",
        label: "Appearance & Splash",
        shortLabel: "Appearance",
        icon: "Palette",
      },
    ],
  },
  {
    id: "arena-sync",
    items: [
      {
        id: "arena-connection",
        label: "Are.na Account",
        shortLabel: "Are.na",
        icon: "Link2",
      },
      {
        id: "autopilot",
        label: "Autopilot & Channels",
        shortLabel: "Autopilot",
        icon: "RefreshCw",
      },
      {
        id: "auto-prune",
        label: "Quota & Auto-Prune",
        shortLabel: "Auto-Prune",
        icon: "HardDrive",
      },
    ],
  },
  {
    id: "discovery",
    items: [
      {
        id: "discovery-cache",
        label: "Discovery Cache & RSS",
        shortLabel: "Discovery",
        icon: "Compass",
      },
    ],
  },
  {
    id: "system",
    items: [
      {
        id: "system",
        label: "Archive & Session",
        shortLabel: "System",
        icon: "SlidersHorizontal",
      },
    ],
  },
] as const;

export const SETTINGS_SECTION_IDS: readonly SettingsSectionId[] =
  SETTINGS_NAV_GROUPS.flatMap((g) => g.items.map((item) => item.id));

export function isSettingsSectionId(value: string | null | undefined): value is SettingsSectionId {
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
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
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

export function formatDuration(startedAt: string, finishedAt: string | null): string {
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
