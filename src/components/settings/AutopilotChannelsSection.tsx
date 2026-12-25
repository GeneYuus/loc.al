"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import {
  formatDuration,
  formatRelativeTime,
  formatUpcomingTime,
} from "@/components/settings/settings-types";
import {
  AUTOPILOT_INTERVAL_OPTIONS,
  DEFAULT_SYNC_INTERVAL_MINUTES,
  type AutopilotIntervalMinutes,
} from "@/lib/autopilot";
import { safeReadJson } from "@/lib/route-cache";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  BridgeSyncMode,
  MirroredGroupSummary,
  SyncStatusResponse,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { emitVaultMutation } from "@/lib/vault-events";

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

export interface AutopilotChannelsSectionProps {
  status: SyncStatusResponse | null;
  statusLoaded: boolean;
  onRefreshStatus: (force?: boolean) => Promise<void>;
}

export function AutopilotChannelsSection({
  status,
  statusLoaded,
  onRefreshStatus,
}: AutopilotChannelsSectionProps) {
  const { authenticated, user } = useAuth();
  const ownerUsername = user?.username ?? "local";
  const isReadOnly = Boolean(status && !status.writeEnabled);

  const [savingField, setSavingField] = useState<
    null | "sync" | "autoSyncNewChannels"
  >(null);
  const [updatingChannelId, setUpdatingChannelId] = useState<string | null>(
    null
  );
  const [followedBusyId, setFollowedBusyId] = useState<string | null>(null);
  const [confirmRemoveFollowedId, setConfirmRemoveFollowedId] = useState<
    string | null
  >(null);
  const [removedFollowedIds, setRemovedFollowedIds] = useState<Set<string>>(
    () => new Set()
  );
  const [groupBusyId, setGroupBusyId] = useState<string | null>(null);
  const [confirmRemoveGroupId, setConfirmRemoveGroupId] = useState<
    string | null
  >(null);
  const [removedGroupIds, setRemovedGroupIds] = useState<Set<string>>(
    () => new Set()
  );
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [showAllRuns, setShowAllRuns] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const syncInterval = (status?.autopilot?.syncIntervalMinutes ??
    DEFAULT_SYNC_INTERVAL_MINUTES) as AutopilotIntervalMinutes;
  const autoSyncNew = Boolean(status?.autopilot?.autoSyncNewChannels);
  const conflicts = status?.conflicts ?? [];
  const channels = status?.channels ?? [];
  const followedChannels = (status?.followedChannels ?? []).filter(
    (ch) => !removedFollowedIds.has(ch.id)
  );
  const mirroredGroups = (status?.mirroredGroups ?? []).filter(
    (grp) => !removedGroupIds.has(grp.id)
  );
  const runs = status?.runs ?? [];
  const visibleRuns = showAllRuns ? runs : runs.slice(0, 5);

  const handleUpdateAutopilot = async (
    field: "sync" | "autoSyncNewChannels",
    patch: Record<string, unknown>,
    successMsg: string
  ) => {
    setSavingField(field);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/auth/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await safeReadJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to update Autopilot schedule.");
        return;
      }
      setNotice(successMsg);
      await onRefreshStatus(true);
    } catch {
      setError("Network error while updating Autopilot.");
    } finally {
      setSavingField(null);
    }
  };

  const handleUpdateChannel = async (
    channelId: string,
    slug: string,
    patch: { bridgeSyncMode?: BridgeSyncMode; protectFromPrune?: boolean }
  ) => {
    setUpdatingChannelId(channelId);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(`/api/channels/${encodeURIComponent(slug)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await safeReadJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to update channel sync setting.");
        return;
      }
      emitVaultMutation({
        kind: "channel-updated",
        channelId,
        channelSlug: slug,
      });
      await onRefreshStatus(true);
    } catch {
      setError("Network error while updating channel.");
    } finally {
      setUpdatingChannelId(null);
    }
  };

  const handleToggleFollowedPause = async (
    channelId: string,
    nextPaused: boolean
  ) => {
    setFollowedBusyId(channelId);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(
        `/api/sync/followed/${encodeURIComponent(channelId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paused: nextPaused }),
        }
      );
      const data = await safeReadJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to update followed channel.");
        return;
      }
      setNotice(
        nextPaused ? "Followed channel mirror paused." : "Followed channel mirror resumed."
      );
      emitVaultMutation({
        kind: "mirror-updated",
        channelId,
      });
      await onRefreshStatus(true);
    } catch {
      setError("Network error while updating followed channel.");
    } finally {
      setFollowedBusyId(null);
    }
  };

  const handleRemoveFollowed = async (channelId: string) => {
    setFollowedBusyId(channelId);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(
        `/api/sync/followed/${encodeURIComponent(channelId)}`,
        { method: "DELETE" }
      );
      const data = await safeReadJson<{
        error?: string;
        removedChannelSlug?: string;
        removedOrphanBlocks?: number;
        backgroundMediaCleanup?: boolean;
        queuedMediaFiles?: number;
      }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to remove followed mirror.");
        return;
      }
      setConfirmRemoveFollowedId(null);
      setRemovedFollowedIds((prev) => new Set(prev).add(channelId));
      setNotice(
        data?.backgroundMediaCleanup
          ? `Removed followed channel mirror (${(data.removedOrphanBlocks ?? 0).toLocaleString()} blocks removed · disk cleanup running in background).`
          : "Removed followed channel mirror."
      );
      emitVaultMutation({
        kind: "mirror-removed",
        channelId,
        channelSlug: data?.removedChannelSlug ?? null,
      });
      await onRefreshStatus(true);
    } catch {
      setError("Network error while removing followed mirror.");
    } finally {
      setFollowedBusyId(null);
    }
  };

  const handleToggleGroupPause = async (
    groupId: string,
    nextPaused: boolean
  ) => {
    setGroupBusyId(groupId);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(
        `/api/sync/groups/${encodeURIComponent(groupId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paused: nextPaused }),
        }
      );
      const data = await safeReadJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to update mirrored group.");
        return;
      }
      setNotice(
        nextPaused
          ? "Mirrored group Autopilot sync paused."
          : "Mirrored group Autopilot sync resumed."
      );
      emitVaultMutation({ kind: "mirror-updated" });
      await onRefreshStatus(true);
    } catch {
      setError("Network error while updating mirrored group.");
    } finally {
      setGroupBusyId(null);
    }
  };

  const handleRefreshGroup = async (group: MirroredGroupSummary) => {
    setGroupBusyId(group.id);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/bridge/mirror-group", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groupInput: group.slug,
          syncMode: group.bridgeSyncMode === "none" ? "none" : "pull_mirror",
        }),
      });
      const data = await safeReadJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to refresh mirrored group.");
        return;
      }
      setNotice(`Queued refresh for group “${group.name}”.`);
      emitVaultMutation({ kind: "mirror-updated" });
      await onRefreshStatus(true);
    } catch {
      setError("Network error while refreshing mirrored group.");
    } finally {
      setGroupBusyId(null);
    }
  };

  const handleRemoveGroup = async (groupId: string) => {
    setGroupBusyId(groupId);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch(
        `/api/sync/groups/${encodeURIComponent(groupId)}`,
        { method: "DELETE" }
      );
      const data = await safeReadJson<{
        error?: string;
        removedGroupName?: string;
        removedChannelsCount?: number;
        removedOrphanBlocks?: number;
      }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to remove mirrored group.");
        return;
      }
      setConfirmRemoveGroupId(null);
      setRemovedGroupIds((prev) => new Set(prev).add(groupId));
      const chCount = data?.removedChannelsCount ?? 0;
      setNotice(
        chCount > 0
          ? `Removed mirrored group${data?.removedGroupName ? ` “${data.removedGroupName}”` : ""} and ${chCount} group-only local ${chCount === 1 ? "channel" : "channels"}.`
          : `Removed mirrored group${data?.removedGroupName ? ` “${data.removedGroupName}”` : ""} from loc.al.`
      );
      emitVaultMutation({ kind: "mirror-removed" });
      await onRefreshStatus(true);
    } catch {
      setError("Network error while removing mirrored group.");
    } finally {
      setGroupBusyId(null);
    }
  };

  const handleResolveConflict = async (
    blockId: string,
    action: "keep_local" | "accept_remote"
  ) => {
    setResolvingId(`${blockId}-${action}`);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/sync/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, blockId }),
      });
      const data = await safeReadJson<{ error?: string }>(res);
      if (!res.ok) {
        setError(data?.error ?? "Unable to resolve sync conflict.");
        return;
      }
      setNotice(
        action === "keep_local"
          ? "Kept local version for conflicting block."
          : "Accepted remote Are.na version."
      );
      emitVaultMutation({
        kind: "block-updated",
        blockId,
      });
      await onRefreshStatus(true);
    } catch {
      setError("Network error while resolving conflict.");
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="arena-settings-heading">Autopilot &amp; Channels</h2>
        {status?.connected && (
          <span className="arena-mono-axis text-xs text-arena-fg-muted">
            Next sync:{" "}
            {formatUpcomingTime(status.autopilot?.nextAutoSyncAt, syncInterval)}
          </span>
        )}
      </div>

      {!authenticated ? (
        <p className="text-xs text-arena-fg-muted">
          Sign in and connect your Are.na account to configure scheduled Autopilot sync and channel modes.
        </p>
      ) : !statusLoaded ? (
        <p className="text-xs text-arena-fg-muted">Loading sync schedule…</p>
      ) : !status?.connected ? (
        <p className="text-xs text-arena-fg-muted">
          Connect an Are.na account above to manage Autopilot intervals, synced channels, and followed mirrors.
        </p>
      ) : (
        <>
          {/* Are.na Sync Interval (single canonical location) */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-arena-gray-2 pb-1.5">
              <span className="text-xs font-medium text-arena-fg-muted">
                Are.na Sync Interval
              </span>
              <span className="arena-mono-axis text-[11px] text-arena-fg-muted">
                Last: {formatRelativeTime(status.autopilot?.lastAutoSyncAt)} · Next:{" "}
                {formatUpcomingTime(status.autopilot?.nextAutoSyncAt, syncInterval)}
              </span>
            </div>

            <div
              role="radiogroup"
              aria-label="Are.na sync interval"
              className="flex flex-wrap gap-1.5"
            >
              {AUTOPILOT_INTERVAL_OPTIONS.map((opt) => {
                const selected = syncInterval === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={savingField !== null}
                    onClick={() =>
                      void handleUpdateAutopilot(
                        "sync",
                        { syncIntervalMinutes: opt.value },
                        opt.value === 0
                          ? "Scheduled Are.na sync paused."
                          : `Are.na sync scheduled every ${opt.label}.`
                      )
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

            <label className="flex cursor-pointer items-center gap-2.5 pt-1 text-xs text-arena-fg">
              <input
                type="checkbox"
                checked={autoSyncNew}
                disabled={savingField !== null || isReadOnly}
                onChange={(e) =>
                  void handleUpdateAutopilot(
                    "autoSyncNewChannels",
                    { autoSyncNewChannels: e.target.checked },
                    e.target.checked
                      ? "New local channels will automatically mirror to Are.na."
                      : "New local channels will stay local by default."
                  )
                }
                className="h-3.5 w-3.5 accent-current"
              />
              <span>Auto-mirror newly created local channels</span>
            </label>
          </div>

          {notice && <p className="text-xs text-arena-open-fg">{notice}</p>}
          {error && (
            <p role="alert" className="text-xs text-arena-private-fg">
              {error}
            </p>
          )}

          {/* Conflicts Panel (only rendered when conflicts.length > 0) */}
          {conflicts.length > 0 && (
            <div className="space-y-3 border-t border-arena-border pt-5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-arena-private-fg">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sync Conflicts</span>
                </div>
                <span className="arena-mono-axis text-xs text-arena-private-fg">
                  {conflicts.length} unresolved
                </span>
              </div>

              <div className="divide-y divide-arena-border border-y border-arena-border">
                {conflicts.map((conflict) => {
                  const keepingLocal =
                    resolvingId === `${conflict.blockId}-keep_local`;
                  const acceptingRemote =
                    resolvingId === `${conflict.blockId}-accept_remote`;
                  return (
                    <div
                      key={conflict.blockId}
                      className="flex flex-col justify-between gap-3 py-3 sm:flex-row sm:items-center"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <Link
                          href={`/block/${conflict.blockId}`}
                          className="block truncate text-xs font-medium text-arena-fg hover:underline"
                        >
                          {conflict.local.title ||
                            conflict.remote.title ||
                            `Block ${conflict.blockId.slice(0, 8)}`}
                        </Link>
                        <p className="arena-mono-axis text-[11px] text-arena-fg-muted">
                          Local updated {formatRelativeTime(conflict.local.updatedAt)}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          disabled={resolvingId !== null}
                          onClick={() =>
                            void handleResolveConflict(
                              conflict.blockId,
                              "keep_local"
                            )
                          }
                          className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1 text-xs font-medium text-arena-fg hover:border-arena-border-strong disabled:opacity-50"
                        >
                          {keepingLocal ? "Keeping…" : "Keep Local"}
                        </button>
                        <button
                          type="button"
                          disabled={resolvingId !== null}
                          onClick={() =>
                            void handleResolveConflict(
                              conflict.blockId,
                              "accept_remote"
                            )
                          }
                          className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-2.5 py-1 text-xs font-medium text-arena-bg disabled:opacity-50"
                        >
                          {acceptingRemote ? "Applying…" : "Accept Remote"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* My Synced Channels */}
          <div className="space-y-3 border-t border-arena-border pt-5">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-xs font-medium text-arena-fg">
                My Synced Channels
              </h3>
              <span className="arena-mono-axis text-xs text-arena-fg-muted">
                {channels.length} channels
              </span>
            </div>

            {channels.length === 0 ? (
              <p className="border-t border-arena-border py-4 text-xs text-arena-fg-muted">
                No local channels yet.
              </p>
            ) : (
              <div className="overflow-x-auto border-y border-arena-border">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-arena-border text-[11px] font-medium text-arena-fg-muted">
                      <th className="py-2 pr-3">Channel</th>
                      <th className="px-3 py-2 text-right">Blocks</th>
                      <th className="px-3 py-2">Sync Mode</th>
                      <th className="py-2 pl-3 text-right">Shield</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-arena-border">
                    {channels.map((ch) => {
                      const busy = updatingChannelId === ch.id;
                      const channelOwner = ch.ownerUsername || ownerUsername;
                      return (
                        <tr key={ch.id}>
                          <td className="min-w-[160px] max-w-[260px] py-3 pr-4">
                            <Link
                              href={`/${encodeURIComponent(channelOwner)}/${encodeURIComponent(ch.slug)}`}
                              className="inline-flex max-w-full items-center gap-1.5 font-medium text-arena-fg hover:underline"
                            >
                              <ArenaIcon
                                name={VISIBILITY_ICON[ch.visibility]}
                                size={12}
                                className={VISIBILITY_TEXT[ch.visibility]}
                              />
                              <span className="truncate">{ch.title}</span>
                            </Link>
                          </td>
                          <td className="arena-mono-axis px-3 py-3 text-right text-arena-fg-muted">
                            {ch.blockCount}
                          </td>
                          <td className="px-3 py-3">
                            <div className="inline-flex flex-wrap gap-1">
                              {SYNC_MODE_OPTIONS.map((opt) => {
                                const active = ch.bridgeSyncMode === opt.value;
                                const disabled =
                                  busy ||
                                  (opt.value === "bidirectional" && isReadOnly);
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    disabled={disabled}
                                    onClick={() =>
                                      void handleUpdateChannel(ch.id, ch.slug, {
                                        bridgeSyncMode: opt.value,
                                      })
                                    }
                                    className={cn(
                                      "cursor-pointer whitespace-nowrap rounded-[var(--arena-radius-1)] border px-2 py-0.5 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-45",
                                      active
                                        ? "border-arena-fg bg-arena-fg font-medium text-arena-bg"
                                        : "border-arena-border bg-arena-bg text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                                    )}
                                  >
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                          <td className="py-2.5 pl-3 text-right">
                            <label className="inline-flex cursor-pointer items-center justify-end gap-1 text-[11px] text-arena-fg-secondary">
                              <input
                                type="checkbox"
                                checked={Boolean(ch.protectFromPrune)}
                                disabled={busy}
                                onChange={(e) =>
                                  void handleUpdateChannel(ch.id, ch.slug, {
                                    protectFromPrune: e.target.checked,
                                  })
                                }
                                className="h-3.5 w-3.5 accent-current"
                              />
                              <ShieldCheck
                                className={cn(
                                  "h-3.5 w-3.5",
                                  ch.protectFromPrune
                                    ? "text-arena-open-fg"
                                    : "text-arena-fg-subtle"
                                )}
                                aria-hidden="true"
                              />
                            </label>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Followed Channels */}
          {followedChannels.length > 0 && (
            <div className="space-y-3 border-t border-arena-border pt-5">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-medium text-arena-fg">
                  Followed Channels
                </h3>
                <span className="arena-mono-axis text-xs text-arena-fg-muted">
                  {followedChannels.length} mirrored
                </span>
              </div>

              <div className="overflow-x-auto border-y border-arena-border">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-arena-border text-[11px] font-medium text-arena-fg-muted">
                      <th className="py-2 pr-3">Channel</th>
                      <th className="px-3 py-2 text-right">Blocks</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="py-2 pl-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-arena-border">
                    {followedChannels.map((ch) => {
                      const busy = followedBusyId === ch.id;
                      const isPaused = ch.bridgeSyncMode === "none";
                      const channelOwner = ch.ownerUsername || ownerUsername;
                      const confirming = confirmRemoveFollowedId === ch.id;
                      return (
                        <tr key={ch.id}>
                          <td className="max-w-[220px] py-2.5 pr-3">
                            <Link
                              href={`/${encodeURIComponent(channelOwner)}/${encodeURIComponent(ch.slug)}`}
                              className="block truncate font-medium text-arena-fg hover:underline"
                            >
                              {ch.title}
                            </Link>
                            <span className="arena-mono-axis text-[11px] text-arena-fg-muted">
                              @{channelOwner}
                            </span>
                          </td>
                          <td className="arena-mono-axis px-3 py-2.5 text-right text-arena-fg-muted">
                            {ch.blockCount}
                          </td>
                          <td className="arena-mono-axis px-3 py-2.5 text-arena-fg-secondary">
                            {isPaused ? "Paused" : "Mirroring"}
                          </td>
                          <td className="whitespace-nowrap py-2.5 pl-3 text-right">
                            {confirming ? (
                              <span className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleRemoveFollowed(ch.id)}
                                  className="cursor-pointer font-medium text-arena-private-fg hover:underline disabled:opacity-50"
                                >
                                  Remove
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmRemoveFollowedId(null)}
                                  className="cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-3">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleToggleFollowedPause(
                                      ch.id,
                                      !isPaused
                                    )
                                  }
                                  className="inline-flex cursor-pointer items-center gap-1 text-arena-fg-secondary hover:text-arena-fg disabled:opacity-50"
                                >
                                  {isPaused ? (
                                    <Play className="h-3 w-3" aria-hidden="true" />
                                  ) : (
                                    <Pause className="h-3 w-3" aria-hidden="true" />
                                  )}
                                  <span>{isPaused ? "Resume" : "Pause"}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmRemoveFollowedId(ch.id)}
                                  aria-label={`Remove followed channel ${ch.title}`}
                                  className="inline-flex cursor-pointer items-center text-arena-fg-muted hover:text-arena-private-fg disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Mirrored Groups */}
          {mirroredGroups.length > 0 && (
            <div className="space-y-3 border-t border-arena-border pt-5">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-xs font-medium text-arena-fg">
                  Mirrored Groups
                </h3>
                <span className="arena-mono-axis text-xs text-arena-fg-muted">
                  {mirroredGroups.length} mirrored
                </span>
              </div>

              <div className="overflow-x-auto border-y border-arena-border">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-arena-border text-[11px] font-medium text-arena-fg-muted">
                      <th className="py-2 pr-3">Group</th>
                      <th className="px-3 py-2 text-right">Channels</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="py-2 pl-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-arena-border">
                    {mirroredGroups.map((grp) => {
                      const busy = groupBusyId === grp.id;
                      const isPaused = grp.bridgeSyncMode === "none";
                      const confirming = confirmRemoveGroupId === grp.id;
                      return (
                        <tr key={grp.id}>
                          <td className="max-w-[220px] py-2.5 pr-3">
                            <Link
                              href={`/groups/${encodeURIComponent(grp.slug)}`}
                              className="block truncate font-medium text-arena-fg hover:underline"
                            >
                              {grp.name}
                            </Link>
                            {grp.ownerSlug && (
                              <span className="arena-mono-axis text-[11px] text-arena-fg-muted">
                                @{grp.ownerSlug}
                              </span>
                            )}
                          </td>
                          <td className="arena-mono-axis px-3 py-2.5 text-right text-arena-fg-muted">
                            {grp.mirroredChannelCount}/{grp.channelCount}
                          </td>
                          <td className="arena-mono-axis px-3 py-2.5 text-arena-fg-secondary">
                            {isPaused ? "Paused" : "Mirroring"}
                          </td>
                          <td className="whitespace-nowrap py-2.5 pl-3 text-right">
                            {confirming ? (
                              <span className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleRemoveGroup(grp.id)}
                                  className="cursor-pointer font-medium text-arena-private-fg hover:underline disabled:opacity-50"
                                >
                                  Remove
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmRemoveGroupId(null)}
                                  className="cursor-pointer text-arena-fg-muted hover:text-arena-fg"
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-3">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void handleToggleGroupPause(
                                      grp.id,
                                      !isPaused
                                    )
                                  }
                                  className="inline-flex cursor-pointer items-center gap-1 text-arena-fg-secondary hover:text-arena-fg disabled:opacity-50"
                                >
                                  {isPaused ? (
                                    <Play className="h-3 w-3" aria-hidden="true" />
                                  ) : (
                                    <Pause className="h-3 w-3" aria-hidden="true" />
                                  )}
                                  <span>{isPaused ? "Resume" : "Pause"}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleRefreshGroup(grp)}
                                  aria-label={`Refresh mirrored group ${grp.name}`}
                                  className="inline-flex cursor-pointer items-center gap-1 text-arena-fg-secondary hover:text-arena-fg disabled:opacity-50"
                                >
                                  <RefreshCw
                                    className={cn(
                                      "h-3 w-3",
                                      busy &&
                                        "animate-spin motion-reduce:animate-none"
                                    )}
                                    aria-hidden="true"
                                  />
                                  <span>Refresh</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmRemoveGroupId(grp.id)}
                                  aria-label={`Remove mirrored group ${grp.name}`}
                                  className="inline-flex cursor-pointer items-center text-arena-fg-muted hover:text-arena-private-fg disabled:opacity-50"
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Recent Sync Runs (compact 5 rows + Show all) */}
          <div className="space-y-3 border-t border-arena-border pt-5">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-xs font-medium text-arena-fg">
                Recent Sync Runs
              </h3>
              <span className="arena-mono-axis text-xs text-arena-fg-muted">
                {runs.length} recorded
              </span>
            </div>

            {runs.length === 0 ? (
              <p className="border-t border-arena-border py-4 text-xs text-arena-fg-muted">
                No sync runs recorded yet.
              </p>
            ) : (
              <>
                <div className="overflow-x-auto border-y border-arena-border">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-arena-border text-[11px] font-medium text-arena-fg-muted">
                        <th className="py-2 pr-3">Direction</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2 text-right">Ch</th>
                        <th className="px-3 py-2 text-right">Pulled</th>
                        <th className="px-3 py-2 text-right">Pushed</th>
                        <th className="px-3 py-2 text-right">Duration</th>
                        <th className="py-2 pl-3 text-right">Started</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-arena-border">
                      {visibleRuns.map((run) => (
                        <tr key={run.id}>
                          <td className="py-2 pr-3 capitalize text-arena-fg">
                            {run.direction}
                          </td>
                          <td
                            className={cn(
                              "arena-mono-axis px-3 py-2 capitalize",
                              run.status === "failed"
                                ? "text-arena-private-fg"
                                : "text-arena-fg-secondary"
                            )}
                          >
                            {run.status}
                          </td>
                          <td className="arena-mono-axis px-3 py-2 text-right text-arena-fg-secondary">
                            {run.channelsSynced}
                          </td>
                          <td className="arena-mono-axis px-3 py-2 text-right text-arena-fg-secondary">
                            {run.blocksPulled}
                          </td>
                          <td className="arena-mono-axis px-3 py-2 text-right text-arena-fg-secondary">
                            {run.blocksPushed}
                          </td>
                          <td className="arena-mono-axis px-3 py-2 text-right text-arena-fg-muted">
                            {formatDuration(run.startedAt, run.finishedAt)}
                          </td>
                          <td className="arena-mono-axis whitespace-nowrap py-2 pl-3 text-right text-arena-fg-muted">
                            {formatRelativeTime(run.startedAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {runs.length > 5 && (
                  <button
                    type="button"
                    onClick={() => setShowAllRuns((prev) => !prev)}
                    className="cursor-pointer text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                  >
                    {showAllRuns
                      ? "Show fewer runs"
                      : `Show all ${runs.length} runs`}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
