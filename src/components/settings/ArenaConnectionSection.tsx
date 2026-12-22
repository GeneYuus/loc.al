"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  ChevronDown,
  ChevronUp,
  KeyRound,
  RefreshCw,
  Unlink,
  Wrench,
} from "lucide-react";
import { ArenaIcon } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { formatRelativeTime } from "@/components/settings/settings-types";
import { safeReadJson } from "@/lib/route-cache";
import type { SyncRunDirection, SyncStatusResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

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

  const handleTriggerSync = async (direction: SyncRunDirection) => {
    setTriggerBusy(direction);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/sync/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction, forceFull }),
      });
      const data = await safeReadJson<{
        run?: { id: string };
        error?: string;
      }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to trigger sync.");
        return;
      }
      setNotice(
        direction === "bidirectional"
          ? "Full sync queued."
          : direction === "pull"
            ? "Pull sync queued."
            : "Push sync queued."
      );
      await onRefreshStatus(true);
    } catch {
      setError("Network error while triggering sync.");
    } finally {
      setTriggerBusy(null);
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
                      disabled={repairBusy}
                      onClick={() => void handleRepairOwnership()}
                      className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
                    >
                      <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {repairBusy ? "Repairing…" : "Repair attribution"}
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
