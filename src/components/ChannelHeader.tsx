"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  ChevronDown,
  Download,
  LayoutGrid,
  Pencil,
  Play,
  Table2,
  Trash2,
} from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { ConnectPopover } from "@/components/ConnectPopover";
import { MarkdownProse } from "@/components/MarkdownProse";
import type { ChannelVisibility } from "@/lib/tokens";
import type {
  BridgeSyncMode,
  ChannelDetail,
  ChannelSortMode,
  ChannelSummary,
  ChannelViewMode,
} from "@/lib/types";
import { cn } from "@/lib/utils";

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
}

export function ChannelHeader({
  channel,
  viewMode,
  sortMode,
  onViewModeChange,
  onSortModeChange,
  onChannelUpdated,
  onChannelDeleted,
}: ChannelHeaderProps) {
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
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
  const [confirmRemoveMirror, setConfirmRemoveMirror] = useState(false);
  const [removingMirror, setRemovingMirror] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const { authenticated } = useAuth();
  const isOwnChannel = channel.isOwnChannel !== false;
  const canRemoveLocalMirror =
    !isOwnChannel && Boolean(channel.arenaChannelId) && authenticated;

  useEffect(() => {
    if (!exportOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        exportMenuRef.current &&
        !exportMenuRef.current.contains(event.target as Node)
      ) {
        setExportOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setExportOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [exportOpen]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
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
        error?: string;
      };
      if (!response.ok || !payload.channel) {
        setError(payload.error ?? "Failed to update channel.");
        return;
      }
      onChannelUpdated(payload.channel);
      setEditing(false);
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
      onChannelDeleted();
    } catch {
      setError("Network error while removing local mirror.");
    } finally {
      setRemovingMirror(false);
    }
  };

  const formattedUpdated = new Date(channel.updatedAt).toLocaleDateString(
    undefined,
    { month: "short", day: "numeric", year: "numeric" }
  );

  return (
    <section className="border-b border-arena-border pb-8">
      <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-end">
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
          <div className="flex flex-wrap items-center gap-2 text-xs text-arena-fg-muted">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 font-medium",
                VISIBILITY_TEXT_CLASS[channel.visibility]
              )}
            >
              <ArenaIcon name={VISIBILITY_ICON[channel.visibility]} size={12} />
              <span>{VISIBILITY_LABEL[channel.visibility]}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="arena-mono-axis">
              {channel.blockCount}{" "}
              {channel.blockCount === 1 ? "block" : "blocks"}
            </span>
            <span aria-hidden="true">·</span>
            <span>Updated {formattedUpdated}</span>
            {!isOwnChannel && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-arena-fg-secondary">
                  Mirrored from @{channel.ownerUsername} on Are.na · Read-only
                </span>
              </>
            )}
            {isOwnChannel && channel.bridgeSyncMode !== "none" ? (
              <>
                <span aria-hidden="true">·</span>
                <Link
                  href="/bridge?tab=sync"
                  className="font-medium text-arena-fg-secondary transition-colors hover:text-arena-fg hover:underline"
                >
                  ↗ Are.na{" "}
                  {channel.bridgeSyncMode === "bidirectional"
                    ? "Bidirectional"
                    : "Pull Mirror"}
                  {channel.lastSyncedAt
                    ? ` · synced ${new Date(channel.lastSyncedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`
                    : ""}
                </Link>
              </>
            ) : isOwnChannel && channel.arenaChannelId ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-arena-fg-secondary">
                  ↗ Are.na Linked (Local Only)
                </span>
              </>
            ) : null}
            {isOwnChannel && channel.protectFromPrune && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-arena-fg-secondary">
                  Shielded from Auto-Prune
                </span>
              </>
            )}
          </div>

          {channel.descriptionMd && !editing && (
            <div className="max-w-2xl pt-1">
              <MarkdownProse content={channel.descriptionMd} />
            </div>
          )}
        </div>

        {/* Channel Controls: Connect Channel, Sort, View Switcher, Export, Settings */}
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {/* Connect Channel -> (Channel-inside-Channel Nesting) */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setConnectOpen((prev) => !prev)}
              aria-expanded={connectOpen}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface"
            >
              <span>Connect Channel</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>

            {connectOpen && (
              <div className="absolute top-10 right-0 z-50">
                <ConnectPopover
                  linkedChannelId={channel.id}
                  blockTitle={channel.title}
                  open={connectOpen}
                  onClose={() => setConnectOpen(false)}
                />
              </div>
            )}
          </div>

          {/* Sort Mode Selector */}
          <label className="inline-flex items-center">
            <span className="sr-only">Sort blocks</span>
            <select
              value={sortMode}
              onChange={(e) =>
                onSortModeChange(e.target.value as ChannelSortMode)
              }
              aria-label="Sort blocks in channel"
              className="cursor-pointer rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg focus:border-arena-focus focus:outline-none"
            >
              <option value="manual">Position</option>
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
            </select>
          </label>

          {/* View Switcher */}
          <div
            role="group"
            aria-label="Channel view mode"
            className="inline-flex items-center gap-1 rounded-[3px] border border-arena-border bg-arena-surface p-1"
          >
            {(
              [
                { id: "grid", label: "Grid", icon: LayoutGrid },
                { id: "table", label: "Table", icon: Table2 },
                { id: "present", label: "Present", icon: Play },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = viewMode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onViewModeChange(item.id)}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[2px] px-2.5 py-1 text-xs font-medium transition-colors",
                    active
                      ? "border border-arena-border bg-arena-bg text-arena-fg"
                      : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                  )}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* Export Dropdown */}
          <div ref={exportMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setExportOpen((prev) => !prev)}
              aria-haspopup="menu"
              aria-expanded={exportOpen}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export</span>
              <ChevronDown className="h-3 w-3" aria-hidden="true" />
            </button>

            {exportOpen && (
              <div
                role="menu"
                aria-label="Export channel"
                className="absolute right-0 z-30 mt-1.5 w-48 rounded-[3px] border border-arena-border-strong bg-arena-bg py-1 shadow-lg"
              >
                <a
                  role="menuitem"
                  href={`/api/export/${encodeURIComponent(channel.slug)}?format=json`}
                  download
                  onClick={() => setExportOpen(false)}
                  className="block px-3 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
                >
                  <span className="block font-medium">JSON Archive</span>
                  <span className="block text-[11px] text-arena-fg-muted">
                    Metadata, blocks &amp; comments
                  </span>
                </a>
                <a
                  role="menuitem"
                  href={`/api/export/${encodeURIComponent(channel.slug)}?format=html`}
                  download
                  onClick={() => setExportOpen(false)}
                  className="block px-3 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
                >
                  <span className="block font-medium">Printable HTML</span>
                  <span className="block text-[11px] text-arena-fg-muted">
                    Self-contained document
                  </span>
                </a>
                <a
                  role="menuitem"
                  href={`/api/export/${encodeURIComponent(channel.slug)}?format=zip`}
                  download
                  onClick={() => setExportOpen(false)}
                  className="block px-3 py-2 text-xs text-arena-fg transition-colors hover:bg-arena-surface"
                >
                  <span className="block font-medium">ZIP Archive</span>
                  <span className="block text-[11px] text-arena-fg-muted">
                    JSON, HTML &amp; /data/media files
                  </span>
                </a>
              </div>
            )}
          </div>

          {/* Settings / Edit Drawer Toggle (Owner Only) */}
          {isOwnChannel && (
            <button
              type="button"
              onClick={() => {
                setTitle(channel.title);
                setDescriptionMd(channel.descriptionMd ?? "");
                setVisibility(channel.visibility);
                setBridgeSyncMode(channel.bridgeSyncMode);
                setProtectFromPrune(Boolean(channel.protectFromPrune));
                setEditing((prev) => !prev);
                setConfirmDelete(false);
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{editing ? "Close" : "Settings"}</span>
            </button>
          )}

          {/* Local-Only Mirror Removal (External Mirrored Channels Only — Never Deletes on Are.na) */}
          {canRemoveLocalMirror && (
            <button
              type="button"
              onClick={() => {
                setConfirmRemoveMirror((prev) => !prev);
                setError(null);
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-private-border hover:text-arena-private-fg"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{confirmRemoveMirror ? "Cancel" : "Remove local mirror"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Inline Local Mirror Removal Confirmation (External Channels) */}
      {canRemoveLocalMirror && confirmRemoveMirror && (
        <div
          role="region"
          aria-label="Remove local mirror confirmation"
          className="mt-5 flex flex-col justify-between gap-4 rounded-[3px] border border-arena-private-border bg-arena-private-bg/50 p-4 sm:flex-row sm:items-center"
        >
          <div className="space-y-1 text-xs">
            <p className="font-medium text-arena-fg">
              Remove local mirror of @{channel.ownerUsername} / {channel.title}?
            </p>
            <p className="text-arena-fg-secondary">
              Deletes this mirrored channel and unreferenced disk media from your
              local server only. Never deletes anything on Are.na, and preserves
              any blocks you collected into your own channels.
            </p>
            {error && (
              <p role="alert" className="pt-1 font-medium text-arena-private-fg">
                {error}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={removingMirror}
              onClick={() => setConfirmRemoveMirror(false)}
              className="cursor-pointer whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary hover:text-arena-fg"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={removingMirror}
              onClick={() => void handleRemoveLocalMirror()}
              className="cursor-pointer whitespace-nowrap rounded-[3px] border border-arena-private-fg bg-arena-private-fg px-3.5 py-1.5 text-xs font-medium text-arena-bg disabled:opacity-60"
            >
              {removingMirror ? "Removing…" : "Remove local mirror"}
            </button>
          </div>
        </div>
      )}

      {/* Inline Settings / Edit Drawer */}
      {isOwnChannel && editing && (
        <form
          onSubmit={handleSave}
          className="mt-6 space-y-4 rounded-[3px] border border-arena-border bg-arena-surface p-5"
        >
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="edit-channel-title"
                className="block text-xs font-medium text-arena-fg-secondary"
              >
                Channel Title
              </label>
              <input
                id="edit-channel-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg focus:border-arena-focus focus:outline-none"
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
                        "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[3px] border px-2.5 py-2 text-xs font-medium capitalize transition-colors",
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
              className="w-full rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg focus:border-arena-focus focus:outline-none"
            />
          </div>

          <div className="grid gap-4 border-t border-arena-border pt-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="block text-xs font-medium text-arena-fg-secondary">
                  Are.na Sync Mode
                </span>
                <Link
                  href="/bridge?tab=sync"
                  className="text-[11px] text-arena-fg-muted hover:text-arena-fg hover:underline"
                >
                  Are.na Hub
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
                        "cursor-pointer rounded-[3px] border px-2 py-2 text-xs font-medium transition-colors",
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

            <div className="flex items-end">
              <label className="flex w-full cursor-pointer items-start justify-between gap-3 rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2.5">
                <div>
                  <span className="block text-xs font-medium text-arena-fg">
                    Shield from Auto-Prune
                  </span>
                  <span className="mt-0.5 block text-[11px] text-arena-fg-muted">
                    Exclude all blocks in this channel from online Are.na
                    block-space pruning.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={protectFromPrune}
                  onChange={(e) => setProtectFromPrune(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 accent-black"
                />
              </label>
            </div>
          </div>

          {error && (
            <p role="alert" className="text-xs text-arena-private-fg">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-arena-border pt-4">
            <div>
              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-arena-private-border bg-arena-private-bg px-3 py-1.5 text-xs font-medium text-arena-private-fg transition-opacity hover:opacity-90"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Delete channel</span>
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-arena-private-fg">
                    Blocks stay intact. Confirm delete?
                  </span>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={handleDelete}
                    className="cursor-pointer whitespace-nowrap rounded-[3px] border border-arena-private-fg bg-arena-private-fg px-3 py-1 text-xs font-medium text-arena-bg"
                  >
                    {deleting ? "Deleting..." : "Confirm"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="cursor-pointer whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1 text-xs text-arena-fg-muted"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="cursor-pointer whitespace-nowrap rounded-[3px] border border-arena-border bg-arena-bg px-3.5 py-1.5 text-xs font-medium text-arena-fg-secondary"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="cursor-pointer whitespace-nowrap rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg disabled:opacity-60"
              >
                {saving ? "Saving..." : "Save changes"}
              </button>
            </div>
          </div>
        </form>
      )}
    </section>
  );
}
