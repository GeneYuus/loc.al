"use client";

import React, { useEffect, useState } from "react";
import {
  HardDrive,
  RefreshCw,
  Rss,
  Save,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import type { DiscoveryCacheStatsResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value >= 100 || unitIdx === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[unitIdx]}`;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return "Never";
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

export interface DiscoveryCacheSettingsPanelProps {
  embedded?: boolean;
}

export function DiscoveryCacheSettingsPanel({
  embedded = false,
}: DiscoveryCacheSettingsPanelProps = {}) {
  const [reloadTick, setReloadTick] = useState(0);
  const [loadedTick, setLoadedTick] = useState<number | null>(null);
  const [stats, setStats] = useState<DiscoveryCacheStatsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Editable draft overrides (null means fall back to loaded stats)
  const [halfLifeDraft, setHalfLifeDraft] = useState<number | null>(null);
  const [maxGbDraft, setMaxGbDraft] = useState<string | null>(null);
  const [minifluxEnabledDraft, setMinifluxEnabledDraft] = useState<
    boolean | null
  >(null);
  const [minifluxUrlDraft, setMinifluxUrlDraft] = useState<string | null>(null);
  const [minifluxApiKeyInput, setMinifluxApiKeyInput] = useState("");
  const [clearStoredKey, setClearStoredKey] = useState(false);

  const [saving, setSaving] = useState(false);
  const [runningGc, setRunningGc] = useState(false);
  const [syncingMiniflux, setSyncingMiniflux] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);

  const loading = loadedTick !== reloadTick;

  useEffect(() => {
    let cancelled = false;
    const currentTick = reloadTick;

    fetch("/api/discovery/cache", { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as DiscoveryCacheStatsResponse & {
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.error ?? "Unable to load Discovery cache stats.");
          return;
        }
        setError(null);
        setStats(data);
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to reach /api/discovery/cache.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedTick(currentTick);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [reloadTick]);

  const effectiveHalfLife = halfLifeDraft ?? stats?.halfLifeDays ?? 14;
  const effectiveMaxGb = maxGbDraft ?? String(stats?.maxGb ?? 10);
  const effectiveMinifluxEnabled =
    minifluxEnabledDraft ?? stats?.minifluxEnabled ?? false;
  const effectiveMinifluxUrl =
    minifluxUrlDraft ?? stats?.minifluxCustomUrl ?? "";

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);

    const parsedGb = Number(effectiveMaxGb);
    if (!Number.isFinite(parsedGb) || parsedGb < 0.25 || parsedGb > 500) {
      setError("Discovery cache cap must be between 0.25 and 500 GB.");
      setSaving(false);
      return;
    }

    try {
      const payload: Record<string, unknown> = {
        halfLifeDays: Math.round(effectiveHalfLife),
        maxGb: Math.round(parsedGb * 100) / 100,
        minifluxEnabled: effectiveMinifluxEnabled,
        minifluxUrl: effectiveMinifluxUrl.trim() || null,
      };
      if (clearStoredKey) {
        payload.clearMinifluxApiKey = true;
      } else if (minifluxApiKeyInput.trim()) {
        payload.minifluxApiKey = minifluxApiKeyInput.trim();
      }

      const res = await fetch("/api/discovery/cache", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as DiscoveryCacheStatsResponse & {
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Unable to save Discovery settings.");
        return;
      }
      setStats(data);
      setHalfLifeDraft(null);
      setMaxGbDraft(null);
      setMinifluxEnabledDraft(null);
      setMinifluxUrlDraft(null);
      setMinifluxApiKeyInput("");
      setClearStoredKey(false);
      setNotice("Discovery ranking & cache settings saved.");
    } catch {
      setError("Network error while saving Discovery settings.");
    } finally {
      setSaving(false);
    }
  };

  const handleRunGc = async () => {
    setRunningGc(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/discovery/cache", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_gc" }),
      });
      const data = (await res.json()) as {
        gcResult?: {
          evictedItems: number;
          deletedFiles: number;
          reclaimedBytes: number;
          triggered: boolean;
        };
        stats?: DiscoveryCacheStatsResponse;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "LRU garbage collection failed.");
        return;
      }
      if (data.stats) setStats(data.stats);
      if (data.gcResult?.triggered) {
        setNotice(
          `Evicted ${data.gcResult.evictedItems} ephemeral items and freed ${formatBytes(data.gcResult.reclaimedBytes)}. Permanent vault untouched.`
        );
      } else {
        setNotice(
          "Ephemeral cache is below the 95% threshold — no LRU eviction required."
        );
      }
    } catch {
      setError("Network error while running cache GC.");
    } finally {
      setRunningGc(false);
    }
  };

  const handleSyncMiniflux = async () => {
    setSyncingMiniflux(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/discovery/cache", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_miniflux" }),
      });
      const data = (await res.json()) as {
        result?: {
          fetched: number;
          cached: number;
          skipped: boolean;
        };
        stats?: DiscoveryCacheStatsResponse;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Miniflux sync failed.");
        return;
      }
      if (data.stats) setStats(data.stats);
      if (data.result && !data.result.skipped) {
        setNotice(
          `Synced ${data.result.cached} Miniflux RSS ${data.result.cached === 1 ? "entry" : "entries"} into ephemeral Discovery cache.`
        );
      } else {
        setNotice("Miniflux sync skipped.");
      }
    } catch {
      setError("Network error while syncing Miniflux RSS.");
    } finally {
      setSyncingMiniflux(false);
    }
  };

  const handleClearCache = async () => {
    setClearingCache(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/discovery/cache/clear", {
        method: "POST",
      });
      const data = (await res.json()) as {
        clearedRows?: number;
        clearedBytes?: number;
        notice?: string;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Unable to clear ephemeral Discovery cache.");
        return;
      }
      setConfirmClearOpen(false);
      setNotice(
        `Cleared ${data.clearedRows ?? 0} ephemeral items (${formatBytes(data.clearedBytes ?? 0)}). Permanent vault blocks and /data/media/sha256/ were not touched.`
      );
      setReloadTick((t) => t + 1);
    } catch {
      setError("Network error while clearing ephemeral cache.");
    } finally {
      setClearingCache(false);
    }
  };

  const pct = Math.min(100, Math.max(0, stats?.percentUsed ?? 0));

  return (
    <section
      id="discovery-cache"
      className={cn(
        "space-y-6",
        embedded
          ? "border-t border-arena-border pt-8"
          : "rounded-[3px] border border-arena-border bg-arena-surface p-5 sm:p-6"
      )}
    >
      <div className="flex flex-col justify-between gap-3 border-b border-arena-border pb-4 sm:flex-row sm:items-end">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-arena-fg-muted">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Discovery Feed &amp; Bounded Ephemeral Cache</span>
          </div>
          <h2 className="text-base font-medium text-arena-fg">
            Recency Half-Life, Disk Budget &amp; Optional Miniflux RSS
          </h2>
          <p className="text-xs text-arena-fg-muted">
            Ephemeral thumbnails live exclusively in{" "}
            <span className="arena-mono-axis">/data/media/discovery-cache/</span>{" "}
            and are LRU-evicted above 95% down to 85%. Permanent vault blocks
            are never evicted.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setReloadTick((t) => t + 1)}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 self-start rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg hover:border-arena-border-strong sm:self-auto"
        >
          <RefreshCw
            className={cn("h-3.5 w-3.5", loading && "animate-spin")}
            aria-hidden="true"
          />
          <span>Refresh Stats</span>
        </button>
      </div>

      {notice && (
        <div className="rounded-[3px] border border-arena-open-border bg-arena-open-bg px-4 py-2.5 text-xs text-arena-open-fg">
          {notice}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-[3px] border border-arena-private-border bg-arena-private-bg px-4 py-2.5 text-xs text-arena-private-fg"
        >
          {error}
        </div>
      )}

      {/* Disk Usage Meter */}
      <div className="space-y-3 rounded-[3px] border border-arena-border bg-arena-bg p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-arena-fg">
            <HardDrive className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
            <span>Ephemeral Cache Disk Usage</span>
          </div>
          <span className="arena-mono-axis text-xs text-arena-fg">
            {formatBytes(stats?.usedBytes ?? 0)} /{" "}
            {formatBytes(stats?.maxBytes ?? 10 * 1024 * 1024 * 1024)} (
            {pct.toFixed(1)}%)
          </span>
        </div>

        <div className="relative h-2 w-full overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface">
          <div
            className={cn(
              "h-full transition-all",
              pct >= 95
                ? "bg-arena-private-fg"
                : pct >= 80
                  ? "bg-arena-fg"
                  : "bg-arena-open-fg"
            )}
            style={{ width: `${pct}%` }}
          />
          {/* 95% Auto-GC Hysteresis Trigger Tick */}
          <div
            title="95% LRU Auto-GC trigger"
            className="pointer-events-none absolute inset-y-0 left-[95%] w-px bg-arena-private-fg"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-arena-fg-muted">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              Total cached:{" "}
              <span className="arena-mono-axis text-arena-fg">
                {stats?.itemCount ?? 0}
              </span>
            </span>
            <span>
              Are.na cache:{" "}
              <span className="arena-mono-axis text-arena-fg">
                {stats?.countsBySource.arena_view_cache ?? 0}
              </span>
            </span>
            <span>
              Miniflux RSS:{" "}
              <span className="arena-mono-axis text-arena-fg">
                {stats?.countsBySource.miniflux_rss ?? 0}
              </span>
            </span>
            <span>
              Local folder:{" "}
              <span className="arena-mono-axis text-arena-fg">
                {stats?.countsBySource.local_folder ?? 0}
              </span>
            </span>
          </div>
          <span className="arena-mono-axis">
            GC trigger: 95% → target: 85%
          </span>
        </div>
      </div>

      {/* Tuning & Miniflux Settings Form */}
      <form onSubmit={handleSaveSettings} className="space-y-5">
        <div className="grid gap-4 md:grid-cols-2">
          {/* Recency Half-Life Slider */}
          <div className="space-y-2 rounded-[3px] border border-arena-border bg-arena-bg p-4">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="discovery-half-life"
                className="text-xs font-medium text-arena-fg"
              >
                Recency Half-Life
              </label>
              <span className="arena-mono-axis text-xs font-medium text-arena-fg">
                {effectiveHalfLife} days
              </span>
            </div>
            <input
              id="discovery-half-life"
              type="range"
              min={3}
              max={90}
              step={1}
              value={effectiveHalfLife}
              onChange={(e) => setHalfLifeDraft(Number(e.target.value))}
              className="w-full accent-current"
            />
            <div className="flex justify-between text-[10px] text-arena-fg-subtle">
              <span>3d (freshness first)</span>
              <span>14d (balanced)</span>
              <span>90d (deep archive)</span>
            </div>
          </div>

          {/* Ephemeral Disk Cap */}
          <div className="space-y-2 rounded-[3px] border border-arena-border bg-arena-bg p-4">
            <label
              htmlFor="discovery-cache-cap"
              className="block text-xs font-medium text-arena-fg"
            >
              Ephemeral Cache Cap (GB)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="discovery-cache-cap"
                type="number"
                min={1}
                max={500}
                step={1}
                value={effectiveMaxGb}
                onChange={(e) => setMaxGbDraft(e.target.value)}
                className="w-28 rounded-[3px] border border-arena-border bg-arena-surface px-3 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
              />
              <span className="text-xs text-arena-fg-muted">
                GB max in <span className="arena-mono-axis">discovery-cache/</span>
              </span>
            </div>
            <p className="text-[11px] text-arena-fg-muted">
              Default is 10 GB. Eviction runs daily via worker or on demand
              below.
            </p>
          </div>
        </div>

        {/* Optional Miniflux RSS Integration */}
        <div className="space-y-4 rounded-[3px] border border-arena-border bg-arena-bg p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-xs font-medium text-arena-fg">
                <Rss className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
                <span>Optional Miniflux RSS Adapter</span>
              </div>
              <p className="text-[11px] text-arena-fg-muted">
                Off by default. When enabled, unread RSS entries blend into
                Discovery with a 1-click Connect → button to save permanently.
              </p>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-arena-fg">
              <input
                type="checkbox"
                checked={effectiveMinifluxEnabled}
                onChange={(e) => setMinifluxEnabledDraft(e.target.checked)}
                className="h-3.5 w-3.5 accent-current"
              />
              <span>Include Miniflux in Discovery</span>
            </label>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor="miniflux-url-override"
                className="block text-[11px] font-medium text-arena-fg-secondary"
              >
                Miniflux Base URL (optional Settings override)
              </label>
              <input
                id="miniflux-url-override"
                type="url"
                value={effectiveMinifluxUrl}
                onChange={(e) => setMinifluxUrlDraft(e.target.value)}
                placeholder="http://miniflux:8080 (defaults to MINIFLUX_URL env)"
                className="w-full rounded-[3px] border border-arena-border bg-arena-surface px-3 py-1.5 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="miniflux-api-key"
                className="block text-[11px] font-medium text-arena-fg-secondary"
              >
                Miniflux API Key (encrypted at rest; optional override)
              </label>
              <input
                id="miniflux-api-key"
                type="password"
                autoComplete="off"
                value={minifluxApiKeyInput}
                onChange={(e) => {
                  setMinifluxApiKeyInput(e.target.value);
                  if (e.target.value) setClearStoredKey(false);
                }}
                placeholder={
                  stats?.minifluxHasUserApiKey
                    ? "•••••••• (stored encrypted — enter new key to replace)"
                    : "Leave blank to use server MINIFLUX_API_KEY env"
                }
                className="w-full rounded-[3px] border border-arena-border bg-arena-surface px-3 py-1.5 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-arena-fg-muted">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                Config source:{" "}
                <span className="arena-mono-axis text-arena-fg">
                  {stats?.minifluxHasUserApiKey || stats?.minifluxCustomUrl
                    ? "Settings override"
                    : stats?.minifluxHasEnvApiKey
                      ? "Server env (MINIFLUX_URL)"
                      : "Not configured"}
                </span>
              </span>
              <span>
                Last synced:{" "}
                <span className="arena-mono-axis text-arena-fg">
                  {formatRelativeTime(stats?.minifluxLastSyncedAt ?? null)}
                </span>
              </span>
              {stats?.minifluxHasUserApiKey && (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-arena-fg-secondary">
                  <input
                    type="checkbox"
                    checked={clearStoredKey}
                    onChange={(e) => setClearStoredKey(e.target.checked)}
                    className="h-3 w-3 accent-current"
                  />
                  <span>Clear stored key override</span>
                </label>
              )}
            </div>

            <button
              type="button"
              disabled={
                syncingMiniflux ||
                !stats?.minifluxEnabled ||
                !stats?.minifluxConfigured
              }
              onClick={() => void handleSyncMiniflux()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-surface px-3 py-1.5 text-xs font-medium text-arena-fg hover:border-arena-border-strong disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  syncingMiniflux && "animate-spin"
                )}
                aria-hidden="true"
              />
              <span>
                {syncingMiniflux ? "Syncing RSS..." : "Sync Miniflux Now"}
              </span>
            </button>
          </div>
        </div>

        {/* Save + Maintenance Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningGc}
              onClick={() => void handleRunGc()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg hover:border-arena-border-strong disabled:opacity-50"
            >
              <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{runningGc ? "Running GC..." : "Run LRU GC Now"}</span>
            </button>

            {!confirmClearOpen ? (
              <button
                type="button"
                onClick={() => setConfirmClearOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-private-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-private-fg hover:bg-arena-private-bg"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clear Ephemeral Cache</span>
              </button>
            ) : (
              <div className="inline-flex items-center gap-1.5 rounded-[3px] border border-arena-private-border bg-arena-private-bg px-2.5 py-1 text-xs">
                <span className="text-arena-private-fg">
                  Purge ephemeral cache only?
                </span>
                <button
                  type="button"
                  disabled={clearingCache}
                  onClick={() => void handleClearCache()}
                  className="cursor-pointer rounded-[2px] border border-arena-private-border bg-arena-bg px-2 py-0.5 font-medium text-arena-private-fg disabled:opacity-50"
                >
                  {clearingCache ? "Clearing..." : "Confirm"}
                </button>
                <button
                  type="button"
                  disabled={clearingCache}
                  onClick={() => setConfirmClearOpen(false)}
                  className="cursor-pointer px-1.5 py-0.5 text-arena-fg-muted hover:text-arena-fg"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{saving ? "Saving..." : "Save Discovery Settings"}</span>
          </button>
        </div>
      </form>
    </section>
  );
}
