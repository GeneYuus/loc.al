export const AUTOPILOT_INTERVAL_PRESETS = [
  0, 5, 15, 30, 60, 360, 1440,
] as const;

export type AutopilotIntervalMinutes =
  (typeof AUTOPILOT_INTERVAL_PRESETS)[number];

export const DEFAULT_SYNC_INTERVAL_MINUTES: AutopilotIntervalMinutes = 15;
export const DEFAULT_PRUNE_INTERVAL_MINUTES: AutopilotIntervalMinutes = 15;

export interface AutopilotIntervalOption {
  value: AutopilotIntervalMinutes;
  label: string;
  description: string;
}

export const AUTOPILOT_INTERVAL_OPTIONS: ReadonlyArray<AutopilotIntervalOption> =
  [
    { value: 0, label: "Off", description: "Manual only" },
    { value: 5, label: "5m", description: "Every 5 minutes" },
    { value: 15, label: "15m", description: "Every 15 minutes" },
    { value: 30, label: "30m", description: "Every 30 minutes" },
    { value: 60, label: "1h", description: "Every hour" },
    { value: 360, label: "6h", description: "Every 6 hours" },
    { value: 1440, label: "24h", description: "Once daily" },
  ];

const VALID_INTERVAL_SET = new Set<number>(AUTOPILOT_INTERVAL_PRESETS);

export function isValidAutopilotInterval(
  value: unknown
): value is AutopilotIntervalMinutes {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    VALID_INTERVAL_SET.has(value)
  );
}

export function normalizeAutopilotInterval(
  value: unknown,
  fallback: AutopilotIntervalMinutes
): AutopilotIntervalMinutes {
  if (isValidAutopilotInterval(value)) {
    return value;
  }
  return fallback;
}

export function formatAutopilotInterval(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "Off";
  if (minutes < 60) return `Every ${minutes}m`;
  if (minutes === 60) return "Every 1h";
  if (minutes % 60 === 0 && minutes < 1440) {
    return `Every ${minutes / 60}h`;
  }
  if (minutes === 1440) return "Every 24h";
  return `Every ${minutes}m`;
}

function toTimestampMs(value: string | Date | null | undefined): number | null {
  if (!value) return null;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Determines whether a periodic autopilot run is due given the user's chosen
 * interval in minutes and the last run timestamp.
 *
 * Returns `false` when `intervalMinutes <= 0` (Off).
 * Returns `true` when `lastRunAt` is null (never ran yet) or elapsed >= interval.
 */
export function isAutopilotRunDue(
  intervalMinutes: number,
  lastRunAt: string | Date | null | undefined,
  now: number | Date = Date.now()
): boolean {
  if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
    return false;
  }
  const nowMs = now instanceof Date ? now.getTime() : now;
  const lastMs = toTimestampMs(lastRunAt);
  if (lastMs === null) {
    return true;
  }
  const intervalMs = intervalMinutes * 60_000;
  return nowMs - lastMs >= intervalMs;
}

/**
 * Computes the next scheduled ISO timestamp for UI display.
 * Returns `null` when the interval is disabled (`0`).
 */
export function computeNextScheduledRunAt(
  intervalMinutes: number,
  lastRunAt: string | Date | null | undefined,
  now: number | Date = Date.now()
): string | null {
  if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
    return null;
  }
  const nowMs = now instanceof Date ? now.getTime() : now;
  const intervalMs = intervalMinutes * 60_000;
  const lastMs = toTimestampMs(lastRunAt);
  if (lastMs === null) {
    return new Date(nowMs + 60_000).toISOString();
  }
  const nextMs = Math.max(lastMs + intervalMs, nowMs + 60_000);
  return new Date(nextMs).toISOString();
}
