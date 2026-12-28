"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, HardDrive, RefreshCw, Trash2 } from "lucide-react";
import { safeReadJson } from "@/lib/route-cache";
import { formatRelativeTime } from "@/components/settings/settings-types";
import { cn } from "@/lib/utils";

type EvictionMode = "delete_blocks" | "dehydrate_media";

interface StorageCapStatus {
  capGb: number;
  capBytes: number;
  targetBytes: number;
  autoEvictNonOwnedMedia: boolean;
  evictionMode: EvictionMode;
  lastEvictionAt: string | null;
  disk: {
    totalBytes: number;
    sha256Bytes: number;
    thumbsBytes: number;
    discoveryCacheBytes: number;
    totalFiles: number;
  };
  breakdown: {
    ownedBlocks: number;
    ownedDbBytes: number;
    nonOwnedBlocks: number;
    nonOwnedWithLocalFile: number;
    nonOwnedDbBytes: number;
  };
  percentUsed: number;
  overCap: boolean;
  ownedExceedsCap: boolean;
}

interface EvictionResult {
  triggered: boolean;
  dryRun: boolean;
  evictionMode: EvictionMode;
  evictedBlocks: number;
  removedFiles: number;
  reclaimedBytes: number;
  orphanFilesRemoved: number;
  orphanBytesReclaimed: number;
  discoveryRowsCleared: number;
  discoveryBytesReclaimed: number;
  usedBytesBefore: number;
  usedBytesAfter: number;
  capBytes: number;
  targetBytes: number;
  ownedExceedsCap: boolean;
}

const CAP_PRESETS = [5, 10, 20, 50] as const;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[idx]}`;
}

export function StorageCapSection() {
  const [status, setStatus] = useState<StorageCapStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [capDraft, setCapDraft] = useState("10");
  const [autoEvictDraft, setAutoEvictDraft] = useState(true);
  const [modeDraft, setModeDraft] = useState<EvictionMode>("delete_blocks");

  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [enforcing, setEnforcing] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [preview, setPreview] = useState<EvictionResult | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/storage/cap", { cache: "no-store" });
      const data = await safeReadJson<StorageCapStatus & { error?: string }>(res);
      if (!res.ok || !data.disk) {
        setError(data.error ?? "Unable to load local media storage cap.");
        return;
      }
      const payload = data as StorageCapStatus;
      setError(null);
      setStatus(payload);
      setCapDraft(String(payload.capGb));
      setAutoEvictDraft(payload.autoEvictNonOwnedMedia);
      setModeDraft(payload.evictionMode);
    } catch {
      setError("Unable to reach /api/storage/cap.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const parsedCapGb = Number.parseFloat(capDraft);
  const capValid = Number.isFinite(parsedCapGb) && parsedCapGb >= 1 && parsedCapGb <= 500;

  const handleSave = async () => {
    if (!capValid) {
      setError("Storage cap must be between 1 and 500 GB.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/storage/cap", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          capGb: parsedCapGb,
          autoEvictNonOwnedMedia: autoEvictDraft,
          evictionMode: modeDraft,
        }),
      });
      const data = await safeReadJson<{ status?: StorageCapStatus; error?: string }>(res);
      if (!res.ok || !data.status) {
        setError(data.error ?? "Failed to save storage cap settings.");
        return;
      }
      setStatus(data.status);
      setCapDraft(String(data.status.capGb));
      setPreview(null);
      setNotice(`Saved ${data.status.capGb} GB local media storage cap.`);
    } catch {
      setError("Failed to save storage cap settings.");
    } finally {
      setSaving(false);
    }
  };

  const handlePreview = async () => {
    setPreviewing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/storage/cap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dryRun: true,
          force: true,
          capGb: capValid ? parsedCapGb : undefined,
          evictionMode: modeDraft,
        }),
      });
      const data = await safeReadJson<{
        result?: EvictionResult;
        status?: StorageCapStatus;
        error?: string;
      }>(res);
      if (!res.ok || !data.result) {
        setError(data.error ?? "Dry-run preview failed.");
        return;
      }
      setPreview(data.result);
      if (data.status) setStatus(data.status);
    } catch {
      setError("Dry-run preview failed.");
    } finally {
      setPreviewing(false);
    }
  };

  const handleEnforce = async () => {
    setEnforcing(true);
    setConfirmOpen(false);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/storage/cap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dryRun: false,
          force: true,
          capGb: capValid ? parsedCapGb : undefined,
          evictionMode: modeDraft,
        }),
      });
      const data = await safeReadJson<{
        result?: EvictionResult;
        status?: StorageCapStatus;
        error?: string;
      }>(res);
      if (!res.ok || !data.result) {
        setError(data.error ?? "Storage cap eviction failed.");
        return;
      }
      if (data.status) setStatus(data.status);
      setPreview(null);
      const r = data.result;
      setNotice(
        r.triggered
          ? `Reclaimed ${formatBytes(r.reclaimedBytes)} (${r.evictedBlocks.toLocaleString()} non-owned blocks, ${r.removedFiles.toLocaleString()} files). Now at ${formatBytes(r.usedBytesAfter)}.`
          : `Already under target (${formatBytes(r.usedBytesAfter)} / ${formatBytes(r.capBytes)}).`
      );
    } catch {
      setError("Storage cap eviction failed.");
    } finally {
      setEnforcing(false);
    }
  };

  const ownedPct =
    status && status.capBytes > 0
      ? Math.min(100, (status.breakdown.ownedDbBytes / status.capBytes) * 100)
      : 0;
  const totalPct = status ? Math.min(100, status.percentUsed) : 0;
  const nonOwnedPct = Math.max(0, totalPct - ownedPct);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="arena-settings-heading">Local Storage Cap</h2>
          <p className="mt-1 text-xs text-arena-fg-muted">
            Caps local /data/media disk usage and automatically evicts non-owned channel blocks to keep room for your own backups.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadStatus()}
          disabled={loading}
          className="arena-settings-btn border border-arena-surface bg-arena-bg text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
        >
          <RefreshCw
            className={cn("h-3.5 w-3.5", loading && "animate-spin")}
            aria-hidden="true"
          />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3 py-2 text-xs text-arena-private-fg">
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-[var(--arena-radius-1)] border border-arena-surface bg-arena-gray-1 px-3 py-2 text-xs text-arena-fg">
          {notice}
        </div>
      )}

      {status && (
        <div className="space-y-4 rounded-[var(--arena-radius-1)] border border-arena-surface bg-arena-bg p-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-arena-fg">
                <HardDrive className="h-4 w-4 text-arena-fg-muted" aria-hidden="true" />
                <span className="tabular-nums">
                  {formatBytes(status.disk.totalBytes)} / {status.capGb} GB
                </span>
                {status.overCap && (
                  <span className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-1.5 py-0.5 text-[11px] font-medium text-arena-private-fg">
                    Over cap ({status.percentUsed}%)
                  </span>
                )}
              </div>
              <span className="text-xs tabular-nums text-arena-fg-muted">
                Last auto-eviction: {formatRelativeTime(status.lastEvictionAt)}
              </span>
            </div>

            <div className="h-2 w-full overflow-hidden rounded-full bg-arena-gray-1">
              <div className="flex h-full w-full">
                <div
                  className="h-full bg-arena-fg transition-all"
                  style={{ width: `${ownedPct}%` }}
                  title={`User-owned backups: ${formatBytes(status.breakdown.ownedDbBytes)}`}
                />
                <div
                  className={cn(
                    "h-full transition-all",
                    status.overCap ? "bg-arena-private-fg/70" : "bg-arena-fg-muted/50"
                  )}
                  style={{ width: `${nonOwnedPct}%` }}
                  title={`Non-owned cached media: ${formatBytes(status.breakdown.nonOwnedDbBytes)}`}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 pt-1 text-xs sm:grid-cols-3">
              <div className="rounded-[var(--arena-radius-1)] border border-arena-surface px-2.5 py-2">
                <p className="text-arena-fg-muted">Owned Backups (Protected)</p>
                <p className="mt-0.5 font-medium tabular-nums text-arena-fg">
                  {formatBytes(status.breakdown.ownedDbBytes)} &middot; {status.breakdown.ownedBlocks.toLocaleString()} blocks
                </p>
              </div>
              <div className="rounded-[var(--arena-radius-1)] border border-arena-surface px-2.5 py-2">
                <p className="text-arena-fg-muted">Non-Owned Cached</p>
                <p className="mt-0.5 font-medium tabular-nums text-arena-fg">
                  {formatBytes(status.breakdown.nonOwnedDbBytes)} &middot; {status.breakdown.nonOwnedBlocks.toLocaleString()} blocks
                </p>
              </div>
              <div className="rounded-[var(--arena-radius-1)] border border-arena-surface px-2.5 py-2">
                <p className="text-arena-fg-muted">Disk Breakdown</p>
                <p className="mt-0.5 font-medium tabular-nums text-arena-fg">
                  {formatBytes(status.disk.sha256Bytes)} vault &middot; {formatBytes(status.disk.thumbsBytes)} thumbs
                </p>
              </div>
            </div>

            {status.ownedExceedsCap && (
              <div className="flex items-start gap-2 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3 py-2 text-xs text-arena-private-fg">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Your user-owned backups ({formatBytes(status.breakdown.ownedDbBytes)}) exceed the {status.capGb} GB cap. Owned backups are never deleted; raise the cap to resume caching non-owned channels.
                </span>
              </div>
            )}
          </div>

          <div className="space-y-3 border-t border-arena-surface pt-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="loc-al-storage-cap-gb"
                  className="block text-xs font-medium text-arena-fg"
                >
                  Storage Cap (GB)
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    id="loc-al-storage-cap-gb"
                    type="number"
                    min={1}
                    max={500}
                    step={1}
                    value={capDraft}
                    onChange={(e) => setCapDraft(e.target.value)}
                    className="w-24 rounded-[var(--arena-radius-1)] border border-arena-surface bg-arena-bg px-2.5 py-1.5 text-xs tabular-nums text-arena-fg focus:border-arena-border-strong focus:outline-none"
                  />
                  {CAP_PRESETS.map((gb) => (
                    <button
                      key={gb}
                      type="button"
                      onClick={() => setCapDraft(String(gb))}
                      className={cn(
                        "cursor-pointer rounded-[var(--arena-radius-1)] border px-2 py-1 text-xs tabular-nums transition-colors",
                        Number(capDraft) === gb
                          ? "border-arena-border-strong bg-arena-gray-2 font-medium text-arena-fg"
                          : "border-arena-surface bg-arena-bg text-arena-fg-secondary hover:bg-arena-gray-1"
                      )}
                    >
                      {gb} GB
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                disabled={saving || !capValid}
                onClick={() => void handleSave()}
                className="arena-settings-btn border border-arena-border-strong bg-arena-fg text-arena-bg hover:opacity-90 disabled:opacity-50"
              >
                {saving ? "Saving..." : "Save Cap"}
              </button>
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 text-xs text-arena-fg">
              <input
                type="checkbox"
                checked={autoEvictDraft}
                onChange={(e) => setAutoEvictDraft(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">
                  Auto-evict non-owned channel blocks when over cap
                </span>
                <span className="block text-arena-fg-muted">
                  Trims oldest non-owned blocks down to 85% of the cap after syncs and every 15 minutes. User-owned blocks and channels are always protected.
                </span>
              </span>
            </label>

            <div className="space-y-1">
              <p className="text-xs font-medium text-arena-fg">Non-owned eviction action</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setModeDraft("delete_blocks")}
                  className={cn(
                    "cursor-pointer rounded-[var(--arena-radius-1)] border px-2.5 py-1.5 text-xs transition-colors",
                    modeDraft === "delete_blocks"
                      ? "border-arena-border-strong bg-arena-gray-2 font-medium text-arena-fg"
                      : "border-arena-surface bg-arena-bg text-arena-fg-secondary hover:bg-arena-gray-1"
                  )}
                >
                  Delete non-owned blocks &amp; files
                </button>
                <button
                  type="button"
                  onClick={() => setModeDraft("dehydrate_media")}
                  className={cn(
                    "cursor-pointer rounded-[var(--arena-radius-1)] border px-2.5 py-1.5 text-xs transition-colors",
                    modeDraft === "dehydrate_media"
                      ? "border-arena-border-strong bg-arena-gray-2 font-medium text-arena-fg"
                      : "border-arena-surface bg-arena-bg text-arena-fg-secondary hover:bg-arena-gray-1"
                  )}
                >
                  Delete local files only (keep metadata)
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-arena-surface pt-3">
              <button
                type="button"
                disabled={previewing || enforcing}
                onClick={() => void handlePreview()}
                className="arena-settings-btn border border-arena-surface bg-arena-bg text-arena-fg hover:border-arena-border-strong"
              >
                {previewing ? "Calculating..." : "Preview Prune (Dry Run)"}
              </button>

              {!confirmOpen ? (
                <button
                  type="button"
                  disabled={enforcing || previewing}
                  onClick={() => setConfirmOpen(true)}
                  className="arena-settings-btn border border-arena-private-border bg-arena-bg text-arena-private-fg hover:bg-arena-private-bg"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{enforcing ? "Pruning..." : "Enforce Cap Now"}</span>
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-2.5 py-1.5 text-xs text-arena-private-fg">
                  <span>Evict non-owned blocks down to 85% of {capDraft} GB?</span>
                  <button
                    type="button"
                    disabled={enforcing}
                    onClick={() => void handleEnforce()}
                    className="cursor-pointer rounded-[var(--arena-radius-1)] bg-arena-private-fg px-2 py-0.5 font-medium text-arena-bg"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(false)}
                    className="cursor-pointer px-1.5 py-0.5 underline"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            {preview && (
              <div className="rounded-[var(--arena-radius-1)] border border-arena-surface bg-arena-gray-1 p-3 text-xs tabular-nums">
                <p className="font-medium text-arena-fg">
                  Dry-Run Preview ({preview.evictionMode === "delete_blocks" ? "Delete non-owned blocks" : "Dehydrate media only"})
                </p>
                {preview.triggered ? (
                  <p className="mt-1 text-arena-fg-secondary">
                    Would evict {preview.evictedBlocks.toLocaleString()} non-owned blocks ({preview.removedFiles.toLocaleString()} files, including {preview.orphanFilesRemoved.toLocaleString()} orphans) to reclaim ~{formatBytes(preview.reclaimedBytes)} ({formatBytes(preview.usedBytesBefore)} &rarr; ~{formatBytes(preview.usedBytesAfter)}). All {status.breakdown.ownedBlocks.toLocaleString()} user-owned blocks remain protected.
                  </p>
                ) : (
                  <p className="mt-1 text-arena-fg-secondary">
                    Already below target ({formatBytes(preview.usedBytesBefore)} / {formatBytes(preview.capBytes)}). No eviction needed.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
