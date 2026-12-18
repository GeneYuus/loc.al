"use client";

import React, { useEffect, useState } from "react";
import { HardDrive, RefreshCw, Rss, Trash2 } from "lucide-react";
import { safeReadJson } from "@/lib/route-cache";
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
        const data = await safeReadJson<
          DiscoveryCacheStatsResponse & { error?: string }
        >(res);
        if (cancelled) return;
        if (!res.ok || typeof data.usedBytes !== "number") {
          setError(data.error ?? "Unable to load Discovery cache stats.");
          return;
        }
        setError(null);
        setStats(data as DiscoveryCacheStatsResponse);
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
      const data = await safeReadJson<
        DiscoveryCacheStatsResponse & { error?: string }
      >(res);
      if (!res.ok || typeof data.usedBytes !== "number") {
        setError(data.error ?? "Unable to save Discovery settings.");
        return;
      }
      setStats(data as DiscoveryCacheStatsResponse);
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
      const data = await safeReadJson<{
        gcResult?: {
          evictedItems: number;
          deletedFiles: number;
          reclaimedBytes: number;
          triggered: boolean;
        };
        stats?: DiscoveryCacheStatsResponse;
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(data?.error ?? "LRU garbage collection failed.");
        return;
      }
      if (data?.stats) setStats(data.stats);
      if (data?.gcResult?.triggered) {
        setNotice(
          `Evicted ${data.gcResult.evictedItems} ephemeral items and freed ${formatBytes(data.gcResult.reclaimedBytes)}.`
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
      const data = await safeReadJson<{
        result?: {
          fetched: number;
          cached: number;
          skipped: boolean;
        };
        stats?: DiscoveryCacheStatsResponse;
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Miniflux sync failed.");
        return;
      }
      if (data?.stats) setStats(data.stats);
      if (data?.result && !data.result.skipped) {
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
      const data = await safeReadJson<{
        clearedRows?: number;
        clearedBytes?: number;
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to clear ephemeral Discovery cache.");
        return;
      }
      setConfirmClearOpen(false);
      setNotice(
        `Cleared ${data?.clearedRows ?? 0} ephemeral items (${formatBytes(data?.clearedBytes ?? 0)}). Permanent vault files were untouched.`
      );
      setReloadTick((t) => t + 1);
    } catch {
      setError("Network error while clearing ephemeral cache.");
    } finally {
      setClearingCache(false);
    }
  };

  const pct = Math.min(100, Math.max(0, stats?.percentUsed ?? 0));

  const body = (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="arena-settings-heading">Discovery Cache &amp; RSS</h2>
        <button
          type="button"
          onClick={() => setReloadTick((t) => t + 1)}
          className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-arena-fg-muted hover:text-arena-fg"
        >
          <RefreshCw
            className={cn(
              "h-3.5 w-3.5",
              loading && "animate-spin motion-reduce:animate-none"
            )}
            aria-hidden="true"
          />
          <span>Refresh</span>
        </button>
      </div>

      {/* Ephemeral Disk Meter */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-arena-fg">
            <HardDrive className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
            <span>Ephemeral Cache</span>
          </span>
          <span className="arena-mono-axis text-xs text-arena-fg">
            {formatBytes(stats?.usedBytes ?? 0)} /{" "}
            {formatBytes(stats?.maxBytes ?? 10 * 1024 * 1024 * 1024)} (
            {pct.toFixed(1)}%)
          </span>
        </div>

        <div className="relative h-1.5 w-full overflow-hidden bg-arena-surface">
          <div
            className={cn(
              "h-full w-full origin-left transition-transform duration-150 ease-out",
              pct >= 95
                ? "bg-arena-private-fg"
                : pct >= 80
                  ? "bg-arena-fg"
                  : "bg-arena-open-fg"
            )}
            style={{ transform: `scaleX(${Math.max(0, Math.min(1, pct / 100))})` }}
          />
          <div
            title="95% LRU Auto-GC trigger"
            className="pointer-events-none absolute inset-y-0 left-[95%] w-px bg-arena-private-fg"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-arena-fg-muted">
          <div className="flex flex-wrap items-center gap-3">
            <span>
              Total:{" "}
              <span className="arena-mono-axis text-arena-fg">
                {stats?.itemCount ?? 0}
              </span>
            </span>
            <span>
              Are.na:{" "}
              <span className="arena-mono-axis text-arena-fg">
                {stats?.countsBySource.arena_view_cache ?? 0}
              </span>
            </span>
            <span>
              Miniflux:{" "}
              <span className="arena-mono-axis text-arena-fg">
                {stats?.countsBySource.miniflux_rss ?? 0}
              </span>
            </span>
            <span>
              Local:{" "}
              <span className="arena-mono-axis text-arena-fg">
                {stats?.countsBySource.local_folder ?? 0}
              </span>
            </span>
          </div>
          <span className="arena-mono-axis">GC 95% → 85%</span>
        </div>
      </div>

      {/* Tuning & Miniflux Form */}
      <form onSubmit={handleSaveSettings} className="space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <div className="flex items-baseline justify-between gap-2 border-b border-arena-gray-2 pb-1.5">
              <label
                htmlFor="discovery-half-life"
                className="text-xs text-arena-fg-muted"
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
              <span>3d fresh</span>
              <span>14d balanced</span>
              <span>90d archive</span>
            </div>
          </div>

          <div className="space-y-2">
            <label
              htmlFor="discovery-cache-cap"
              className="arena-settings-label"
            >
              Ephemeral Cache Cap (GB)
            </label>
            <input
              id="discovery-cache-cap"
              type="number"
              min={1}
              max={500}
              step={1}
              value={effectiveMaxGb}
              onChange={(e) => setMaxGbDraft(e.target.value)}
              className="arena-settings-input arena-mono-axis"
            />
          </div>
        </div>

        {/* Miniflux RSS */}
        <div className="space-y-4 border-t border-arena-border pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-medium text-arena-fg">
              <Rss className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
              <span>Miniflux RSS</span>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-arena-fg">
              <input
                type="checkbox"
                checked={effectiveMinifluxEnabled}
                onChange={(e) => setMinifluxEnabledDraft(e.target.checked)}
                className="h-3.5 w-3.5 accent-current"
              />
              <span>Include Miniflux in Discovery</span>
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label
                htmlFor="miniflux-url-override"
                className="arena-settings-label"
              >
                Miniflux Base URL (optional)
              </label>
              <input
                id="miniflux-url-override"
                type="url"
                value={effectiveMinifluxUrl}
                onChange={(e) => setMinifluxUrlDraft(e.target.value)}
                placeholder="http://miniflux:8080"
                className="arena-settings-input"
              />
            </div>

            <div className="space-y-2">
              <label
                htmlFor="miniflux-api-key"
                className="arena-settings-label"
              >
                Miniflux API Key (encrypted)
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
                    ? "•••••••• (stored encrypted)"
                    : "Leave blank for MINIFLUX_API_KEY env"
                }
                className="arena-settings-input"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-arena-fg-muted">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                Source:{" "}
                <span className="arena-mono-axis text-arena-fg">
                  {stats?.minifluxHasUserApiKey || stats?.minifluxCustomUrl
                    ? "Settings"
                    : stats?.minifluxHasEnvApiKey
                      ? "Server env"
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
                  <span>Clear stored key</span>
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
              className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  syncingMiniflux && "animate-spin motion-reduce:animate-none"
                )}
                aria-hidden="true"
              />
              <span>{syncingMiniflux ? "Syncing…" : "Sync Miniflux"}</span>
            </button>
          </div>
        </div>

        {notice && <p className="text-xs text-arena-open-fg">{notice}</p>}
        {error && (
          <p role="alert" className="text-xs text-arena-private-fg">
            {error}
          </p>
        )}

        {/* Maintenance & Save */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningGc}
              onClick={() => void handleRunGc()}
              className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
            >
              <span>{runningGc ? "Running GC…" : "Run LRU GC"}</span>
            </button>

            {!confirmClearOpen ? (
              <button
                type="button"
                onClick={() => setConfirmClearOpen(true)}
                className="arena-settings-btn border border-arena-private-border bg-arena-bg text-arena-private-fg hover:bg-arena-private-bg"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clear Ephemeral Cache</span>
              </button>
            ) : (
              <div className="inline-flex items-center gap-2 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3 py-1.5 text-xs">
                <span className="text-arena-private-fg">Purge cache?</span>
                <button
                  type="button"
                  disabled={clearingCache}
                  onClick={() => void handleClearCache()}
                  className="cursor-pointer font-medium text-arena-private-fg hover:underline disabled:opacity-50"
                >
                  {clearingCache ? "Clearing…" : "Confirm"}
                </button>
                <button
                  type="button"
                  disabled={clearingCache}
                  onClick={() => setConfirmClearOpen(false)}
                  className="cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="arena-settings-btn border border-arena-fg bg-arena-fg text-arena-bg"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );

  if (embedded) {
    return body;
  }

  return (
    <section id="discovery-cache" className="arena-settings-section">
      {body}
    </section>
  );
}
