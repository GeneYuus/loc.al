"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ChevronDown,
  ChevronUp,
  Database,
  KeyRound,
  RefreshCw,
  Unlink,
  Wrench,
} from "lucide-react";
import { ArenaIcon } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { formatRelativeTime } from "@/components/settings/settings-types";
import { invalidateRouteCache, safeReadJson } from "@/lib/route-cache";
import type {
  SyncRunDirection,
  SyncRunSummary,
  SyncStatusResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { emitVaultMutation } from "@/lib/vault-events";

export interface ArenaConnectionSectionProps {
  status: SyncStatusResponse | null;
  statusLoaded: boolean;
  onRefreshStatus: (force?: boolean) => Promise<void>;
}

export function ArenaConnectionSection({
  status,
  statusLoaded,
  onRefreshStatus,
}: ArenaConnectionSectionProps) {
  const { authenticated, arenaConnection, promptSignIn, refreshAuth } = useAuth();

  const [triggerBusy, setTriggerBusy] = useState<SyncRunDirection | null>(null);
  const [forceFull, setForceFull] = useState(false);
  const [showAdvancedSync, setShowAdvancedSync] = useState(false);
  const [repairBusy, setRepairBusy] = useState(false);
  const [backfillBusy, setBackfillBusy] = useState(false);

  const [manageTokenOpen, setManageTokenOpen] = useState(false);
  const [patInput, setPatInput] = useState("");
  const [patPhase, setPatPhase] = useState<"idle" | "verifying" | "disconnecting">(
    "idle"
  );
  const [patError, setPatError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isConnected = Boolean(status?.connected ?? arenaConnection?.connected);
  const isReadOnly = Boolean(
    status ? !status.writeEnabled : arenaConnection?.scope === "read"
  );
  const arenaHandle =
    status?.credential?.arenaUsername ?? arenaConnection?.arenaUsername ?? null;
  const authMethod =
    status?.credential?.authMethod ?? arenaConnection?.authMethod ?? null;
  const scopeLabel =
    status?.credential?.scope ??
    arenaConnection?.scope ??
    (isReadOnly ? "read" : "write");
  const lastSyncTimestamp =
    status?.runs?.[0]?.finishedAt ??
    status?.runs?.[0]?.startedAt ??
    status?.autopilot?.lastAutoSyncAt ??
    null;

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const waitForSyncRunCompletion = async (
    runId: string,
    initialRun: SyncRunSummary
  ): Promise<{ run: SyncRunSummary | null; timedOut: boolean }> => {
    const deadline = Date.now() + 60_000;
    let latestRun: SyncRunSummary = initialRun;

    while (mountedRef.current && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 1_200));
      if (!mountedRef.current) return { run: latestRun, timedOut: false };

      try {
        const statusRes = await fetch("/api/sync/status", { cache: "no-store" });
        if (!statusRes.ok) continue;
        const statusData = await safeReadJson<SyncStatusResponse>(statusRes);
        const matched = statusData.runs?.find((r) => r.id === runId);
        if (!matched) continue;
        latestRun = matched;
        if (matched.status === "running") {
          setNotice("Syncing live from Are.na…");
        }
        if (matched.status === "completed" || matched.status === "failed") {
          return { run: matched, timedOut: false };
        }
      } catch {
        // Continue polling until deadline on transient network errors
      }
    }

    return { run: latestRun, timedOut: true };
  };

  const handleTriggerSync = async (direction: SyncRunDirection) => {
    setTriggerBusy(direction);
    setError(null);
    setNotice("Syncing from Are.na…");
    try {
      const res = await fetch("/api/sync/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction, forceFull, bypassCache: true }),
      });
      const data = await safeReadJson<{
        run?: SyncRunSummary | null;
        notice?: string | null;
        error?: string;
      }>(res);
      if (!res.ok) {
        setNotice(null);
        setError(data?.error ?? "Unable to trigger sync.");
        return;
      }

      let finalRun: SyncRunSummary | null = data.run ?? null;
      let timedOut = false;

      if (
        finalRun &&
        (res.status === 202 ||
          finalRun.status === "queued" ||
          finalRun.status === "running")
      ) {
        setNotice(
          direction === "bidirectional"
            ? "Syncing channels and blocks from Are.na…"
            : direction === "pull"
              ? "Pulling fresh changes from Are.na…"
              : "Pushing local changes to Are.na…"
        );
        const waited = await waitForSyncRunCompletion(finalRun.id, finalRun);
        if (!mountedRef.current) return;
        finalRun = waited.run;
        timedOut = waited.timedOut;
      }

      if (finalRun?.status === "failed") {
        setNotice(null);
        setError(
          finalRun.errorSummary ?? "Sync failed while talking to Are.na."
        );
        await onRefreshStatus(true);
        return;
      }

      if (timedOut) {
        setNotice(
          "Sync is still running in the background. New blocks will appear once it finishes."
        );
      } else if (finalRun && finalRun.status === "completed") {
        const parts = [`${finalRun.channelsSynced} channels`];
        if (finalRun.blocksPulled > 0 || direction !== "push") {
          parts.push(`${finalRun.blocksPulled} pulled`);
        }
        if (finalRun.blocksPushed > 0 || direction === "push") {
          parts.push(`${finalRun.blocksPushed} pushed`);
        }
        setNotice(`Synced ${parts.join(" · ")}.`);
      } else {
        setNotice(
          data.notice ??
            (direction === "bidirectional"
              ? "Full sync completed."
              : direction === "pull"
                ? "Pull sync completed."
                : "Push sync completed.")
        );
      }

      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/blocks");
      invalidateRouteCache("/api/sync");
      emitVaultMutation({ kind: "sync-completed" });

      await onRefreshStatus(true);
    } catch {
      if (mountedRef.current) {
        setNotice(null);
        setError("Network error while triggering sync.");
      }
    } finally {
      if (mountedRef.current) {
        setTriggerBusy(null);
      }
    }
  };

  const handleRepairOwnership = async () => {
    setRepairBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sync/repair-ownership", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await safeReadJson<{
        channelsRepaired?: number;
        blocksRepaired?: number;
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to repair ownership attribution.");
        return;
      }
      setNotice(
        `Attribution repaired (${data?.channelsRepaired ?? 0} channels, ${data?.blocksRepaired ?? 0} blocks).`
      );
      await onRefreshStatus(true);
    } catch {
      setError("Network error while repairing ownership.");
    } finally {
      setRepairBusy(false);
    }
  };

  const handleBackfillMediaAndCaches = async () => {
    setBackfillBusy(true);
    setError(null);
    setNotice("Backfilling local media previews and clearing stale caches…");
    try {
      const res = await fetch("/api/sync/backfill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await safeReadJson<{
        blocksLqipBackfilled?: number;
        discoveryLqipBackfilled?: number;
        blocksDeterministicallyRepaired?: number;
        redisKeysDeleted?: number;
        httpCachePurged?: boolean;
        error?: string;
      }>(res);
      if (!res.ok) {
        setNotice(null);
        setError(data?.error ?? "Unable to backfill media and caches.");
        return;
      }

      const previewsTotal =
        (data?.blocksLqipBackfilled ?? 0) + (data?.discoveryLqipBackfilled ?? 0);
      const blocksRepaired = data?.blocksDeterministicallyRepaired ?? 0;
      const summaryParts = [
        `${previewsTotal} ${previewsTotal === 1 ? "preview" : "previews"} backfilled`,
        `${blocksRepaired} ${blocksRepaired === 1 ? "block" : "blocks"} repaired`,
        data?.httpCachePurged ? "caches cleared" : "caches verified",
      ];
      setNotice(`Vault maintenance complete (${summaryParts.join(" · ")}).`);

      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/blocks");
      invalidateRouteCache("/api/sync");
      emitVaultMutation({ kind: "sync-completed" });

      await onRefreshStatus(true);
    } catch {
      setNotice(null);
      setError("Network error while backfilling media and caches.");
    } finally {
      setBackfillBusy(false);
    }
  };

  const handleSavePat = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = patInput.trim();
    if (!trimmed) {
      setPatError("Paste your Are.na Personal Access Token.");
      return;
    }
    setPatPhase("verifying");
    setPatError(null);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/auth/arena/pat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: trimmed }),
      });
      const data = await safeReadJson<{
        arenaUsername?: string | null;
        error?: string;
      }>(res);
      if (!res.ok) {
        setPatError(data?.error ?? "Token verification failed.");
        return;
      }
      setPatInput("");
      setManageTokenOpen(false);
      setNotice(
        data?.arenaUsername
          ? `Connected Are.na account @${data.arenaUsername}.`
          : "Are.na Personal Access Token verified and saved."
      );
      await Promise.all([refreshAuth(), onRefreshStatus(true)]);
    } catch {
      setPatError("Network error while verifying Are.na token.");
    } finally {
      setPatPhase("idle");
    }
  };

  const handleDisconnect = async () => {
    setPatPhase("disconnecting");
    setPatError(null);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/auth/arena", { method: "DELETE" });
      const data = await safeReadJson<{ error?: string }>(res);
      if (!res.ok) {
        setPatError(data?.error ?? "Unable to disconnect Are.na account.");
        return;
      }
      setManageTokenOpen(false);
      setNotice("Disconnected Are.na account. Local vault files remain untouched.");
      await Promise.all([refreshAuth(), onRefreshStatus(true)]);
    } catch {
      setPatError("Network error while disconnecting.");
    } finally {
      setPatPhase("idle");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ArenaIcon name="ArenaLogo" size={14} />
          <h2 className="arena-settings-heading">Are.na Account &amp; Token</h2>
        </div>
        {isConnected && lastSyncTimestamp && (
          <span className="arena-mono-axis text-xs text-arena-fg-muted">
            Last sync {formatRelativeTime(lastSyncTimestamp)}
          </span>
        )}
      </div>

      {!authenticated ? (
        <div className="arena-settings-card flex-col items-start sm:flex-row sm:items-center">
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-medium text-arena-fg">
              Sign in to connect Are.na
            </p>
            <p className="text-xs text-arena-fg-muted">
              Credentials are encrypted at rest on the server and never exposed to the browser.
            </p>
          </div>
          <button
            type="button"
            onClick={() => promptSignIn()}
            className="arena-settings-btn border border-arena-fg bg-arena-fg text-arena-bg"
          >
            Sign in
          </button>
        </div>
      ) : (
        <>
          <div className="arena-settings-card flex-col items-stretch justify-start gap-4">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className="arena-mono-axis truncate text-sm font-medium text-arena-fg">
                  {isConnected && arenaHandle
                    ? `@${arenaHandle}`
                    : statusLoaded
                      ? "Not connected"
                      : "Checking connection…"}
                </span>
                {isConnected && (
                  <span className="arena-mono-axis text-xs text-arena-fg-muted">
                    {authMethod === "pat" ? "PAT" : "OAuth"} · {scopeLabel} · encrypted
                  </span>
                )}
              </div>
              {isConnected && isReadOnly && (
                <p className="text-xs text-arena-fg-muted">
                  Read-only scope active. Write pushes and online pruning require a write-scoped token.
                </p>
              )}
              {!isConnected && statusLoaded && (
                <p className="text-xs text-arena-fg-muted">
                  Add a Personal Access Token or run Account Setup to enable bidirectional sync.
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-arena-border pt-3">
              {isConnected && (
                <button
                  type="button"
                  disabled={triggerBusy !== null}
                  onClick={() =>
                    void handleTriggerSync(isReadOnly ? "pull" : "bidirectional")
                  }
                  className="arena-settings-btn whitespace-nowrap border border-arena-fg bg-arena-fg text-arena-bg"
                >
                  <RefreshCw
                    className={cn(
                      "h-3.5 w-3.5 shrink-0",
                      triggerBusy !== null && "animate-spin motion-reduce:animate-none"
                    )}
                    aria-hidden="true"
                  />
                  <span>{triggerBusy ? "Syncing…" : "Sync Now"}</span>
                </button>
              )}
              <Link
                href="/groups"
                className="arena-settings-btn whitespace-nowrap border border-arena-border bg-arena-bg text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
              >
                <ArenaIcon name="Team" size={13} />
                <span>Are.na Groups</span>
              </Link>
              <button
                type="button"
                aria-expanded={manageTokenOpen}
                onClick={() => {
                  setManageTokenOpen((prev) => !prev);
                  setPatError(null);
                }}
                className="arena-settings-btn whitespace-nowrap border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
              >
                <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{isConnected ? "Manage token" : "Connect token"}</span>
              </button>
            </div>
          </div>

          {/* Collapsible Sync Options */}
          {isConnected && (
            <div className="space-y-3">
              <button
                type="button"
                aria-expanded={showAdvancedSync}
                onClick={() => setShowAdvancedSync((prev) => !prev)}
                className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-arena-fg-muted hover:text-arena-fg"
              >
                {showAdvancedSync ? (
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Sync options</span>
              </button>

              {showAdvancedSync && (
                <div className="space-y-4 border-t border-arena-border pt-4">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-arena-fg">
                    <input
                      type="checkbox"
                      checked={forceFull}
                      onChange={(e) => setForceFull(e.target.checked)}
                      className="h-3.5 w-3.5 accent-current"
                    />
                    <span>Force full re-scan (ignore ETag &amp; cursor cache)</span>
                  </label>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={triggerBusy !== null}
                      onClick={() => void handleTriggerSync("pull")}
                      className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
                    >
                      Pull only
                    </button>
                    <button
                      type="button"
                      disabled={triggerBusy !== null || isReadOnly}
                      onClick={() => void handleTriggerSync("push")}
                      className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
                    >
                      Push only
                    </button>
                    <button
                      type="button"
                      disabled={repairBusy || backfillBusy}
                      onClick={() => void handleRepairOwnership()}
                      className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
                    >
                      <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {repairBusy ? "Repairing…" : "Repair attribution"}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={backfillBusy || repairBusy}
                      onClick={() => void handleBackfillMediaAndCaches()}
                      className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
                    >
                      <Database className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {backfillBusy ? "Backfilling…" : "Backfill media & caches"}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Inline Manage Token / Disconnect Disclosure */}
          {manageTokenOpen && (
            <form
              onSubmit={handleSavePat}
              className="space-y-4 border-t border-arena-border pt-4"
            >
              <div className="space-y-2">
                <label
                  htmlFor="settings-arena-pat"
                  className="arena-settings-label"
                >
                  Are.na Personal Access Token
                </label>
                <input
                  id="settings-arena-pat"
                  type="password"
                  autoComplete="off"
                  value={patInput}
                  onChange={(e) => setPatInput(e.target.value)}
                  placeholder="Paste Are.na v3 token (stored AES-256-GCM encrypted)"
                  className="arena-settings-input arena-mono-axis"
                />
                <p className="text-[11px] text-arena-fg-muted">
                  Generate a token at{" "}
                  <a
                    href="https://www.are.na/settings/personal-access-tokens"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline hover:text-arena-fg"
                  >
                    are.na/settings/personal-access-tokens
                  </a>{" "}
                  or configure OAuth in{" "}
                  <Link href="/setup" className="underline hover:text-arena-fg">
                    Account Setup
                  </Link>
                  .
                </p>
              </div>

              {patError && (
                <p role="alert" className="text-xs text-arena-private-fg">
                  {patError}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  {isConnected && (
                    <button
                      type="button"
                      disabled={patPhase !== "idle"}
                      onClick={() => void handleDisconnect()}
                      className="arena-settings-btn border border-arena-private-border bg-arena-bg text-arena-private-fg hover:bg-arena-private-bg"
                    >
                      <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {patPhase === "disconnecting"
                          ? "Disconnecting…"
                          : "Disconnect"}
                      </span>
                    </button>
                  )}
                </div>

                <div className="arena-settings-actions">
                  <button
                    type="button"
                    disabled={patPhase !== "idle"}
                    onClick={() => {
                      setManageTokenOpen(false);
                      setPatInput("");
                      setPatError(null);
                    }}
                    className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg-secondary hover:text-arena-fg"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={patPhase !== "idle"}
                    className="arena-settings-btn border border-arena-fg bg-arena-fg text-arena-bg"
                  >
                    {patPhase === "verifying" ? "Verifying…" : "Verify & Save"}
                  </button>
                </div>
              </div>
            </form>
          )}

          {notice && <p className="text-xs text-arena-open-fg">{notice}</p>}
          {error && (
            <p role="alert" className="text-xs text-arena-private-fg">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
