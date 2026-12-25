"use client";

import React, { useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Download,
  ExternalLink,
  Pencil,
  RefreshCw,
  SlidersHorizontal,
} from "lucide-react";
import { ArenaFilterRail } from "@/components/ArenaFilterRail";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { ArenaOriginMark } from "@/components/ArenaOriginMark";
import { useAuth } from "@/components/AuthProvider";
import { ConnectPopover } from "@/components/ConnectPopover";
import {
  EditToggleModal,
  type EditToggleModalSection,
} from "@/components/EditToggleModal";
import { MarkdownProse } from "@/components/MarkdownProse";
import {
  MirrorChannelButton,
  refreshMirroredChannelFromArena,
} from "@/components/MirrorChannelButton";
import { MirroredStatusBadge } from "@/components/MirroredStatusBadge";
import { SmoothBanner } from "@/components/SmoothTransitions";
import { formatStableDate } from "@/lib/count-utils";
import { invalidateRouteCache, safeReadJson } from "@/lib/route-cache";
import { emitArenaSyncToast } from "@/lib/sync-toast";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  ArenaSyncFeedback,
  BridgeSyncMode,
  ChannelDetail,
  ChannelSortMode,
  ChannelSummary,
  ChannelViewMode,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { emitVaultMutation } from "@/lib/vault-events";

const VISIBILITY_ICON: Record<ChannelVisibility, ArenaIconName> = {
  open: "Open",
  closed: "Closed",
  private: "Private",
};

const VISIBILITY_TEXT_CLASS: Record<ChannelVisibility, string> = {
  open: "text-arena-open-fg",
  closed: "text-arena-closed-fg",
  private: "text-arena-private-fg",
};

const VISIBILITY_LABEL: Record<ChannelVisibility, string> = {
  open: "Open",
  closed: "Closed",
  private: "Private",
};

export interface ChannelHeaderProps {
  channel: ChannelDetail;
  viewMode: ChannelViewMode;
  sortMode: ChannelSortMode;
  onViewModeChange: (mode: ChannelViewMode) => void;
  onSortModeChange: (mode: ChannelSortMode) => void;
  onChannelUpdated: (updated: ChannelSummary) => void;
  onChannelDeleted: () => void;
  onChannelMirrored?: () => void;
  onRefreshFromArena?: () => Promise<void> | void;
  refreshingFromArena?: boolean;
  refreshError?: string | null;
}

export function ChannelHeader({
  channel,
  viewMode,
  sortMode,
  onViewModeChange,
  onSortModeChange,
  onChannelUpdated,
  onChannelDeleted,
  onChannelMirrored,
  onRefreshFromArena,
  refreshingFromArena = false,
  refreshError = null,
}: ChannelHeaderProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [title, setTitle] = useState(channel.title);
  const [descriptionMd, setDescriptionMd] = useState(
    channel.descriptionMd ?? ""
  );
  const [visibility, setVisibility] = useState<ChannelVisibility>(
    channel.visibility
  );
  const [bridgeSyncMode, setBridgeSyncMode] = useState<BridgeSyncMode>(
    channel.bridgeSyncMode
  );
  const [protectFromPrune, setProtectFromPrune] = useState<boolean>(
    Boolean(channel.protectFromPrune)
  );
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removingMirror, setRemovingMirror] = useState(false);
  const [mirroringRemote, setMirroringRemote] = useState(false);
  const [mirroredRemoteChannelId, setMirroredRemoteChannelId] = useState<
    string | null
  >(null);
  const [mirrorNotice, setMirrorNotice] = useState<string | null>(null);
  const [mirrorError, setMirrorError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const connectTriggerRef = useRef<HTMLButtonElement>(null);
  const { authenticated, promptSignIn } = useAuth();

  const isRemoteArenaChannel = channel.source === "arena_remote";
  const remoteMirrored = mirroredRemoteChannelId === channel.id;
  const isOwnChannel = !isRemoteArenaChannel && channel.isOwnChannel !== false;
  const isExternalMirroredLocal =
    !isRemoteArenaChannel &&
    !isOwnChannel &&
    Boolean(channel.arenaChannelId || channel.arenaSlug);
  const canRefreshFromArena =
    Boolean(onRefreshFromArena) &&
    (isRemoteArenaChannel ||
      Boolean(channel.arenaChannelId || channel.arenaSlug));
  const showStandaloneRefresh =
    canRefreshFromArena &&
    !isExternalMirroredLocal &&
    !(isRemoteArenaChannel && remoteMirrored);
  const canRemoveLocalMirror =
    !isRemoteArenaChannel &&
    !isOwnChannel &&
    Boolean(channel.arenaChannelId) &&
    authenticated;

  const handleMirrorChannel = async () => {
    if (!authenticated) {
      promptSignIn("mirror Are.na channels");
      return;
    }
    setMirroringRemote(true);
    setMirrorError(null);
    setMirrorNotice(null);
    try {
      if (remoteMirrored) {
        const refreshed = await refreshMirroredChannelFromArena({
          localSlug: channel.slug,
          arenaSlug: channel.arenaSlug || channel.slug,
          ownerUsername: channel.ownerUsername,
          title: channel.title,
        });
        if (!refreshed.ok) {
          setMirrorError(refreshed.error ?? "Unable to refresh mirrored channel.");
          return;
        }
        setMirrorNotice(
          refreshed.message ?? `Refreshed “${channel.title}” from Are.na.`
        );
        if (onRefreshFromArena) {
          await onRefreshFromArena();
        }
        return;
      }

      const slugValue = channel.arenaSlug || channel.slug;
      const channelInput = channel.ownerUsername
        ? `${channel.ownerUsername}/${slugValue}`
        : slugValue;
      const res = await fetch("/api/bridge/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelInput,
          syncMode: "pull_mirror",
        }),
      });
      const payload = await safeReadJson<{
        channelTitle?: string;
        error?: string;
      }>(res);
      if (!res.ok) {
        setMirrorError(payload.error ?? "Unable to queue channel mirror.");
        return;
      }
      setMirroredRemoteChannelId(channel.id);
      setMirrorNotice(
        `Mirrored “${payload.channelTitle || channel.title}” from Are.na.`
      );
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/sync");
      invalidateRouteCache("/api/arena/following");
      invalidateRouteCache("/api/arena/groups");
      invalidateRouteCache("/api/search");
      emitVaultMutation({
        kind: "sync-completed",
        channelSlug: slugValue,
      });
      onChannelMirrored?.();
    } catch {
      setMirrorError("Network error while mirroring channel.");
    } finally {
      setMirroringRemote(false);
    }
  };

  const openModal = () => {
    setTitle(channel.title);
    setDescriptionMd(channel.descriptionMd ?? "");
    setVisibility(channel.visibility);
    setBridgeSyncMode(channel.bridgeSyncMode);
    setProtectFromPrune(Boolean(channel.protectFromPrune));
    setError(null);
    setModalOpen(true);
  };

  const handleSave = async () => {
    if (!title.trim()) {
      setError("Title cannot be empty.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/channels/${encodeURIComponent(channel.slug)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: title.trim(),
            descriptionMd: descriptionMd.trim() || null,
            visibility,
            bridgeSyncMode,
            protectFromPrune,
          }),
        }
      );
      const payload = (await response.json()) as {
        channel?: ChannelSummary;
        arenaSync?: ArenaSyncFeedback;
        error?: string;
      };
      if (!response.ok || !payload.channel) {
        setError(payload.error ?? "Failed to update channel.");
        return;
      }
      emitArenaSyncToast(payload.arenaSync);
      emitVaultMutation({
        kind: "channel-updated",
        channelId: payload.channel.id,
        channelSlug: payload.channel.slug,
      });
      onChannelUpdated(payload.channel);
      setModalOpen(false);
    } catch {
      setError("Network error while updating channel.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/channels/${encodeURIComponent(channel.slug)}`,
        { method: "DELETE" }
      );
      if (!response.ok) {
        const payload = (await response.json()) as { error?: string };
        setError(payload.error ?? "Failed to delete channel.");
        return;
      }
      emitVaultMutation({
        kind: "channel-deleted",
        channelId: channel.id,
        channelSlug: channel.slug,
      });
      setModalOpen(false);
      onChannelDeleted();
    } catch {
      setError("Network error while deleting channel.");
    } finally {
      setDeleting(false);
    }
  };

  const handleRemoveLocalMirror = async () => {
    setRemovingMirror(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/sync/followed/${encodeURIComponent(channel.id)}`,
        { method: "DELETE" }
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(payload.error ?? "Failed to remove local mirror.");
        return;
      }
      emitVaultMutation({
        kind: "mirror-removed",
        channelId: channel.id,
        channelSlug: channel.slug,
      });
      setModalOpen(false);
      onChannelDeleted();
    } catch {
      setError("Network error while removing local mirror.");
    } finally {
      setRemovingMirror(false);
    }
  };

  const formattedUpdated = formatStableDate(channel.updatedAt, "full");

  const isArenaLinked =
    isOwnChannel &&
    (channel.bridgeSyncMode !== "none" || Boolean(channel.arenaChannelId));
  const arenaSyncTooltip = (() => {
    if (!isArenaLinked) return "";
    const parts: string[] = [];
    if (channel.bridgeSyncMode !== "none") {
      parts.push(
        `Are.na ${channel.bridgeSyncMode === "bidirectional" ? "Bidirectional" : "Pull Mirror"}`
      );
      if (channel.lastSyncedAt) {
        parts.push(
          `synced ${formatStableDate(channel.lastSyncedAt, "monthDay")}`
        );
      }
    } else {
      parts.push("Are.na Linked (Local Only)");
    }
    if (channel.protectFromPrune) {
      parts.push("Shielded from Auto-Prune");
    }
    return parts.join(" · ");
  })();

  const exportSection: EditToggleModalSection = {
    id: "export",
    label: "Export",
    description: "Download a portable local snapshot of this channel.",
    content: (
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <a
          href={`/api/export/${encodeURIComponent(channel.slug)}?format=json`}
          download
          className="flex min-h-[44px] flex-col justify-center rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-arena-fg">
            <Download className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
            <span>JSON</span>
          </span>
          <span className="mt-0.5 text-[11px] text-arena-fg-muted">
            Metadata &amp; comments
          </span>
        </a>
        <a
          href={`/api/export/${encodeURIComponent(channel.slug)}?format=html`}
          download
          className="flex min-h-[44px] flex-col justify-center rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-arena-fg">
            <Download className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
            <span>HTML</span>
          </span>
          <span className="mt-0.5 text-[11px] text-arena-fg-muted">
            Printable document
          </span>
        </a>
        <a
          href={`/api/export/${encodeURIComponent(channel.slug)}?format=zip`}
          download
          className="flex min-h-[44px] flex-col justify-center rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-xs transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-arena-fg">
            <Download className="h-3.5 w-3.5 text-arena-fg-muted" aria-hidden="true" />
            <span>ZIP</span>
          </span>
          <span className="mt-0.5 text-[11px] text-arena-fg-muted">
            Archive + media files
          </span>
        </a>
      </div>
    ),
  };

  const ownerSections: EditToggleModalSection[] = [
    {
      id: "details",
      label: "Details",
      content: (
        <div className="space-y-3.5">
          <div className="space-y-1.5">
            <label
              htmlFor="edit-channel-title"
              className="block text-xs font-medium text-arena-fg-secondary"
            >
              Channel Title
            </label>
            <input
              ref={titleInputRef}
              id="edit-channel-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full min-h-[38px] max-[520px]:min-h-[44px] rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg focus:border-arena-focus focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-arena-fg-secondary">
              Visibility
            </span>
            <div className="grid grid-cols-3 gap-2">
              {(["open", "closed", "private"] as const).map((vis) => {
                const active = visibility === vis;
                const visClass =
                  vis === "open"
                    ? "arena-channel-open"
                    : vis === "closed"
                      ? "arena-channel-closed"
                      : "arena-channel-private";
                return (
                  <button
                    key={vis}
                    type="button"
                    onClick={() => setVisibility(vis)}
                    className={cn(
                      "inline-flex min-h-[36px] max-[520px]:min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-[var(--arena-radius-1)] border px-2.5 py-2 text-xs font-medium capitalize transition-colors",
                      active
                        ? visClass
                        : "border-arena-border bg-arena-bg text-arena-fg-muted hover:text-arena-fg"
                    )}
                  >
                    <ArenaIcon name={VISIBILITY_ICON[vis]} size={12} />
                    <span>{vis}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="edit-channel-desc"
              className="block text-xs font-medium text-arena-fg-secondary"
            >
              Description (Markdown)
            </label>
            <textarea
              id="edit-channel-desc"
              rows={3}
              value={descriptionMd}
              onChange={(e) => setDescriptionMd(e.target.value)}
              className="w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg focus:border-arena-focus focus:outline-none"
            />
          </div>
        </div>
      ),
    },
    {
      id: "sync",
      label: "Are.na Sync & Storage",
      content: (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="block text-xs font-medium text-arena-fg-secondary">
                Are.na Sync Mode
              </span>
              <Link
                href="/settings#autopilot"
                onClick={() => setModalOpen(false)}
                className="text-[11px] font-medium text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
              >
                Sync Settings →
              </Link>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { value: "none", label: "Local Only" },
                  { value: "pull_mirror", label: "Pull Mirror" },
                  { value: "bidirectional", label: "Bidirectional" },
                ] as const
              ).map((mode) => {
                const active = bridgeSyncMode === mode.value;
                return (
                  <button
                    key={mode.value}
                    type="button"
                    onClick={() => setBridgeSyncMode(mode.value)}
                    className={cn(
                      "min-h-[36px] max-[520px]:min-h-[44px] cursor-pointer rounded-[var(--arena-radius-1)] border px-2 py-2 text-xs font-medium transition-colors",
                      active
                        ? "border-arena-fg bg-arena-fg text-arena-bg"
                        : "border-arena-border bg-arena-bg text-arena-fg-muted hover:text-arena-fg"
                    )}
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="flex w-full cursor-pointer items-start justify-between gap-3 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2.5">
            <div>
              <span className="block text-xs font-medium text-arena-fg">
                Shield from Auto-Prune
              </span>
              <span className="mt-0.5 block text-[11px] text-arena-fg-muted">
                Exclude all blocks in this channel from online Are.na block-space
                pruning.
              </span>
            </div>
            <input
              type="checkbox"
              checked={protectFromPrune}
              onChange={(e) => setProtectFromPrune(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--arena-fg)]"
            />
          </label>
        </div>
      ),
    },
    exportSection,
  ];

  return (
    <section className="pb-6">
      <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-start">
        <div className="min-w-0 space-y-2.5">
          {/* Authentic Are.na Breadcrumb: Username / Channel Title */}
          <h1 className="flex flex-wrap items-baseline gap-2 text-2xl font-medium tracking-tight md:text-4xl">
            <Link
              href={`/${encodeURIComponent(channel.ownerUsername)}`}
              className="text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
            >
              {channel.ownerFullName || channel.ownerUsername}
            </Link>
            <span
              aria-hidden="true"
              className="font-normal text-arena-fg-subtle"
            >
              /
            </span>
            <span
              className={cn(
                "arena-wrap-anywhere text-balance",
                VISIBILITY_TEXT_CLASS[channel.visibility]
              )}
            >
              {channel.title}
            </span>
          </h1>

          {/* Quiet Channel Metadata Line */}
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-arena-fg-muted">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 font-medium",
                VISIBILITY_TEXT_CLASS[channel.visibility]
              )}
            >
              <ArenaIcon name={VISIBILITY_ICON[channel.visibility]} size={13} />
              <span>{VISIBILITY_LABEL[channel.visibility]}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="arena-mono-axis">
              {channel.blockCount}{" "}
              {channel.blockCount === 1 ? "block" : "blocks"}
            </span>
            <span aria-hidden="true">·</span>
            <span>Updated {formattedUpdated}</span>
            {isRemoteArenaChannel ? (
              <>
                <span aria-hidden="true">·</span>
                <span
                  data-channel-collab-status={
                    channel.isCollaborator || channel.canAddBlocks
                      ? "remote-collaborator"
                      : "remote"
                  }
                  className="font-medium text-arena-fg-secondary"
                >
                  {channel.isCollaborator || channel.canAddBlocks ? (
                    <>Collaborator · Live from @{channel.ownerUsername} on Are.na</>
                  ) : (
                    <>Live from @{channel.ownerUsername} on Are.na</>
                  )}
                </span>
              </>
            ) : !isOwnChannel ? (
              <>
                <span aria-hidden="true">·</span>
                <span
                  data-channel-collab-status={
                    channel.canAddBlocks
                      ? "mirrored-collaborator"
                      : channel.isCollaborator
                        ? "mirrored-collaborator-readonly"
                        : "mirrored-readonly"
                  }
                  className="font-medium text-arena-fg-secondary"
                >
                  {channel.canAddBlocks ? (
                    <>Collaborator · @{channel.ownerUsername} on Are.na</>
                  ) : channel.isCollaborator ? (
                    <>
                      Collaborator (Read-only) · @{channel.ownerUsername} on Are.na
                    </>
                  ) : (
                    <>Mirrored from @{channel.ownerUsername} on Are.na · Read-only</>
                  )}
                </span>
              </>
            ) : null}
            {isArenaLinked && (
              <>
                {isOwnChannel &&
                  !isRemoteArenaChannel &&
                  channel.bridgeSyncMode !== "none" && (
                    <>
                      <span aria-hidden="true">·</span>
                      <MirroredStatusBadge mode={channel.bridgeSyncMode} />
                    </>
                  )}
                <ArenaOriginMark
                  compact
                  title={arenaSyncTooltip}
                  ariaLabel={arenaSyncTooltip}
                  label="↗"
                />
              </>
            )}
          </div>

          {channel.descriptionMd && (
            <div className="max-w-2xl pt-1">
              <MarkdownProse content={channel.descriptionMd} />
            </div>
          )}

          <SmoothBanner show={Boolean(mirrorNotice)} bannerKey="ch-mirror-notice">
            {mirrorNotice && (
              <p
                role="status"
                className="mt-2 rounded-[var(--arena-radius-1)] border border-arena-open-border bg-arena-open-bg px-3 py-2 text-xs text-arena-open-fg"
              >
                {mirrorNotice}
              </p>
            )}
          </SmoothBanner>
          <SmoothBanner show={Boolean(mirrorError)} bannerKey="ch-mirror-error">
            {mirrorError && (
              <p
                role="alert"
                className="mt-2 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3 py-2 text-xs text-arena-private-fg"
              >
                {mirrorError}
              </p>
            )}
          </SmoothBanner>
          <SmoothBanner show={Boolean(refreshError)} bannerKey="ch-refresh-error">
            {refreshError && (
              <p
                role="alert"
                className="mt-2 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3 py-2 text-xs text-arena-private-fg"
              >
                {refreshError}
              </p>
            )}
          </SmoothBanner>
        </div>

        {/* Quiet Flat Resting Triggers: Refresh + Mirror (remote) OR Badged Mirror/Refresh + Connect Channel & Edit / Manage (local) */}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {showStandaloneRefresh && (
            <button
              type="button"
              disabled={refreshingFromArena}
              onClick={() => void onRefreshFromArena?.()}
              title="Pull fresh changes directly from Are.na"
              aria-label={
                refreshingFromArena
                  ? "Refreshing from Are.na"
                  : "Refresh from Are.na"
              }
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] bg-arena-surface px-3.5 text-[13px] font-medium text-arena-fg-secondary transition-colors hover:bg-arena-surface-hover hover:text-arena-fg disabled:cursor-default disabled:opacity-65"
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  refreshingFromArena &&
                    "animate-spin motion-reduce:animate-none"
                )}
                aria-hidden="true"
              />
              <span>{refreshingFromArena ? "Refreshing…" : "Refresh"}</span>
            </button>
          )}

          {isRemoteArenaChannel ? (
            <>
              <MirrorChannelButton
                isMirrored={remoteMirrored}
                syncMode={
                  remoteMirrored ? "pull_mirror" : channel.bridgeSyncMode
                }
                busy={mirroringRemote || (remoteMirrored && refreshingFromArena)}
                label="Mirror channel"
                onClick={() => void handleMirrorChannel()}
              />
              {channel.arenaUrl && (
                <a
                  href={channel.arenaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] bg-arena-surface px-3.5 text-[13px] font-medium text-arena-fg-secondary transition-colors hover:bg-arena-surface-hover hover:text-arena-fg"
                >
                  <span>Are.na</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              )}
            </>
          ) : (
            <>
              {isExternalMirroredLocal && (
                <MirrorChannelButton
                  isMirrored
                  syncMode={channel.bridgeSyncMode}
                  busy={refreshingFromArena}
                  label="Mirror channel"
                  onClick={() => {
                    if (!authenticated) {
                      promptSignIn("refresh mirrored Are.na channels");
                      return;
                    }
                    void onRefreshFromArena?.();
                  }}
                />
              )}
              {/* Connect Channel -> (Channel-inside-Channel Nesting) */}
              <div className="relative">
                <button
                  ref={connectTriggerRef}
                  type="button"
                  data-connect-trigger="true"
                  onClick={() => setConnectOpen((prev) => !prev)}
                  aria-expanded={connectOpen}
                  className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] bg-arena-surface px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:bg-arena-surface-hover"
                >
                  <span>Connect Channel</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>

                <ConnectPopover
                  linkedChannelId={channel.id}
                  blockTitle={channel.title}
                  open={connectOpen}
                  triggerRef={connectTriggerRef}
                  align="end"
                  onClose={() => setConnectOpen(false)}
                />
              </div>

              {/* Single Quiet Edit / Manage Trigger */}
              {isOwnChannel ? (
                <button
                  type="button"
                  onClick={openModal}
                  aria-haspopup="dialog"
                  aria-expanded={modalOpen}
                  className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] bg-arena-surface px-3.5 text-[13px] font-medium text-arena-fg-secondary transition-colors hover:bg-arena-surface-hover hover:text-arena-fg"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Edit</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openModal}
                  aria-haspopup="dialog"
                  aria-expanded={modalOpen}
                  className="inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] bg-arena-surface px-3.5 text-[13px] font-medium text-arena-fg-secondary transition-colors hover:bg-arena-surface-hover hover:text-arena-fg"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Manage</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Are.na Underlined Filter Rail: View with inline slide-down Sort options under Grid */}
      <div className="mt-7 grid grid-cols-1 gap-5 min-[521px]:grid-cols-[minmax(160px,220px)]">
        <ArenaFilterRail<ChannelViewMode>
          label="View"
          ariaLabel="Channel view mode"
          options={[
            {
              id: "grid",
              label: "Grid",
              subAriaLabel: "Sort blocks in channel",
              subValue: sortMode,
              onSubChange: (nextSort) => {
                if (
                  nextSort === "manual" ||
                  nextSort === "newest" ||
                  nextSort === "oldest"
                ) {
                  onSortModeChange(nextSort);
                }
              },
              subOptions: [
                { id: "manual", label: "Position" },
                { id: "newest", label: "Newest" },
                { id: "oldest", label: "Oldest" },
              ],
            },
            { id: "table", label: "Table" },
            { id: "present", label: "Present" },
          ]}
          value={viewMode}
          onChange={onViewModeChange}
        />
      </div>

      {/* Portaled Channel Edit / Manage Modal */}
      {isOwnChannel ? (
        <EditToggleModal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          title="Edit Channel"
          subtitle={`@${channel.ownerUsername} / ${channel.title}`}
          icon={<Pencil className="h-3.5 w-3.5" />}
          layer="workspace"
          size="lg"
          error={error}
          initialFocusRef={titleInputRef}
          sections={ownerSections}
          dangerZone={{
            title: "Delete channel",
            description:
              "Deletes this channel permanently. Blocks stay intact in your archive and any other connected channels.",
            actionLabel: "Delete channel",
            confirmLabel: "Confirm delete",
            busyLabel: "Deleting…",
            busy: deleting,
            onConfirm: handleDelete,
          }}
          footer={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="inline-flex min-h-[34px] max-[520px]:min-h-[44px] max-[520px]:flex-1 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="inline-flex min-h-[34px] max-[520px]:min-h-[44px] max-[520px]:flex-1 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-60"
              >
                {saving ? "Saving…" : "Save changes"}
              </button>
            </div>
          }
        />
      ) : (
        <EditToggleModal
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          title="Manage Channel"
          subtitle={`@${channel.ownerUsername} / ${channel.title}`}
          icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
          layer="workspace"
          size="md"
          error={error}
          sections={[exportSection]}
          dangerZone={
            canRemoveLocalMirror
              ? {
                  title: "Remove local mirror",
                  description:
                    "Deletes this mirrored channel and unreferenced disk media from your local server only. Never deletes anything on Are.na, and preserves any blocks you collected into your own channels.",
                  actionLabel: "Remove local mirror",
                  confirmLabel: "Confirm removal",
                  busyLabel: "Removing…",
                  busy: removingMirror,
                  onConfirm: handleRemoveLocalMirror,
                }
              : undefined
          }
        />
      )}
    </section>
  );
}
