"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  Eye,
  ExternalLink,
  KeyRound,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from "lucide-react";
import { ArenaConnectModal } from "@/components/ArenaConnectModal";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { DiscoveryCacheSettingsPanel } from "@/components/DiscoveryCacheSettingsPanel";
import { TopBar } from "@/components/TopBar";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaRateLimitBucketSnapshot,
  BridgeSyncMode,
  PruneDryRunResponse,
  PruneRunResponse,
  QuotaSummaryResponse,
  RestoreArchivedConnectionResponse,
  SyncRunDirection,
  SyncStatusResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";

const VISIBILITY_ICON: Record<ChannelVisibility, ArenaIconName> = {
  open: "Open",
  closed: "Closed",
  private: "Private",
};

const VISIBILITY_TEXT: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg",
  closed: "text-arena-closed-fg",
  private: "text-arena-private-fg",
};

const SYNC_MODE_OPTIONS: Array<{ value: BridgeSyncMode; label: string }> = [
  { value: "none", label: "Local Only" },
  { value: "pull_mirror", label: "Pull Mirror" },
  { value: "bidirectional", label: "Bidirectional" },
];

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
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatDuration(startedAt: string, finishedAt: string | null): string {
  if (!finishedAt) return "In progress";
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

function RateLimitGauge({
  label,
  windowLabel,
  bucket,
}: {
  label: string;
  windowLabel: string;
  bucket: ArenaRateLimitBucketSnapshot;
}) {
  const limit = Math.max(1, bucket.limit);
  const remaining = Math.max(0, Math.min(limit, bucket.remaining));
  const pct = Math.round((remaining / limit) * 100);
  const lowHeadroom = remaining <= Math.max(2, Math.floor(limit * 0.2));

  return (
    <div className="space-y-2 border-r border-arena-border px-4 py-3.5 last:border-r-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-arena-fg">{label}</span>
        <span
          className={cn(
            "arena-mono-axis text-xs tabular-nums",
            lowHeadroom ? "text-arena-private-fg" : "text-arena-fg-secondary"
          )}
        >
          {remaining} / {limit}
        </span>
      </div>
      <div
        className="h-1 w-full overflow-hidden bg-arena-surface"
        role="progressbar"
        aria-label={`${label} rate limit remaining`}
        aria-valuenow={remaining}
        aria-valuemin={0}
        aria-valuemax={limit}
      >
        <div
          className={cn(
            "h-full transition-all duration-300",
            lowHeadroom ? "bg-arena-private-fg" : "bg-arena-fg"
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="arena-mono-axis text-[11px] text-arena-fg-subtle">
        {windowLabel}
        {bucket.pausedUntil
          ? ` · paused until ${new Date(bucket.pausedUntil).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
            })}`
          : bucket.resetAt
            ? ` · resets ${new Date(bucket.resetAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })}`
            : ` · ${bucket.source}`}
      </p>
    </div>
  );
}

export function SyncSettingsWorkspace() {
  const { loading: authLoading, authenticated, user, refreshAuth } = useAuth();
  const [status, setStatus] = useState<SyncStatusResponse | null>(null);
  const [quota, setQuota] = useState<QuotaSummaryResponse | null>(null);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [triggerBusy, setTriggerBusy] = useState<SyncRunDirection | null>(null);
  const [forceFull, setForceFull] = useState(false);
  const [updatingChannelId, setUpdatingChannelId] = useState<string | null>(
    null
  );
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [connectModalOpen, setConnectModalOpen] = useState(false);

  // Quota & Auto-Prune editable settings
  const [autoPruneDraft, setAutoPruneDraft] = useState(false);
  const [capDraft, setCapDraft] = useState("200");
  const [highWaterDraft, setHighWaterDraft] = useState("185");
  const [lowWaterDraft, setLowWaterDraft] = useState("160");
  const [savingQuotaPrefs, setSavingQuotaPrefs] = useState(false);
  const [quotaPrefsNotice, setQuotaPrefsNotice] = useState<string | null>(null);
  const [quotaPrefsError, setQuotaPrefsError] = useState<string | null>(null);

  // Dry-Run Preview Modal & Confirmed Prune Execution
  const [dryRunOpen, setDryRunOpen] = useState(false);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunData, setDryRunData] = useState<PruneDryRunResponse | null>(
    null
  );
  const [dryRunError, setDryRunError] = useState<string | null>(null);
  const [pruneRunning, setPruneRunning] = useState(false);

  const hydrateQuotaDrafts = useCallback((q: QuotaSummaryResponse) => {
    setAutoPruneDraft(q.autoPruneEnabled);
    setCapDraft(String(q.onlineBlockCap));
    setHighWaterDraft(String(q.pruneHighWater));
    setLowWaterDraft(String(q.pruneLowWater));
  }, []);

  const fetchStatus = useCallback(async () => {
    try {
      const [statusRes, quotaRes] = await Promise.all([
        fetch("/api/sync/status", { cache: "no-store" }),
        fetch("/api/sync/quota", { cache: "no-store" }),
      ]);
      if (statusRes.status === 401) {
        setStatus(null);
        setQuota(null);
        setLoadError(null);
        setLoadedOnce(true);
        return;
      }
      const data = (await statusRes.json()) as SyncStatusResponse & {
        error?: string;
      };
      if (!statusRes.ok) {
        setLoadError(data.error ?? "Unable to load sync status.");
        setLoadedOnce(true);
        return;
      }
      setStatus(data);
      if (quotaRes.ok) {
        const quotaData = (await quotaRes.json()) as QuotaSummaryResponse;
        setQuota(quotaData);
        hydrateQuotaDrafts(quotaData);
      }
      setLoadError(null);
      setLoadedOnce(true);
    } catch {
      setLoadError("Network error while loading sync status.");
      setLoadedOnce(true);
    }
  }, [hydrateQuotaDrafts]);

  useEffect(() => {
    if (authLoading || !authenticated) return;
    let cancelled = false;
    void (async () => {
      try {
        const [statusRes, quotaRes] = await Promise.all([
          fetch("/api/sync/status", { cache: "no-store" }),
          fetch("/api/sync/quota", { cache: "no-store" }),
        ]);
        if (cancelled) return;
        if (statusRes.status === 401) {
          setStatus(null);
          setQuota(null);
          setLoadedOnce(true);
          return;
        }
        const data = (await statusRes.json()) as SyncStatusResponse & {
          error?: string;
        };
        if (cancelled) return;
        if (!statusRes.ok) {
          setLoadError(data.error ?? "Unable to load sync status.");
        } else {
          setStatus(data);
          if (quotaRes.ok) {
            const quotaData = (await quotaRes.json()) as QuotaSummaryResponse;
            if (!cancelled) {
              setQuota(quotaData);
              hydrateQuotaDrafts(quotaData);
            }
          }
          setLoadError(null);
        }
        setLoadedOnce(true);
      } catch {
        if (!cancelled) {
          setLoadError("Network error while loading sync status.");
          setLoadedOnce(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authLoading, authenticated, hydrateQuotaDrafts]);

  const hasActiveRun = Boolean(
    status?.runs.some(
      (run) => run.status === "queued" || run.status === "running"
    )
  );

  useEffect(() => {
    if (!authenticated || !hasActiveRun) return;
    const timer = window.setInterval(() => {
      void fetchStatus();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [authenticated, hasActiveRun, fetchStatus]);

  useEffect(() => {
    if (!dryRunOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !pruneRunning) {
        setDryRunOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dryRunOpen, pruneRunning]);

  const handleTriggerSync = async (direction: SyncRunDirection) => {
    setTriggerBusy(direction);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch("/api/sync/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction, forceFull }),
      });
      const data = (await res.json()) as {
        skipped?: boolean;
        notice?: string | null;
        error?: string;
      };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to trigger sync.");
        return;
      }
      if (data.notice) {
        setActionNotice(data.notice);
      } else {
        setActionNotice(
          direction === "pull"
            ? "Queued Are.na pull sync."
            : direction === "push"
              ? "Queued Are.na push sync."
              : "Queued bidirectional Are.na account sync."
        );
      }
      await fetchStatus();
    } catch {
      setActionError("Network error while triggering sync.");
    } finally {
      setTriggerBusy(null);
    }
  };

  const handleUpdateChannelSync = async (
    channelSlug: string,
    channelId: string,
    patch: { bridgeSyncMode?: BridgeSyncMode; protectFromPrune?: boolean }
  ) => {
    setUpdatingChannelId(channelId);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch(
        `/api/channels/${encodeURIComponent(channelSlug)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        }
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to update channel sync setting.");
        return;
      }
      await fetchStatus();
    } catch {
      setActionError("Network error while updating channel sync setting.");
    } finally {
      setUpdatingChannelId(null);
    }
  };

  const handleSaveQuotaPrefs = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuotaPrefsError(null);
    setQuotaPrefsNotice(null);

    const onlineBlockCap = Number.parseInt(capDraft, 10);
    const pruneHighWater = Number.parseInt(highWaterDraft, 10);
    const pruneLowWater = Number.parseInt(lowWaterDraft, 10);

    if (
      !Number.isInteger(onlineBlockCap) ||
      onlineBlockCap < 20 ||
      onlineBlockCap > 10000
    ) {
      setQuotaPrefsError("Online cap must be an integer between 20 and 10,000.");
      return;
    }
    if (
      !Number.isInteger(pruneHighWater) ||
      pruneHighWater < 10 ||
      pruneHighWater > onlineBlockCap
    ) {
      setQuotaPrefsError(
        "High-water trigger must be at least 10 and no greater than the online cap."
      );
      return;
    }
    if (
      !Number.isInteger(pruneLowWater) ||
      pruneLowWater < 5 ||
      pruneLowWater >= pruneHighWater
    ) {
      setQuotaPrefsError(
        "Low-water target must be at least 5 and strictly less than the high-water trigger."
      );
      return;
    }

    setSavingQuotaPrefs(true);
    try {
      const res = await fetch("/api/auth/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          autoPruneEnabled: autoPruneDraft,
          onlineBlockCap,
          pruneHighWater,
          pruneLowWater,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setQuotaPrefsError(data.error ?? "Unable to save quota preferences.");
        return;
      }
      setQuotaPrefsNotice("Saved online block-space quota settings.");
      await Promise.all([fetchStatus(), refreshAuth()]);
    } catch {
      setQuotaPrefsError("Network error while saving quota preferences.");
    } finally {
      setSavingQuotaPrefs(false);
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
      const data = (await res.json()) as PruneDryRunResponse & {
        error?: string;
      };
      if (!res.ok) {
        setDryRunError(data.error ?? "Unable to compute dry-run prune preview.");
        return;
      }
      setDryRunData(data);
    } catch {
      setDryRunError("Network error while running dry-run preview.");
    } finally {
      setDryRunLoading(false);
    }
  };

  const handleConfirmManualPrune = async () => {
    setPruneRunning(true);
    setDryRunError(null);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch("/api/sync/prune/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmedAfterDryRun: true }),
      });
      const data = (await res.json()) as PruneRunResponse & { error?: string };
      if (!res.ok) {
        setDryRunError(data.error ?? data.notice ?? "Unable to run auto-prune.");
        return;
      }
      setDryRunOpen(false);
      setActionNotice(
        data.notice ??
          `Pruned ${data.prunedCount} oldest online connections. All local blocks and media remain intact.`
      );
      await fetchStatus();
    } catch {
      setDryRunError("Network error while executing online prune.");
    } finally {
      setPruneRunning(false);
    }
  };

  const handleImmediateRestore = async (connectionId: string, key: string) => {
    setResolvingId(key);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch(
        `/api/sync/restore/${encodeURIComponent(connectionId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }
      );
      const data = (await res.json()) as RestoreArchivedConnectionResponse & {
        error?: string;
      };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to restore block to Are.na.");
        return;
      }
      setActionNotice(
        data.notice ??
          "Restored block back onto Are.na and shielded it from auto-pruning."
      );
      await fetchStatus();
    } catch {
      setActionError("Network error while restoring archived block.");
    } finally {
      setResolvingId(null);
    }
  };

  const handleResolveAction = async (
    payload:
      | { action: "keep_local"; blockId: string }
      | { action: "accept_remote"; blockId: string },
    key: string
  ) => {
    setResolvingId(key);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch("/api/sync/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setActionError(data.error ?? "Unable to complete sync action.");
        return;
      }
      if (payload.action === "keep_local") {
        setActionNotice(
          "Kept local version and queued it for background push to Are.na."
        );
      } else {
        setActionNotice("Applied remote Are.na metadata and marked block synced.");
      }
      await fetchStatus();
    } catch {
      setActionError("Network error while resolving sync item.");
    } finally {
      setResolvingId(null);
    }
  };

  const credential = status?.credential ?? null;
  const isReadOnly = credential?.scope === "read";
  const ownerUsername = user?.username ?? "local";

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <TopBar />

      <main className="mx-auto max-w-[1440px] px-4 pt-8 pb-[max(5.5rem,calc(4.25rem+env(safe-area-inset-bottom)))] sm:px-6 sm:pt-10 min-[521px]:pb-12">
        {/* Page Header */}
        <div className="flex flex-col justify-between gap-4 border-b border-arena-border pb-6 lg:flex-row lg:items-end">
          <div className="space-y-1.5">
            <p className="arena-mono-axis text-[11px] uppercase tracking-wider text-arena-fg-subtle">
              Settings / Sync &amp; Archive
            </p>
            <h1 className="text-2xl font-medium tracking-tight text-arena-fg md:text-3xl">
              Bidirectional Are.na Sync &amp; Local Vault
            </h1>
            <p className="max-w-2xl text-sm text-arena-fg-secondary">
              Pull your Are.na channels into permanent offline storage on{" "}
              <code className="arena-mono-axis text-xs">/data/media</code>, opt
              specific channels into two-way sync, and inspect items archived
              locally when removed online.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setConnectModalOpen(true)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {credential?.connected ? "Are.na Token" : "Connect Are.na Token"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void fetchStatus()}
              disabled={!authenticated}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Unauthenticated State */}
        {!authLoading && !authenticated ? (
          <section className="mt-8 rounded-[3px] border border-arena-border bg-arena-surface p-8">
            <h2 className="text-base font-medium text-arena-fg">
              Sign in to manage Are.na sync
            </h2>
            <p className="mt-2 max-w-xl text-sm text-arena-fg-secondary">
              Account sync credentials, per-channel sync modes, and archived
              vault records are private to your loc.al account.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Link
                href="/login?next=/settings/sync"
                className="inline-flex items-center rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
              >
                Sign in
              </Link>
              <Link
                href="/setup"
                className="inline-flex items-center rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
              >
                Create account in Setup
              </Link>
            </div>
          </section>
        ) : authLoading || !loadedOnce ? (
          <p className="mt-8 text-sm text-arena-fg-muted">
            Loading sync status…
          </p>
        ) : loadError ? (
          <div
            role="alert"
            className="mt-8 rounded-[3px] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg"
          >
            {loadError}
          </div>
        ) : status ? (
          <div className="mt-8 space-y-8">
            {/* Connection & Trigger Bar */}
            <section className="rounded-[3px] border border-arena-border bg-arena-bg">
              <div className="flex flex-col justify-between gap-4 border-b border-arena-border p-5 lg:flex-row lg:items-center">
                <div className="space-y-1">
                  {credential?.connected ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-arena-fg">
                        <ShieldCheck
                          className="h-4 w-4 text-arena-open-fg"
                          aria-hidden="true"
                        />
                        <span>
                          Are.na @{credential.arenaUsername || "connected"}
                        </span>
                        <span className="arena-mono-axis text-xs font-normal text-arena-fg-muted">
                          · {credential.arenaTier ?? "free"} tier ·{" "}
                          {credential.scope} scope ·{" "}
                          {credential.authMethod === "oauth2" ? "OAuth 2.0" : "PAT"}
                        </span>
                      </div>
                      <p className="text-xs text-arena-fg-muted">
                        Periodic pull sweep runs automatically every 30 minutes
                        while the worker is active; bidirectional edits auto-push
                        after a 5-second debounce.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-sm font-medium text-arena-fg">
                        No Are.na account connected
                      </p>
                      <p className="text-xs text-arena-fg-muted">
                        Paste a Personal Access Token to pull your recent Are.na
                        channels and enable live feeds immediately.
                      </p>
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => setConnectModalOpen(true)}
                          className="inline-flex cursor-pointer items-center gap-1.5 border border-arena-fg bg-arena-fg px-3.5 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90"
                        >
                          <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Connect Are.na Token</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="mr-2 inline-flex cursor-pointer items-center gap-1.5 text-xs text-arena-fg-secondary">
                    <input
                      type="checkbox"
                      checked={forceFull}
                      onChange={(e) => setForceFull(e.target.checked)}
                      className="h-3.5 w-3.5 accent-black"
                    />
                    <span>Force full rescan</span>
                  </label>

                  <button
                    type="button"
                    disabled={!credential?.connected || triggerBusy !== null}
                    onClick={() =>
                      void handleTriggerSync(
                        isReadOnly ? "pull" : "bidirectional"
                      )
                    }
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-3.5 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCw
                      className={cn(
                        "h-3.5 w-3.5",
                        triggerBusy === "bidirectional" && "animate-spin"
                      )}
                      aria-hidden="true"
                    />
                    <span>
                      {triggerBusy === "bidirectional"
                        ? "Queuing..."
                        : isReadOnly
                          ? "Pull Mirror Now"
                          : "Sync Account Now"}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={!credential?.connected || triggerBusy !== null}
                    onClick={() => void handleTriggerSync("pull")}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Pull Only</span>
                  </button>

                  <button
                    type="button"
                    disabled={
                      !credential?.connected ||
                      isReadOnly ||
                      triggerBusy !== null
                    }
                    title={
                      isReadOnly
                        ? "Requires a write-scoped Are.na token"
                        : "Push pending local changes to Are.na"
                    }
                    onClick={() => void handleTriggerSync("push")}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <ArrowUpFromLine className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Push Pending</span>
                  </button>
                </div>
              </div>

              {/* Read-only notice */}
              {status.readOnlyNotice && (
                <div className="flex items-start gap-2.5 border-b border-arena-border bg-arena-surface px-5 py-3 text-xs text-arena-fg-secondary">
                  <AlertTriangle
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-arena-private-fg"
                    aria-hidden="true"
                  />
                  <span>
                    {status.readOnlyNotice}{" "}
                    <Link
                      href="/setup?step=2"
                      className="font-medium text-arena-fg underline"
                    >
                      Update token in Setup
                    </Link>
                  </span>
                </div>
              )}

              {actionNotice && (
                <div className="border-b border-arena-border bg-arena-open-bg/50 px-5 py-2.5 text-xs text-arena-open-fg">
                  {actionNotice}
                </div>
              )}

              {actionError && (
                <div
                  role="alert"
                  className="border-b border-arena-border bg-arena-private-bg px-5 py-2.5 text-xs text-arena-private-fg"
                >
                  {actionError}
                </div>
              )}

              {/* KPI Strip */}
              <div className="grid grid-cols-2 divide-x divide-y divide-arena-border border-b border-arena-border md:grid-cols-4 md:divide-y-0">
                <div className="p-4">
                  <p className="text-[11px] text-arena-fg-muted">
                    Synced Channels
                  </p>
                  <p className="arena-mono-axis mt-1 text-2xl font-medium tabular-nums text-arena-fg">
                    {status.stats.pullMirrorChannels +
                      status.stats.bidirectionalChannels}
                    <span className="ml-1 text-xs font-normal text-arena-fg-subtle">
                      / {status.stats.totalChannels}
                    </span>
                  </p>
                  <p className="arena-mono-axis mt-1 text-[11px] text-arena-fg-muted">
                    {status.stats.pullMirrorChannels} pull ·{" "}
                    {status.stats.bidirectionalChannels} two-way
                  </p>
                </div>

                <div className="p-4">
                  <p className="text-[11px] text-arena-fg-muted">
                    SHA-256 Verified Media
                  </p>
                  <p className="arena-mono-axis mt-1 text-2xl font-medium tabular-nums text-arena-fg">
                    {status.stats.verifiedMediaCount}
                  </p>
                  <p className="mt-1 text-[11px] text-arena-fg-muted">
                    Archived in /data/media
                  </p>
                </div>

                <div className="p-4">
                  <p className="text-[11px] text-arena-fg-muted">
                    Archived Local-Only
                  </p>
                  <p className="arena-mono-axis mt-1 text-2xl font-medium tabular-nums text-arena-fg">
                    {status.stats.archivedLocalOnlyCount}
                  </p>
                  <p className="mt-1 text-[11px] text-arena-fg-muted">
                    Preserved offline; never auto-deleted
                  </p>
                </div>

                <div className="p-4">
                  <p className="text-[11px] text-arena-fg-muted">
                    Pending Push / Conflicts
                  </p>
                  <p className="arena-mono-axis mt-1 text-2xl font-medium tabular-nums text-arena-fg">
                    {status.stats.pendingPushCount}
                    <span className="mx-1.5 text-arena-fg-subtle">/</span>
                    <span
                      className={cn(
                        status.stats.conflictCount > 0 &&
                          "text-arena-private-fg"
                      )}
                    >
                      {status.stats.conflictCount}
                    </span>
                  </p>
                  <p className="mt-1 text-[11px] text-arena-fg-muted">
                    {status.stats.conflictCount > 0
                      ? "Review conflicts below"
                      : "All synced metadata clean"}
                  </p>
                </div>
              </div>

              {/* Rate-Limit Telemetry Row */}
              <div className="grid grid-cols-1 divide-y divide-arena-border md:grid-cols-3 md:divide-y-0">
                <RateLimitGauge
                  label="Are.na Read Bucket"
                  windowLabel="Per minute"
                  bucket={status.rateLimit.buckets["read-minute"]}
                />
                <RateLimitGauge
                  label="Are.na Write Burst"
                  windowLabel="Per minute"
                  bucket={status.rateLimit.buckets["write-minute"]}
                />
                <RateLimitGauge
                  label="Are.na Write Hourly"
                  windowLabel="Per hour"
                  bucket={status.rateLimit.buckets["write-hour"]}
                />
              </div>
            </section>

            {/* Online Block-Space Quota & Auto-Pruner */}
            {quota && (
              <section className="rounded-[3px] border border-arena-border bg-arena-bg">
                <div className="flex flex-col justify-between gap-4 border-b border-arena-border px-5 py-4 lg:flex-row lg:items-center">
                  <div className="space-y-1">
                    <h2 className="text-sm font-medium text-arena-fg">
                      Online Block-Space Quota &amp; Auto-Pruner
                    </h2>
                    <p className="max-w-2xl text-xs text-arena-fg-muted">
                      Automatically frees online Are.na block slots by removing
                      oldest unshielded connections once usage crosses your
                      high-water trigger—only after verifying every block and
                      SHA-256 media file is permanently archived locally.
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!credential?.connected}
                      onClick={() => void handleOpenDryRun()}
                      className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border-strong bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:bg-arena-surface disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Preview Oldest Blocks to Prune (Dry Run)</span>
                    </button>
                  </div>
                </div>

                {/* Online Block-Space Meter */}
                <div className="space-y-3 border-b border-arena-border px-5 py-4">
                  {(() => {
                    const safeCap = Math.max(1, quota.onlineBlockCap);
                    const usedPct = Math.min(
                      100,
                      Math.round((quota.effectiveOnlineCount / safeCap) * 100)
                    );
                    const lowPct = Math.min(
                      100,
                      Math.round((quota.pruneLowWater / safeCap) * 100)
                    );
                    const highPct = Math.min(
                      100,
                      Math.round((quota.pruneHighWater / safeCap) * 100)
                    );
                    const stateLabel = quota.overHighWater
                      ? `Over high-water · ${quota.targetPruneCount} to prune`
                      : quota.effectiveOnlineCount >= quota.pruneLowWater
                        ? "Approaching trigger"
                        : "Within quota";

                    return (
                      <>
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <div className="flex flex-wrap items-baseline gap-2.5">
                            <span className="arena-mono-axis text-xl font-medium tabular-nums text-arena-fg">
                              {quota.effectiveOnlineCount} /{" "}
                              {quota.onlineBlockCap}
                            </span>
                            <span className="text-xs text-arena-fg-muted">
                              active online synced connections
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span
                              className={cn(
                                "arena-mono-axis font-medium",
                                quota.overHighWater
                                  ? "text-arena-private-fg"
                                  : "text-arena-fg-secondary"
                              )}
                            >
                              {stateLabel}
                            </span>
                            <span aria-hidden="true" className="text-arena-fg-subtle">
                              ·
                            </span>
                            <span className="arena-mono-axis text-arena-fg-muted">
                              {quota.skippedProtectedCount} shielded/pinned
                            </span>
                          </div>
                        </div>

                        <div
                          className="relative h-2.5 w-full overflow-hidden rounded-[2px] border border-arena-border bg-arena-surface"
                          role="progressbar"
                          aria-label="Online Are.na block-space usage"
                          aria-valuenow={quota.effectiveOnlineCount}
                          aria-valuemin={0}
                          aria-valuemax={quota.onlineBlockCap}
                        >
                          <div
                            className={cn(
                              "h-full transition-all duration-300",
                              quota.overHighWater
                                ? "bg-arena-private-fg"
                                : "bg-arena-fg"
                            )}
                            style={{ width: `${usedPct}%` }}
                          />
                          <div
                            aria-hidden="true"
                            title={`Low-water target: ${quota.pruneLowWater}`}
                            className="absolute top-0 bottom-0 w-px bg-arena-fg-muted/70"
                            style={{ left: `${lowPct}%` }}
                          />
                          <div
                            aria-hidden="true"
                            title={`High-water trigger: ${quota.pruneHighWater}`}
                            className="absolute top-0 bottom-0 w-px bg-arena-private-fg"
                            style={{ left: `${highPct}%` }}
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-arena-fg-muted">
                          <span className="arena-mono-axis tabular-nums">
                            Low-water target: {quota.pruneLowWater} ·
                            High-water trigger: {quota.pruneHighWater} · Cap:{" "}
                            {quota.onlineBlockCap}
                          </span>
                          <span className="arena-mono-axis tabular-nums">
                            Local tracked: {quota.activeOnlineLocalCount}
                            {quota.remoteMeBlockCount !== null
                              ? ` · Are.na /v3/me: ${quota.remoteMeBlockCount}`
                              : " · Are.na /v3/me: offline/cached"}
                          </span>
                        </div>
                      </>
                    );
                  })()}
                </div>

                {/* Editable Auto-Prune Toggle & Threshold Form */}
                <form
                  onSubmit={handleSaveQuotaPrefs}
                  className="space-y-4 px-5 py-4"
                >
                  <div className="grid gap-4 lg:grid-cols-12 lg:items-end">
                    <label className="flex cursor-pointer items-start justify-between gap-3 rounded-[3px] border border-arena-border bg-arena-surface px-3.5 py-2.5 lg:col-span-5">
                      <div>
                        <span className="block text-xs font-medium text-arena-fg">
                          Enable Auto-Prune on Push
                        </span>
                        <span className="mt-0.5 block text-[11px] text-arena-fg-muted">
                          {isReadOnly
                            ? "Requires a write-scoped Are.na token to prune online connections."
                            : "Runs automatically before and after bidirectional pushes once usage crosses high-water."}
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        checked={autoPruneDraft}
                        disabled={isReadOnly}
                        onChange={(e) => setAutoPruneDraft(e.target.checked)}
                        className="mt-0.5 h-4 w-4 cursor-pointer accent-black disabled:cursor-not-allowed"
                      />
                    </label>

                    <div className="space-y-1 lg:col-span-2">
                      <label
                        htmlFor="quota-online-cap"
                        className="block text-[11px] font-medium text-arena-fg-secondary"
                      >
                        Online Cap
                      </label>
                      <input
                        id="quota-online-cap"
                        type="number"
                        min={20}
                        max={10000}
                        value={capDraft}
                        onChange={(e) => setCapDraft(e.target.value)}
                        className="arena-mono-axis w-full rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs tabular-nums text-arena-fg focus:border-arena-focus focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1 lg:col-span-2">
                      <label
                        htmlFor="quota-high-water"
                        className="block text-[11px] font-medium text-arena-fg-secondary"
                      >
                        High-Water
                      </label>
                      <input
                        id="quota-high-water"
                        type="number"
                        min={10}
                        max={10000}
                        value={highWaterDraft}
                        onChange={(e) => setHighWaterDraft(e.target.value)}
                        className="arena-mono-axis w-full rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs tabular-nums text-arena-fg focus:border-arena-focus focus:outline-none"
                      />
                    </div>

                    <div className="space-y-1 lg:col-span-2">
                      <label
                        htmlFor="quota-low-water"
                        className="block text-[11px] font-medium text-arena-fg-secondary"
                      >
                        Low-Water
                      </label>
                      <input
                        id="quota-low-water"
                        type="number"
                        min={5}
                        max={10000}
                        value={lowWaterDraft}
                        onChange={(e) => setLowWaterDraft(e.target.value)}
                        className="arena-mono-axis w-full rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs tabular-nums text-arena-fg focus:border-arena-focus focus:outline-none"
                      />
                    </div>

                    <div className="lg:col-span-1">
                      <button
                        type="submit"
                        disabled={savingQuotaPrefs}
                        className="w-full cursor-pointer whitespace-nowrap rounded-[3px] border border-arena-fg bg-arena-fg px-3 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-50"
                      >
                        {savingQuotaPrefs ? "Saving…" : "Save"}
                      </button>
                    </div>
                  </div>

                  {quotaPrefsNotice && (
                    <p className="text-xs text-arena-open-fg">
                      {quotaPrefsNotice}
                    </p>
                  )}
                  {quotaPrefsError && (
                    <p role="alert" className="text-xs text-arena-private-fg">
                      {quotaPrefsError}
                    </p>
                  )}
                </form>
              </section>
            )}

            {/* Conflict Review Queue */}
            {status.conflicts.length > 0 && (
              <section className="rounded-[3px] border border-arena-private-border bg-arena-bg">
                <div className="flex items-center justify-between border-b border-arena-border px-5 py-3.5">
                  <div>
                    <h2 className="text-sm font-medium text-arena-fg">
                      Metadata Conflicts ({status.conflicts.length})
                    </h2>
                    <p className="mt-0.5 text-xs text-arena-fg-muted">
                      These blocks were edited both locally and on Are.na since
                      the last sync. Choose which copy to keep.
                    </p>
                  </div>
                </div>

                <div className="divide-y divide-arena-border">
                  {status.conflicts.map((item) => {
                    const busy = resolvingId === `conflict-${item.blockId}`;
                    return (
                      <div key={item.blockId} className="space-y-3 p-5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs">
                            <Link
                              href={`/block/${item.blockId}`}
                              className="font-medium text-arena-fg hover:underline"
                            >
                              {item.local.title || `Untitled ${item.type}`}
                            </Link>
                            <span className="arena-mono-axis text-arena-fg-muted">
                              {item.type}
                              {item.arenaBlockId
                                ? ` · Are.na #${item.arenaBlockId}`
                                : ""}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleResolveAction(
                                  { action: "keep_local", blockId: item.blockId },
                                  `conflict-${item.blockId}`
                                )
                              }
                              className="cursor-pointer rounded-[3px] border border-arena-fg bg-arena-fg px-3 py-1 text-xs font-medium text-arena-bg disabled:opacity-50"
                            >
                              Keep Local
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleResolveAction(
                                  {
                                    action: "accept_remote",
                                    blockId: item.blockId,
                                  },
                                  `conflict-${item.blockId}`
                                )
                              }
                              className="cursor-pointer rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1 text-xs font-medium text-arena-fg hover:border-arena-border-strong disabled:opacity-50"
                            >
                              Accept Remote
                            </button>
                          </div>
                        </div>

                        <div className="grid gap-3 md:grid-cols-2">
                          <div className="rounded-[3px] border border-arena-border bg-arena-surface p-3 text-xs">
                            <p className="arena-mono-axis text-[10px] uppercase tracking-wider text-arena-fg-subtle">
                              Local Version · updated{" "}
                              {formatRelativeTime(item.local.updatedAt)}
                            </p>
                            <p className="mt-1.5 font-medium text-arena-fg">
                              {item.local.title || "(untitled)"}
                            </p>
                            {item.local.descriptionMd && (
                              <p className="mt-1 line-clamp-3 text-arena-fg-secondary">
                                {item.local.descriptionMd}
                              </p>
                            )}
                            {item.local.contentMd && (
                              <p className="mt-1 line-clamp-3 text-arena-fg-muted">
                                {item.local.contentMd}
                              </p>
                            )}
                          </div>

                          <div className="rounded-[3px] border border-arena-border bg-arena-bg p-3 text-xs">
                            <p className="arena-mono-axis text-[10px] uppercase tracking-wider text-arena-fg-subtle">
                              Remote Are.na Version
                              {item.remote.remoteUpdatedAt
                                ? ` · updated ${formatRelativeTime(item.remote.remoteUpdatedAt)}`
                                : ""}
                            </p>
                            <p className="mt-1.5 font-medium text-arena-fg">
                              {item.remote.title || "(untitled)"}
                            </p>
                            {item.remote.descriptionMd && (
                              <p className="mt-1 line-clamp-3 text-arena-fg-secondary">
                                {item.remote.descriptionMd}
                              </p>
                            )}
                            {item.remote.contentMd && (
                              <p className="mt-1 line-clamp-3 text-arena-fg-muted">
                                {item.remote.contentMd}
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Channels Sync Matrix */}
            <section className="rounded-[3px] border border-arena-border bg-arena-bg">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-arena-border px-5 py-3.5">
                <div>
                  <h2 className="text-sm font-medium text-arena-fg">
                    Channels Sync Mode
                  </h2>
                  <p className="mt-0.5 text-xs text-arena-fg-muted">
                    Newly imported Are.na channels default to Pull Mirror until
                    you opt them into Bidirectional sync.
                  </p>
                </div>
                <span className="arena-mono-axis text-xs text-arena-fg-muted">
                  {status.channels.length} channels
                </span>
              </div>

              {status.channels.length === 0 ? (
                <p className="px-5 py-8 text-center text-xs text-arena-fg-muted">
                  No local channels yet. Create a channel or run Pull Sync to
                  import your Are.na account.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-arena-border bg-arena-surface text-[11px] font-medium text-arena-fg-muted">
                        <th className="px-4 py-2.5">Channel</th>
                        <th className="px-4 py-2.5 text-right">Blocks</th>
                        <th className="px-4 py-2.5 text-right">Archived</th>
                        <th className="px-4 py-2.5 text-right">Pending</th>
                        <th className="px-4 py-2.5">Last Synced</th>
                        <th className="px-4 py-2.5">Sync Mode</th>
                        <th className="px-4 py-2.5 text-center">
                          Protect Prune
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-arena-border">
                      {status.channels.map((ch) => {
                        const busy = updatingChannelId === ch.id;
                        return (
                          <tr
                            key={ch.id}
                            className="transition-colors hover:bg-arena-surface/50"
                          >
                            <td className="max-w-[260px] px-4 py-3">
                              <Link
                                href={`/${encodeURIComponent(ownerUsername)}/${encodeURIComponent(ch.slug)}`}
                                className="flex items-center gap-2 font-medium hover:underline"
                              >
                                <span className={VISIBILITY_TEXT[ch.visibility]}>
                                  <ArenaIcon
                                    name={VISIBILITY_ICON[ch.visibility]}
                                    size={11}
                                  />
                                </span>
                                <span
                                  className={cn(
                                    "truncate",
                                    VISIBILITY_TEXT[ch.visibility]
                                  )}
                                >
                                  {ch.title}
                                </span>
                              </Link>
                              {ch.arenaSlug && (
                                <p className="arena-mono-axis mt-0.5 truncate text-[11px] text-arena-fg-subtle">
                                  are.na/{ch.arenaSlug}
                                </p>
                              )}
                            </td>

                            <td className="arena-mono-axis px-4 py-3 text-right tabular-nums text-arena-fg-secondary">
                              {ch.blockCount}
                            </td>
                            <td className="arena-mono-axis px-4 py-3 text-right tabular-nums text-arena-fg-muted">
                              {ch.archivedCount ?? 0}
                            </td>
                            <td className="arena-mono-axis px-4 py-3 text-right tabular-nums text-arena-fg-muted">
                              {ch.pendingPushCount ?? 0}
                            </td>
                            <td className="arena-mono-axis whitespace-nowrap px-4 py-3 text-arena-fg-muted">
                              {formatRelativeTime(ch.lastSyncedAt)}
                            </td>
                            <td className="px-4 py-3">
                              <div
                                role="group"
                                aria-label={`Sync mode for ${ch.title}`}
                                className="inline-flex rounded-[3px] border border-arena-border bg-arena-surface p-0.5"
                              >
                                {SYNC_MODE_OPTIONS.map((opt) => {
                                  const active = ch.bridgeSyncMode === opt.value;
                                  return (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        void handleUpdateChannelSync(
                                          ch.slug,
                                          ch.id,
                                          { bridgeSyncMode: opt.value }
                                        )
                                      }
                                      className={cn(
                                        "cursor-pointer whitespace-nowrap rounded-[2px] px-2 py-1 text-[11px] font-medium transition-colors disabled:opacity-50",
                                        active
                                          ? "bg-arena-fg text-arena-bg"
                                          : "text-arena-fg-muted hover:text-arena-fg"
                                      )}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-center">
                              <input
                                type="checkbox"
                                checked={Boolean(ch.protectFromPrune)}
                                disabled={busy}
                                aria-label={`Protect ${ch.title} from future online prune`}
                                onChange={(e) =>
                                  void handleUpdateChannelSync(ch.slug, ch.id, {
                                    protectFromPrune: e.target.checked,
                                  })
                                }
                                className="h-3.5 w-3.5 cursor-pointer accent-black"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Archived Local-Only Vault */}
            <section className="rounded-[3px] border border-arena-border bg-arena-bg">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-arena-border px-5 py-3.5">
                <div className="flex items-start gap-2.5">
                  <Archive
                    className="mt-0.5 h-4 w-4 shrink-0 text-arena-fg-muted"
                    aria-hidden="true"
                  />
                  <div>
                    <h2 className="text-sm font-medium text-arena-fg">
                      Archived Local-Only Vault
                    </h2>
                    <p className="mt-0.5 text-xs text-arena-fg-muted">
                      Blocks removed or pruned on Are.na stay permanently
                      archived here and are never automatically re-uploaded
                      unless you explicitly click Restore to Are.na.
                    </p>
                  </div>
                </div>
                <span className="arena-mono-axis text-xs text-arena-fg-muted">
                  {status.archivedConnections.length} archived
                </span>
              </div>

              {status.archivedConnections.length === 0 ? (
                <p className="px-5 py-7 text-center text-xs text-arena-fg-muted">
                  No archived local-only items yet. When a previously synced
                  block disappears from Are.na, loc.al preserves it here
                  instead of deleting it.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-arena-border bg-arena-surface text-[11px] font-medium text-arena-fg-muted">
                        <th className="px-4 py-2.5">Block</th>
                        <th className="px-4 py-2.5">Channel</th>
                        <th className="px-4 py-2.5">Disk Verification</th>
                        <th className="px-4 py-2.5">Archived</th>
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-arena-border">
                      {status.archivedConnections.map((item) => {
                        const busy =
                          resolvingId === `restore-${item.connectionId}`;
                        const canRestore = !isReadOnly;
                        return (
                          <tr
                            key={item.connectionId}
                            className="transition-colors hover:bg-arena-surface/50"
                          >
                            <td className="max-w-[260px] px-4 py-3">
                              <Link
                                href={`/block/${item.blockId}`}
                                className="inline-flex items-center gap-1.5 font-medium text-arena-fg hover:underline"
                              >
                                <span className="truncate">
                                  {item.blockTitle ||
                                    `Untitled ${item.blockType}`}
                                </span>
                                <ExternalLink
                                  className="h-3 w-3 shrink-0 text-arena-fg-subtle"
                                  aria-hidden="true"
                                />
                              </Link>
                              <p className="arena-mono-axis mt-0.5 text-[11px] text-arena-fg-subtle">
                                {item.blockType}
                                {item.arenaBlockId
                                  ? ` · former Are.na #${item.arenaBlockId}`
                                  : ""}
                              </p>
                            </td>

                            <td className="px-4 py-3">
                              <Link
                                href={`/${encodeURIComponent(item.ownerUsername)}/${encodeURIComponent(item.channelSlug)}`}
                                className="text-arena-fg-secondary hover:text-arena-fg hover:underline"
                              >
                                {item.channelTitle}
                              </Link>
                            </td>

                            <td className="arena-mono-axis px-4 py-3 text-[11px] text-arena-fg-muted">
                              {item.localVerifiedSha256
                                ? `SHA-256 ${item.localVerifiedSha256.slice(0, 12)}…`
                                : "Metadata stored in PostgreSQL"}
                            </td>

                            <td className="arena-mono-axis whitespace-nowrap px-4 py-3 text-arena-fg-muted">
                              {formatRelativeTime(
                                item.onlinePrunedAt || item.connectedAt
                              )}
                            </td>

                            <td className="px-4 py-3 text-right">
                              <button
                                type="button"
                                disabled={!canRestore || busy}
                                title={
                                  isReadOnly
                                    ? "Requires a write-scoped Are.na token"
                                    : "Re-push this archived block to Are.na and shield it from future auto-pruning"
                                }
                                onClick={() =>
                                  void handleImmediateRestore(
                                    item.connectionId,
                                    `restore-${item.connectionId}`
                                  )
                                }
                                className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1 text-[11px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:cursor-not-allowed disabled:opacity-45"
                              >
                                <RotateCcw
                                  className="h-3 w-3"
                                  aria-hidden="true"
                                />
                                <span>
                                  {busy ? "Restoring..." : "Restore to Are.na"}
                                </span>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Prune Audit Log Table */}
            {quota && (
              <section className="rounded-[3px] border border-arena-border bg-arena-bg">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-arena-border px-5 py-3.5">
                  <div>
                    <h2 className="text-sm font-medium text-arena-fg">
                      Prune Audit Log
                    </h2>
                    <p className="mt-0.5 text-xs text-arena-fg-muted">
                      Immutable record of every online connection pruned after
                      passing all 4 archive-first safety gates.
                    </p>
                  </div>
                  <span className="arena-mono-axis text-xs tabular-nums text-arena-fg-muted">
                    {quota.auditLog.length} logged
                  </span>
                </div>

                {quota.auditLog.length === 0 ? (
                  <p className="px-5 py-7 text-center text-xs text-arena-fg-muted">
                    No online connections have been auto-pruned yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-arena-border bg-arena-surface text-[11px] font-medium text-arena-fg-muted">
                          <th className="px-4 py-2.5">Block</th>
                          <th className="px-4 py-2.5">Channel</th>
                          <th className="px-4 py-2.5">Verified SHA-256</th>
                          <th className="px-4 py-2.5 text-right">
                            Online Count
                          </th>
                          <th className="px-4 py-2.5">Pruned</th>
                          <th className="px-4 py-2.5 text-right">
                            Restore Status
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-arena-border">
                        {quota.auditLog.map((entry) => {
                          const busy =
                            entry.connectionId !== null &&
                            resolvingId === `audit-restore-${entry.id}`;
                          return (
                            <tr
                              key={entry.id}
                              className="transition-colors hover:bg-arena-surface/50"
                            >
                              <td className="max-w-[240px] px-4 py-2.5">
                                <Link
                                  href={`/block/${entry.blockId}`}
                                  className="block truncate font-medium text-arena-fg hover:underline"
                                >
                                  {entry.blockTitle ||
                                    `Untitled ${entry.blockType}`}
                                </Link>
                                <span className="arena-mono-axis text-[11px] text-arena-fg-subtle">
                                  {entry.blockType}
                                  {entry.arenaConnectionId
                                    ? ` · conn #${entry.arenaConnectionId}`
                                    : ""}
                                </span>
                              </td>

                              <td className="px-4 py-2.5">
                                <Link
                                  href={`/${encodeURIComponent(entry.ownerUsername)}/${encodeURIComponent(entry.channelSlug)}`}
                                  className="text-arena-fg-secondary hover:text-arena-fg hover:underline"
                                >
                                  {entry.channelTitle}
                                </Link>
                              </td>

                              <td className="arena-mono-axis px-4 py-2.5 text-[11px] text-arena-fg-muted">
                                {entry.verifiedSha256
                                  ? `${entry.verifiedSha256.slice(0, 12)}…`
                                  : "DB metadata"}
                              </td>

                              <td className="arena-mono-axis whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-arena-fg-secondary">
                                {entry.onlineCountBefore} →{" "}
                                {entry.onlineCountAfter}
                              </td>

                              <td className="arena-mono-axis whitespace-nowrap px-4 py-2.5 text-arena-fg-muted">
                                {formatRelativeTime(entry.prunedAt)}
                              </td>

                              <td className="px-4 py-2.5 text-right">
                                {entry.restoredAt ? (
                                  <span className="arena-mono-axis text-[11px] text-arena-open-fg">
                                    Restored{" "}
                                    {formatRelativeTime(entry.restoredAt)}
                                  </span>
                                ) : entry.connectionId ? (
                                  <button
                                    type="button"
                                    disabled={isReadOnly || busy}
                                    onClick={() =>
                                      void handleImmediateRestore(
                                        entry.connectionId!,
                                        `audit-restore-${entry.id}`
                                      )
                                    }
                                    className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1 text-[11px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface disabled:cursor-not-allowed disabled:opacity-45"
                                  >
                                    <RotateCcw
                                      className="h-3 w-3"
                                      aria-hidden="true"
                                    />
                                    <span>
                                      {busy
                                        ? "Restoring..."
                                        : "Restore to Are.na"}
                                    </span>
                                  </button>
                                ) : (
                                  <span className="text-[11px] text-arena-fg-subtle">
                                    Disconnected locally
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}

            {/* Sync Run History Ledger */}
            <section className="rounded-[3px] border border-arena-border bg-arena-bg">
              <div className="flex items-center justify-between border-b border-arena-border px-5 py-3.5">
                <h2 className="text-sm font-medium text-arena-fg">
                  Sync Run History
                </h2>
                <span className="arena-mono-axis text-xs text-arena-fg-muted">
                  {hasActiveRun
                    ? "Auto-refreshing every 3s"
                    : `Last ${status.runs.length} runs`}
                </span>
              </div>

              {status.runs.length === 0 ? (
                <p className="px-5 py-7 text-center text-xs text-arena-fg-muted">
                  No sync runs recorded yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-arena-border bg-arena-surface text-[11px] font-medium text-arena-fg-muted">
                        <th className="px-4 py-2.5">Direction</th>
                        <th className="px-4 py-2.5">Status</th>
                        <th className="px-4 py-2.5 text-right">Channels</th>
                        <th className="px-4 py-2.5 text-right">Pulled</th>
                        <th className="px-4 py-2.5 text-right">Pushed</th>
                        <th className="px-4 py-2.5 text-right">Media</th>
                        <th className="px-4 py-2.5">Started</th>
                        <th className="px-4 py-2.5">Duration</th>
                        <th className="px-4 py-2.5">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-arena-border">
                      {status.runs.map((run) => (
                        <tr key={run.id}>
                          <td className="px-4 py-2.5 font-medium capitalize text-arena-fg">
                            {run.direction}
                          </td>
                          <td
                            className={cn(
                              "arena-mono-axis px-4 py-2.5 capitalize",
                              run.status === "completed" && "text-arena-open-fg",
                              run.status === "failed" &&
                                "text-arena-private-fg",
                              (run.status === "queued" ||
                                run.status === "running") &&
                                "text-arena-fg"
                            )}
                          >
                            {run.status}
                          </td>
                          <td className="arena-mono-axis px-4 py-2.5 text-right tabular-nums text-arena-fg-secondary">
                            {run.channelsSynced}
                          </td>
                          <td className="arena-mono-axis px-4 py-2.5 text-right tabular-nums text-arena-fg-secondary">
                            {run.blocksPulled}
                          </td>
                          <td className="arena-mono-axis px-4 py-2.5 text-right tabular-nums text-arena-fg-secondary">
                            {run.blocksPushed}
                          </td>
                          <td className="arena-mono-axis px-4 py-2.5 text-right tabular-nums text-arena-fg-secondary">
                            {run.mediaArchived}
                          </td>
                          <td className="arena-mono-axis whitespace-nowrap px-4 py-2.5 text-arena-fg-muted">
                            {formatRelativeTime(run.startedAt)}
                          </td>
                          <td className="arena-mono-axis whitespace-nowrap px-4 py-2.5 text-arena-fg-muted">
                            {formatDuration(run.startedAt, run.finishedAt)}
                          </td>
                          <td className="max-w-[280px] truncate px-4 py-2.5 text-arena-fg-muted">
                            {run.errorSummary || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Discovery Feed & Ephemeral Cache Manager */}
            <DiscoveryCacheSettingsPanel />
          </div>
        ) : null}
      </main>

      {/* Dry-Run Preview & Confirmed Manual Prune Modal */}
      {dryRunOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Dry-run auto-prune preview"
          className="arena-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !pruneRunning) {
              setDryRunOpen(false);
            }
          }}
        >
          <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg shadow-[var(--arena-shadow-1)]">
            <div className="flex items-center justify-between gap-4 border-b border-arena-border px-5 py-3.5">
              <div>
                <h2 className="text-sm font-medium text-arena-fg">
                  Dry-Run Preview — Oldest Online Connections to Prune
                </h2>
                <p className="mt-0.5 text-xs text-arena-fg-muted">
                  No changes have been made to Are.na yet. Local blocks and{" "}
                  <code className="arena-mono-axis">/data/media</code> files are
                  never deleted.
                </p>
              </div>
              <button
                type="button"
                disabled={pruneRunning}
                onClick={() => setDryRunOpen(false)}
                aria-label="Close dry-run preview"
                className="cursor-pointer rounded-[3px] p-1 text-arena-fg-muted hover:bg-arena-surface hover:text-arena-fg disabled:opacity-50"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              {dryRunLoading ? (
                <p className="py-8 text-center text-xs text-arena-fg-muted">
                  Checking online quota and verifying live disk SHA-256 hashes…
                </p>
              ) : dryRunError ? (
                <div
                  role="alert"
                  className="rounded-[3px] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg"
                >
                  {dryRunError}
                </div>
              ) : dryRunData ? (
                <>
                  <div className="grid grid-cols-2 divide-x divide-y divide-arena-border rounded-[3px] border border-arena-border bg-arena-surface sm:grid-cols-4 sm:divide-y-0">
                    <div className="px-3.5 py-2.5">
                      <p className="text-[11px] text-arena-fg-muted">
                        Active Online
                      </p>
                      <p className="arena-mono-axis mt-0.5 text-base font-medium tabular-nums text-arena-fg">
                        {dryRunData.effectiveOnlineCount} /{" "}
                        {dryRunData.onlineBlockCap}
                      </p>
                    </div>
                    <div className="px-3.5 py-2.5">
                      <p className="text-[11px] text-arena-fg-muted">
                        Projected After
                      </p>
                      <p className="arena-mono-axis mt-0.5 text-base font-medium tabular-nums text-arena-fg">
                        {dryRunData.projectedCountAfterPrune}
                      </p>
                    </div>
                    <div className="px-3.5 py-2.5">
                      <p className="text-[11px] text-arena-fg-muted">
                        Ready to Prune
                      </p>
                      <p className="arena-mono-axis mt-0.5 text-base font-medium tabular-nums text-arena-fg">
                        {dryRunData.eligibleToPrune.length}
                      </p>
                    </div>
                    <div className="px-3.5 py-2.5">
                      <p className="text-[11px] text-arena-fg-muted">
                        Shielded / Skipped
                      </p>
                      <p className="arena-mono-axis mt-0.5 text-base font-medium tabular-nums text-arena-fg-secondary">
                        {dryRunData.skippedCandidates.length}
                      </p>
                    </div>
                  </div>

                  {dryRunData.blockedReason && (
                    <div className="rounded-[3px] border border-arena-border bg-arena-surface px-4 py-3 text-xs text-arena-fg-secondary">
                      {dryRunData.blockedReason}
                    </div>
                  )}

                  {dryRunData.eligibleToPrune.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-medium text-arena-fg">
                        Eligible Oldest Connections (
                        {dryRunData.eligibleToPrune.length})
                      </h3>
                      <div className="overflow-x-auto rounded-[3px] border border-arena-border">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-arena-border bg-arena-surface text-[11px] font-medium text-arena-fg-muted">
                              <th className="px-3 py-2">Block</th>
                              <th className="px-3 py-2">Channel</th>
                              <th className="px-3 py-2">Connected</th>
                              <th className="px-3 py-2">Local Verification</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-arena-border">
                            {dryRunData.eligibleToPrune.map((item) => (
                              <tr key={item.connectionId}>
                                <td className="max-w-[200px] px-3 py-2">
                                  <span className="block truncate font-medium text-arena-fg">
                                    {item.blockTitle ||
                                      `Untitled ${item.blockType}`}
                                  </span>
                                  <span className="arena-mono-axis text-[11px] text-arena-fg-subtle">
                                    {item.blockType}
                                  </span>
                                </td>
                                <td className="px-3 py-2 text-arena-fg-secondary">
                                  {item.channelTitle}
                                </td>
                                <td className="arena-mono-axis whitespace-nowrap px-3 py-2 text-arena-fg-muted">
                                  {new Date(
                                    item.connectedAt
                                  ).toLocaleDateString()}
                                </td>
                                <td className="arena-mono-axis px-3 py-2 text-[11px] text-arena-open-fg">
                                  {item.verifiedSha256
                                    ? `SHA-256 ${item.verifiedSha256.slice(0, 10)}…`
                                    : "PostgreSQL snapshot verified"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {dryRunData.skippedCandidates.length > 0 && (
                    <div className="space-y-2">
                      <h3 className="text-xs font-medium text-arena-fg-secondary">
                        Protected or Skipped Candidates (
                        {dryRunData.skippedCandidates.length})
                      </h3>
                      <ul className="divide-y divide-arena-border rounded-[3px] border border-arena-border text-xs">
                        {dryRunData.skippedCandidates.slice(0, 12).map((item) => (
                          <li
                            key={item.connectionId}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                          >
                            <div className="min-w-0">
                              <span className="font-medium text-arena-fg">
                                {item.blockTitle || `Untitled ${item.blockType}`}
                              </span>
                              <span className="text-arena-fg-muted">
                                {" "}
                                in {item.channelTitle}
                              </span>
                            </div>
                            <span className="text-[11px] text-arena-fg-muted">
                              {item.skipMessage}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-arena-border bg-arena-surface px-5 py-3">
              <span className="text-[11px] text-arena-fg-muted">
                Safety gate re-verifies SHA-256 hashes immediately before every
                remote delete.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={pruneRunning}
                  onClick={() => setDryRunOpen(false)}
                  className="cursor-pointer rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary hover:text-arena-fg disabled:opacity-50"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={
                    dryRunLoading ||
                    pruneRunning ||
                    !dryRunData?.canExecute
                  }
                  onClick={() => void handleConfirmManualPrune()}
                  className="cursor-pointer whitespace-nowrap rounded-[3px] border border-arena-fg bg-arena-fg px-3.5 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {pruneRunning
                    ? "Pruning online connections…"
                    : `Confirm & Prune ${dryRunData?.eligibleToPrune.length ?? 0} Online Connections`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ArenaConnectModal
        open={connectModalOpen}
        onClose={() => setConnectModalOpen(false)}
        onSynced={() => {
          void fetchStatus();
        }}
      />
    </div>
  );
}
