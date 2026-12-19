"use client";

import React, { useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { ArrowRight, RotateCcw, ShieldCheck, X } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { QuietInfoPopover } from "@/components/QuietInfoPopover";
import {
  formatRelativeTime,
  formatUpcomingTime,
} from "@/components/settings/settings-types";
import {
  useDismissFloatingLayersOnOpen,
  useIsClient,
} from "@/hooks/use-floating-layer";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import {
  AUTOPILOT_INTERVAL_OPTIONS,
  DEFAULT_PRUNE_INTERVAL_MINUTES,
  type AutopilotIntervalMinutes,
} from "@/lib/autopilot";
import { backdropVariants, glassModalVariants } from "@/lib/motion";
import { safeReadJson } from "@/lib/route-cache";
import type {
  PruneDryRunResponse,
  PruneRunResponse,
  QuotaSummaryResponse,
  RestoreArchivedConnectionResponse,
  SyncStatusResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";

export interface AutoPruneQuotaSectionProps {
  status: SyncStatusResponse | null;
  quota: QuotaSummaryResponse | null;
  onRefreshStatus: (force?: boolean) => Promise<void>;
}

export function AutoPruneQuotaSection({
  status,
  quota,
  onRefreshStatus,
}: AutoPruneQuotaSectionProps) {
  const { authenticated } = useAuth();
  const isClient = useIsClient();
  const isReadOnly = Boolean(status && !status.writeEnabled);

  // Draft overrides (null means derive from loaded quota)
  const [autoPruneOverride, setAutoPruneOverride] = useState<boolean | null>(
    null
  );
  const [capOverride, setCapOverride] = useState<string | null>(null);
  const [highWaterOverride, setHighWaterOverride] = useState<string | null>(
    null
  );
  const [lowWaterOverride, setLowWaterOverride] = useState<string | null>(null);

  const [savingPolicy, setSavingPolicy] = useState(false);
  const [savingInterval, setSavingInterval] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Dry-Run Preview Modal
  const [dryRunOpen, setDryRunOpen] = useState(false);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunData, setDryRunData] = useState<PruneDryRunResponse | null>(
    null
  );
  const [dryRunError, setDryRunError] = useState<string | null>(null);
  const [pruneRunning, setPruneRunning] = useState(false);
  const dryRunDialogRef = useRef<HTMLDivElement>(null);

  useDismissFloatingLayersOnOpen(dryRunOpen);

  useModalAccessibility({
    open: dryRunOpen,
    containerRef: dryRunDialogRef,
    onClose: () => {
      if (!pruneRunning) setDryRunOpen(false);
    },
  });

  const autoPruneDraft =
    autoPruneOverride ??
    quota?.autoPruneEnabled ??
    status?.autopilot?.autoPruneEnabled ??
    false;
  const capDraft = capOverride ?? String(quota?.onlineBlockCap ?? 200);
  const highWaterDraft =
    highWaterOverride ?? String(quota?.pruneHighWater ?? 185);
  const lowWaterDraft = lowWaterOverride ?? String(quota?.pruneLowWater ?? 160);

  const onlineBlockCap = Math.max(1, quota?.onlineBlockCap ?? 200);
  const ownedOnlineCount = quota?.effectiveOnlineCount ?? 0;
  const externalExcludedCount = quota?.externalSyncedBlockCount ?? 0;
  const quotaPct = Math.min(
    100,
    Math.round((ownedOnlineCount / onlineBlockCap) * 100)
  );

  const pruneInterval = (quota?.pruneIntervalMinutes ??
    status?.autopilot?.pruneIntervalMinutes ??
    DEFAULT_PRUNE_INTERVAL_MINUTES) as AutopilotIntervalMinutes;
  const lastPrune =
    quota?.lastAutoPruneAt ?? status?.autopilot?.lastAutoPruneAt ?? null;
  const nextPrune =
    quota?.nextAutoPruneAt ?? status?.autopilot?.nextAutoPruneAt ?? null;
  const archivedConnections = status?.archivedConnections ?? [];

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPolicy(true);
    setNotice(null);
    setError(null);

    const parsedCap = Number.parseInt(capDraft, 10);
    const parsedHigh = Number.parseInt(highWaterDraft, 10);
    const parsedLow = Number.parseInt(lowWaterDraft, 10);

    if (
      !Number.isFinite(parsedCap) ||
      !Number.isFinite(parsedHigh) ||
      !Number.isFinite(parsedLow)
    ) {
      setError("Quota values must be valid whole numbers.");
      setSavingPolicy(false);
      return;
    }

    if (parsedLow >= parsedHigh || parsedHigh > parsedCap) {
      setError("Ensure Low-Water < High-Water <= Online Cap.");
      setSavingPolicy(false);
      return;
    }

    try {
      const res = await fetch("/api/auth/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          autoPruneEnabled: autoPruneDraft,
          onlineBlockCap: parsedCap,
          pruneHighWater: parsedHigh,
          pruneLowWater: parsedLow,
        }),
      });
      const data = await safeReadJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to save auto-prune policy.");
        return;
      }
      setAutoPruneOverride(null);
      setCapOverride(null);
      setHighWaterOverride(null);
      setLowWaterOverride(null);
      setNotice("Auto-prune policy saved.");
      await onRefreshStatus(true);
    } catch {
      setError("Network error while saving auto-prune policy.");
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleUpdatePruneInterval = async (value: AutopilotIntervalMinutes, label: string) => {
    setSavingInterval(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/auth/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pruneIntervalMinutes: value }),
      });
      const data = await safeReadJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to update auto-prune interval.");
        return;
      }
      setNotice(
        value === 0
          ? "Scheduled auto-prune checks paused."
          : `Auto-prune checks scheduled every ${label}.`
      );
      await onRefreshStatus(true);
    } catch {
      setError("Network error while updating auto-prune interval.");
    } finally {
      setSavingInterval(false);
    }
  };

  const handleOpenDryRun = async () => {
    setDryRunOpen(true);
    setDryRunLoading(true);
    setDryRunError(null);
    setDryRunData(null);
    try {
      const res = await fetch("/api/sync/prune/dry-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await safeReadJson<PruneDryRunResponse & { error?: string }>(
        res
      );
      if (!res.ok || !Array.isArray(data.eligibleToPrune)) {
        setDryRunError(data.error ?? "Unable to run dry-run preview.");
        return;
      }
      setDryRunData(data as PruneDryRunResponse);
    } catch {
      setDryRunError("Network error while calculating prune preview.");
    } finally {
      setDryRunLoading(false);
    }
  };

  const handleConfirmManualPrune = async () => {
    setPruneRunning(true);
    setDryRunError(null);
    try {
      const res = await fetch("/api/sync/prune/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmedAfterDryRun: true }),
      });
      const data = await safeReadJson<PruneRunResponse & { error?: string }>(
        res
      );
      if (!res.ok || !data) {
        setDryRunError(data?.error ?? "Unable to execute online prune.");
        return;
      }
      setDryRunOpen(false);
      setNotice(
        `Pruned ${data.prunedCount} verified connections online. Local archive copies remain intact.`
      );
      await onRefreshStatus(true);
    } catch {
      setDryRunError("Network error while running prune.");
    } finally {
      setPruneRunning(false);
    }
  };

  const handleRestoreArchived = async (connectionId: string) => {
    setRestoringId(connectionId);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(
        `/api/sync/restore/${encodeURIComponent(connectionId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      const data = await safeReadJson<
        RestoreArchivedConnectionResponse & { error?: string }
      >(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to restore archived connection.");
        return;
      }
      setNotice("Connection restored to Are.na.");
      await onRefreshStatus(true);
    } catch {
      setError("Network error while restoring archived connection.");
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="arena-settings-heading">Online Quota &amp; Auto-Prune</h2>
          <QuietInfoPopover
            label="Auto-Prune SHA-256 safety gate"
            title="4-Check Safety Gate"
            items={[
              "1. Local file exists on disk",
              "2. Verified non-zero byte size",
              "3. Matching SHA-256 checksum",
              "4. Authored & unshielded only",
            ]}
          />
        </div>
        <span className="arena-mono-axis text-xs text-arena-fg">
          {ownedOnlineCount}/{onlineBlockCap} online · Prune @{" "}
          {highWaterDraft || "185"} · Reset to {lowWaterDraft || "160"}
        </span>
      </div>

      {!authenticated ? (
        <p className="text-xs text-arena-fg-muted">
          Sign in to configure archive-first online quota and SHA-256 verified auto-pruning.
        </p>
      ) : (
        <>
          {/* Quota Meter */}
          <div className="space-y-2">
            <div
              className="h-1.5 w-full overflow-hidden bg-arena-surface"
              role="progressbar"
              aria-label="Authored online blocks quota"
              aria-valuenow={ownedOnlineCount}
              aria-valuemin={0}
              aria-valuemax={onlineBlockCap}
            >
              <div
                className={cn(
                  "h-full w-full origin-left transition-transform duration-150 ease-out",
                  quotaPct >= 90 ? "bg-arena-private-fg" : "bg-arena-fg"
                )}
                style={{
                  transform: `scaleX(${Math.max(0, Math.min(1, quotaPct / 100))})`,
                }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-arena-fg-muted">
              <span className="arena-mono-axis">
                {externalExcludedCount} external excluded
              </span>
              <div className="flex items-center gap-3">
                {quota && (
                  <span className="arena-mono-axis inline-flex items-center gap-1">
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    <span>{quota.skippedProtectedCount} shielded</span>
                  </span>
                )}
                <Link
                  href="/offline?view=pruned"
                  className="inline-flex items-center gap-1 text-arena-fg-secondary hover:text-arena-fg hover:underline"
                >
                  <span>Pruned Files</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              </div>
            </div>
          </div>

          <form onSubmit={handleSavePolicy} className="space-y-5">
            <label className="flex cursor-pointer items-center gap-2.5 text-xs text-arena-fg">
              <input
                type="checkbox"
                checked={autoPruneDraft}
                onChange={(e) => setAutoPruneOverride(e.target.checked)}
                className="h-3.5 w-3.5 accent-current"
              />
              <span>Enable auto-pruning</span>
            </label>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <label htmlFor="settings-online-cap" className="arena-settings-label">
                  Online Cap
                </label>
                <input
                  id="settings-online-cap"
                  type="number"
                  min={20}
                  max={10000}
                  value={capDraft}
                  onChange={(e) => setCapOverride(e.target.value)}
                  className="arena-settings-input arena-mono-axis"
                />
              </div>

              <div className="space-y-2">
                <label htmlFor="settings-high-water" className="arena-settings-label">
                  High-Water Trigger
                </label>
                <input
                  id="settings-high-water"
                  type="number"
                  min={10}
                  max={10000}
                  value={highWaterDraft}
                  onChange={(e) => setHighWaterOverride(e.target.value)}
                  className="arena-settings-input arena-mono-axis"
                />
              </div>

              <div className="space-y-2">
                <label htmlFor="settings-low-water" className="arena-settings-label">
                  Low-Water Target
                </label>
                <input
                  id="settings-low-water"
                  type="number"
                  min={5}
                  max={10000}
                  value={lowWaterDraft}
                  onChange={(e) => setLowWaterOverride(e.target.value)}
                  className="arena-settings-input arena-mono-axis"
                />
              </div>
            </div>

            {/* Single Canonical Auto-Prune Check Interval */}
            <div className="space-y-2.5 pt-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-arena-gray-2 pb-1.5">
                <span className="text-xs font-medium text-arena-fg-muted">
                  Auto-Prune Check Interval
                </span>
                <span className="arena-mono-axis text-[11px] text-arena-fg-muted">
                  Last: {formatRelativeTime(lastPrune)} · Next:{" "}
                  {autoPruneDraft
                    ? formatUpcomingTime(nextPrune, pruneInterval)
                    : "Paused"}
                </span>
              </div>
              <div
                role="radiogroup"
                aria-label="Auto-prune check interval"
                className="flex flex-wrap gap-1.5"
              >
                {AUTOPILOT_INTERVAL_OPTIONS.map((opt) => {
                  const selected = pruneInterval === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={savingInterval}
                      onClick={() =>
                        void handleUpdatePruneInterval(opt.value, opt.label)
                      }
                      className={cn(
                        "arena-mono-axis min-h-[34px] min-w-[46px] cursor-pointer rounded-[var(--arena-radius-1)] border px-2.5 py-1 text-xs transition-colors disabled:opacity-50",
                        selected
                          ? "border-arena-fg bg-arena-fg font-medium text-arena-bg"
                          : "border-arena-border bg-arena-bg text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {notice && <p className="text-xs text-arena-open-fg">{notice}</p>}
            {error && (
              <p role="alert" className="text-xs text-arena-private-fg">
                {error}
              </p>
            )}

            <div className="arena-settings-actions">
              <button
                type="button"
                onClick={() => void handleOpenDryRun()}
                className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
              >
                Dry-Run Preview
              </button>
              <button
                type="submit"
                disabled={savingPolicy}
                className="arena-settings-btn border border-arena-fg bg-arena-fg text-arena-bg"
              >
                {savingPolicy ? "Saving…" : "Save Policy"}
              </button>
            </div>
          </form>

          {/* Archived Local-Only Restore List (shown when items exist) */}
          {archivedConnections.length > 0 && (
            <div className="space-y-3 border-t border-arena-border pt-5">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-medium text-arena-fg">
                  Archived Local-Only
                </h3>
                <span className="arena-mono-axis text-xs text-arena-fg-muted">
                  {archivedConnections.length} pruned
                </span>
              </div>

              <div className="overflow-x-auto border-y border-arena-border">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-arena-border text-[11px] font-medium text-arena-fg-muted">
                      <th className="py-2 pr-3">Block</th>
                      <th className="px-3 py-2">Channel</th>
                      <th className="px-3 py-2">Pruned</th>
                      <th className="py-2 pl-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-arena-border">
                    {archivedConnections.slice(0, 8).map((item) => {
                      const busy = restoringId === item.connectionId;
                      return (
                        <tr key={item.connectionId}>
                          <td className="max-w-[220px] py-2 pr-3">
                            <Link
                              href={`/block/${item.blockId}`}
                              className="block truncate font-medium text-arena-fg hover:underline"
                            >
                              {item.blockTitle || `Untitled ${item.blockType}`}
                            </Link>
                          </td>
                          <td className="px-3 py-2">
                            <Link
                              href={`/${encodeURIComponent(item.ownerUsername)}/${encodeURIComponent(item.channelSlug)}`}
                              className="text-arena-fg-secondary hover:text-arena-fg hover:underline"
                            >
                              {item.channelTitle}
                            </Link>
                          </td>
                          <td className="arena-mono-axis whitespace-nowrap px-3 py-2 text-arena-fg-muted">
                            {formatRelativeTime(
                              item.onlinePrunedAt || item.connectedAt
                            )}
                          </td>
                          <td className="whitespace-nowrap py-2 pl-3 text-right">
                            <button
                              type="button"
                              disabled={isReadOnly || busy}
                              onClick={() =>
                                void handleRestoreArchived(item.connectionId)
                              }
                              className="inline-flex cursor-pointer items-center gap-1 text-arena-fg hover:underline disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              <span>{busy ? "Restoring…" : "Restore"}</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Dry-Run Preview & Confirmed Prune Modal — Portaled to document.body at z-[60] */}
      {isClient &&
        createPortal(
          <AnimatePresence>
            {dryRunOpen && (
          <motion.div
            key="dry-run-prune-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Online prune dry-run preview"
            variants={backdropVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="arena-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !pruneRunning) {
                setDryRunOpen(false);
              }
            }}
          >
            <LiquidGlassSurface
              ref={dryRunDialogRef}
              variant="modal"
              specularSheen
              variants={glassModalVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              className="max-h-[85dvh] w-full max-w-xl overflow-y-auto rounded-2xl text-arena-fg"
            >
              <div className="flex items-center justify-between border-b border-arena-border px-5 py-3.5">
                <h2 className="text-sm font-medium text-arena-fg">
                  Auto-Prune Dry-Run Preview
                </h2>
                <button
                  type="button"
                  disabled={pruneRunning}
                  onClick={() => setDryRunOpen(false)}
                  aria-label="Close"
                  className="cursor-pointer p-1 text-arena-fg-muted hover:text-arena-fg"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="space-y-4 p-5 text-xs">
                {dryRunLoading ? (
                  <p className="py-6 text-center text-arena-fg-muted">
                    Checking local disk verification and prune candidates…
                  </p>
                ) : dryRunError ? (
                  <p role="alert" className="text-arena-private-fg">
                    {dryRunError}
                  </p>
                ) : dryRunData ? (
                  <>
                    <p className="text-arena-fg-secondary">
                      {dryRunData.eligibleToPrune.length === 0
                        ? "Your authored online block count is within budget. No connections need pruning."
                        : `${dryRunData.eligibleToPrune.length} oldest verified connections will be removed from Are.na while staying archived locally.`}
                    </p>
                    {dryRunData.eligibleToPrune.length > 0 && (
                      <div className="max-h-64 divide-y divide-arena-border overflow-y-auto border-y border-arena-border">
                        {dryRunData.eligibleToPrune.map((c) => (
                          <div
                            key={c.connectionId}
                            className="flex items-center justify-between gap-3 py-2"
                          >
                            <div className="min-w-0">
                              <p className="truncate font-medium text-arena-fg">
                                {c.blockTitle || `Untitled ${c.blockType}`}
                              </p>
                              <p className="truncate text-[11px] text-arena-fg-muted">
                                {c.channelTitle}
                              </p>
                            </div>
                            <span className="arena-mono-axis shrink-0 text-[11px] text-arena-fg-subtle">
                              {c.eligible ? "SHA-256 verified" : "Skipped"}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-2 pt-2">
                      <button
                        type="button"
                        disabled={pruneRunning}
                        onClick={() => setDryRunOpen(false)}
                        className="cursor-pointer px-3 py-1.5 text-arena-fg-muted hover:text-arena-fg"
                      >
                        Close
                      </button>
                      {dryRunData.eligibleToPrune.length > 0 && (
                        <button
                          type="button"
                          disabled={pruneRunning || isReadOnly}
                          onClick={() => void handleConfirmManualPrune()}
                          className="arena-settings-btn border border-arena-fg bg-arena-fg text-arena-bg"
                        >
                          {pruneRunning ? "Pruning…" : "Run Prune"}
                        </button>
                      )}
                    </div>
                  </>
                ) : null}
              </div>
            </LiquidGlassSurface>
          </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}
