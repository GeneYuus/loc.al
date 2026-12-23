"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { ArrowRight, Check, ExternalLink, RefreshCw, Unlink, X } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import {
  useDismissFloatingLayersOnOpen,
  useIsClient,
} from "@/hooks/use-floating-layer";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import { backdropVariants, glassModalVariants } from "@/lib/motion";
import { invalidateRouteCache } from "@/lib/route-cache";
import type {
  ArenaConnectionSummary,
  SyncRunSummary,
  SyncStatusResponse,
} from "@/lib/types";
import { emitVaultMutation } from "@/lib/vault-events";

export interface ArenaConnectModalProps {
  open: boolean;
  onClose: () => void;
  onSynced?: () => void;
}

export function ArenaConnectModal({
  open,
  onClose,
  onSynced,
}: ArenaConnectModalProps) {
  const { arenaConnection, refreshAuth } = useAuth();
  const [token, setToken] = useState("");
  const [phase, setPhase] = useState<"idle" | "verifying" | "syncing" | "disconnecting">("idle");
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [syncSocialGraph, setSyncSocialGraph] = useState(true);
  const dialogRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const isClient = useIsClient();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isBusy = phase !== "idle";
  const handleClose = useCallback(() => {
    if (!isBusy) onClose();
  }, [isBusy, onClose]);

  useDismissFloatingLayersOnOpen(open);

  useModalAccessibility({
    containerRef: dialogRef,
    open,
    onClose: handleClose,
  });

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
        const statusData = (await statusRes.json().catch(() => null)) as
          | SyncStatusResponse
          | null;
        const matched = statusData?.runs?.find((r) => r.id === runId);
        if (!matched) continue;
        latestRun = matched;
        if (matched.status === "running") {
          setStatusMessage("Syncing channels from Are.na…");
        }
        if (matched.status === "completed" || matched.status === "failed") {
          return { run: matched, timedOut: false };
        }
      } catch {
        // Keep polling on transient network hiccups until deadline
      }
    }

    return { run: latestRun, timedOut: true };
  };

  const runLivePullSync = async (): Promise<boolean> => {
    setPhase("syncing");
    setError(null);
    setStatusMessage("Syncing recent Are.na channels and feed...");
    try {
      const syncRes = await fetch("/api/sync/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: "pull", bypassCache: true }),
      });
      const syncData = (await syncRes.json().catch(() => null)) as {
        notice?: string;
        run?: SyncRunSummary | null;
        error?: string;
      } | null;

      if (!syncRes.ok) {
        setError(syncData?.error ?? "Connected, but sync could not complete.");
        setStatusMessage(null);
        return false;
      }

      let finalRun: SyncRunSummary | null = syncData?.run ?? null;
      let timedOut = false;

      if (
        finalRun &&
        (syncRes.status === 202 ||
          finalRun.status === "queued" ||
          finalRun.status === "running")
      ) {
        setStatusMessage("Syncing channels from Are.na…");
        const waited = await waitForSyncRunCompletion(finalRun.id, finalRun);
        if (!mountedRef.current) return false;
        finalRun = waited.run;
        timedOut = waited.timedOut;
      }

      if (finalRun?.status === "failed") {
        setError(
          finalRun.errorSummary ?? "Sync failed while fetching from Are.na."
        );
        setStatusMessage(null);
        return false;
      }

      let summaryText = timedOut
        ? "Sync is still running in the background. New blocks will appear shortly."
        : finalRun && finalRun.status === "completed"
          ? `Synced ${finalRun.channelsSynced} channels · ${finalRun.blocksPulled} blocks.`
          : (syncData?.notice ?? "Sync completed.");

      if (syncSocialGraph && !timedOut) {
        setStatusMessage("Syncing Following & Followers...");
        try {
          const socialRes = await fetch("/api/arena/following", {
            method: "POST",
          });
          const socialData = (await socialRes.json().catch(() => null)) as {
            followingCount?: number;
            followersCount?: number;
          } | null;
          if (socialRes.ok && socialData) {
            summaryText = `${summaryText} ${socialData.followingCount ?? 0} following · ${socialData.followersCount ?? 0} followers.`;
          }
        } catch {
          // Non-fatal: channel sync still succeeded
        }
      }

      if (!mountedRef.current) return false;

      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/blocks");
      invalidateRouteCache("/api/sync");
      emitVaultMutation({ kind: "sync-completed" });

      setStatusMessage(summaryText);
      await refreshAuth();
      onSynced?.();
      return true;
    } catch {
      if (mountedRef.current) {
        setError("Network error while syncing from Are.na.");
        setStatusMessage(null);
      }
      return false;
    } finally {
      if (mountedRef.current) {
        setPhase("idle");
      }
    }
  };

  const handleConnectAndSync = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = token.trim();
    if (trimmed.length < 10 || isBusy) {
      setError("Paste a valid Are.na Personal Access Token.");
      return;
    }

    setPhase("verifying");
    setError(null);
    setWarning(null);
    setStatusMessage("Verifying token with Are.na...");

    try {
      const res = await fetch("/api/auth/arena/pat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: trimmed }),
      });
      const data = (await res.json().catch(() => null)) as {
        arenaConnection?: ArenaConnectionSummary;
        warning?: string | null;
        error?: string;
      } | null;

      if (!res.ok || !data?.arenaConnection) {
        setError(data?.error ?? "Are.na rejected this token.");
        setStatusMessage(null);
        setPhase("idle");
        return;
      }

      setToken("");
      if (data.warning) {
        setWarning(data.warning);
      }
      await refreshAuth();
      await runLivePullSync();
    } catch {
      setError("Unable to reach Are.na right now.");
      setStatusMessage(null);
      setPhase("idle");
    }
  };

  const handleDisconnect = async () => {
    if (isBusy) return;
    setPhase("disconnecting");
    setError(null);
    setWarning(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/auth/arena", { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(data?.error ?? "Unable to disconnect token.");
        return;
      }
      await refreshAuth();
      setStatusMessage("Disconnected Are.na token.");
      onSynced?.();
    } catch {
      setError("Network error while disconnecting.");
    } finally {
      setPhase("idle");
    }
  };

  if (!isClient) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="arena-connect-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="arena-connect-modal-title"
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="arena-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isBusy) onClose();
          }}
        >
          <LiquidGlassSurface
            ref={dialogRef}
            variant="modal"
            specularSheen
            variants={glassModalVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl text-arena-fg"
          >
        <div className="flex items-center justify-between gap-4 border-b border-[var(--arena-glass-border)] px-5 py-4">
          <h2
            id="arena-connect-modal-title"
            className="text-sm font-medium text-arena-fg"
          >
            Are.na Connection
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            aria-label="Close"
            className="cursor-pointer p-1 text-arena-fg-muted hover:text-arena-fg disabled:opacity-40"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {arenaConnection?.connected ? (
            <div className="space-y-4">
              <div className="space-y-1">
                <p className="text-sm font-medium text-arena-fg">
                  @{arenaConnection.arenaUsername}
                </p>
                <p className="text-xs text-arena-fg-muted">
                  {[
                    arenaConnection.scope === "write" ? "Read & write" : "Read-only",
                    arenaConnection.arenaTier,
                    "Encrypted server-side",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-arena-fg-secondary">
                <input
                  type="checkbox"
                  checked={syncSocialGraph}
                  onChange={(e) => setSyncSocialGraph(e.target.checked)}
                  disabled={isBusy}
                  className="h-3.5 w-3.5 cursor-pointer accent-[var(--arena-fg)]"
                />
                <span>Sync following &amp; followers (people only, channels on demand)</span>
              </label>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void runLivePullSync()}
                  className="inline-flex cursor-pointer items-center gap-1.5 border border-arena-fg bg-arena-fg px-3.5 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${phase === "syncing" ? "animate-spin motion-reduce:animate-none" : ""}`}
                    aria-hidden="true"
                  />
                  <span>{phase === "syncing" ? "Syncing..." : "Sync now"}</span>
                </button>

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleDisconnect()}
                  className="inline-flex cursor-pointer items-center gap-1.5 border border-arena-border px-3 py-2 text-xs text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-private-fg disabled:opacity-50"
                >
                  <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Disconnect</span>
                </button>

                <Link
                  href="/settings#autopilot"
                  onClick={onClose}
                  className="ml-auto inline-flex items-center gap-1 text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                >
                  <span>Manage sync</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleConnectAndSync} className="space-y-4">
              <p className="text-xs leading-relaxed text-arena-fg-secondary">
                Paste an Are.na Personal Access Token to pull your recent channels
                and enable live Are.na feeds. Tokens are encrypted in memory on the
                server and never saved to browser storage.
              </p>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="arena-connect-pat-input"
                    className="text-xs font-medium text-arena-fg-secondary"
                  >
                    Personal Access Token
                  </label>
                  <a
                    href="https://www.are.na/settings/personal-access-tokens"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] text-arena-fg-muted hover:text-arena-fg hover:underline"
                  >
                    <span>Generate on Are.na</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
                <input
                  id="arena-connect-pat-input"
                  type="password"
                  autoComplete="off"
                  autoFocus
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="Paste your Are.na token..."
                  className="w-full border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-arena-fg-secondary">
                <input
                  type="checkbox"
                  checked={syncSocialGraph}
                  onChange={(e) => setSyncSocialGraph(e.target.checked)}
                  disabled={isBusy}
                  className="h-3.5 w-3.5 cursor-pointer accent-[var(--arena-fg)]"
                />
                <span>Sync following &amp; followers (people only, channels on demand)</span>
              </label>

              <div className="flex items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isBusy}
                  className="cursor-pointer text-xs text-arena-fg-muted hover:text-arena-fg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isBusy || token.trim().length < 10}
                  className="inline-flex cursor-pointer items-center gap-1.5 border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span>
                    {phase === "verifying"
                      ? "Verifying..."
                      : phase === "syncing"
                        ? "Syncing..."
                        : "Connect & Sync"}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </form>
          )}

          {statusMessage && (
            <p className="flex items-start gap-2 border-t border-arena-border pt-3 text-xs text-arena-open-fg">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{statusMessage}</span>
            </p>
          )}

          {warning && (
            <p className="border-t border-arena-border pt-3 text-xs text-arena-fg-secondary">
              {warning}
            </p>
          )}

          {error && (
            <p role="alert" className="border-t border-arena-border pt-3 text-xs text-arena-private-fg">
              {error}
            </p>
          )}
        </div>
          </LiquidGlassSurface>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
