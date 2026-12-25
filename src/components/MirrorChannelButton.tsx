"use client";

import { Download, RefreshCw } from "lucide-react";
import { MirroredStatusBadge } from "@/components/MirroredStatusBadge";
import { invalidateRouteCache, safeReadJson } from "@/lib/route-cache";
import type { BridgeSyncMode } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface MirrorChannelButtonProps {
  isMirrored: boolean;
  syncMode?: BridgeSyncMode | null;
  compactBadge?: boolean;
  busy?: boolean;
  onClick: () => void;
  label?: string;
  size?: "default" | "compact" | "inline";
  className?: string;
}

/**
 * Unified Mirror channel trigger across ChannelHeader, Profile, Group,
 * Following, and Bridge/Hub surfaces.
 *
 * - Unmirrored: shows `[Download] Mirror channel` -> queues/mirrors from Are.na.
 * - Already mirrored: keeps the Mirror button visible with an embedded
 *   monochrome `<MirroredStatusBadge>` showing the active sync mode ->
 *   clicking refreshes the mirror from Are.na.
 */
export function MirrorChannelButton({
  isMirrored,
  syncMode,
  compactBadge = false,
  busy = false,
  onClick,
  label = "Mirror channel",
  size = "default",
  className,
}: MirrorChannelButtonProps) {
  const iconSizeClass = size === "default" ? "h-3.5 w-3.5" : "h-3 w-3";

  const buttonText = busy
    ? isMirrored
      ? "Refreshing…"
      : "Mirroring…"
    : label;

  const baseClass =
    size === "inline"
      ? "inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-xs font-medium text-arena-fg-secondary transition-colors hover:text-arena-fg disabled:cursor-default disabled:opacity-60"
      : size === "compact"
        ? "inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface-hover disabled:cursor-default disabled:opacity-60"
        : "inline-flex h-9 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong hover:bg-arena-surface-hover disabled:cursor-default disabled:opacity-60";

  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      data-mirror-channel-button="true"
      data-mirrored={isMirrored ? "true" : "false"}
      title={
        isMirrored
          ? "Already mirrored · click to refresh from Are.na"
          : "Mirror this channel locally from Are.na"
      }
      aria-label={
        isMirrored
          ? busy
            ? "Refreshing mirrored channel"
            : `${label} (mirrored, click to refresh)`
          : busy
            ? "Mirroring channel"
            : label
      }
      className={cn(baseClass, className)}
    >
      {isMirrored ? (
        <RefreshCw
          className={cn(
            iconSizeClass,
            "shrink-0 text-arena-fg-secondary",
            busy && "animate-spin motion-reduce:animate-none"
          )}
          aria-hidden="true"
        />
      ) : (
        <Download
          className={cn(iconSizeClass, "shrink-0")}
          aria-hidden="true"
        />
      )}
      <span>{buttonText}</span>
      {isMirrored && (
        <MirroredStatusBadge
          mode={syncMode}
          compact={compactBadge}
          className="border border-arena-border bg-arena-surface px-1.5 py-0.5 text-[10px] font-medium leading-none text-arena-fg-muted"
        />
      )}
    </button>
  );
}

export interface RefreshMirroredChannelResult {
  ok: boolean;
  status: number;
  message?: string;
  error?: string;
}

/**
 * Refreshes an already-mirrored Are.na channel via `/api/channels/[slug]/refresh`,
 * falling back to `/api/bridge/sync` if a freshly queued channel has not yet
 * materialized its local database row.
 */
export async function refreshMirroredChannelFromArena(params: {
  localSlug?: string | null;
  arenaSlug?: string | null;
  ownerUsername?: string | null;
  title?: string | null;
}): Promise<RefreshMirroredChannelResult> {
  const targetSlug = (params.localSlug || params.arenaSlug || "").trim();
  if (!targetSlug) {
    return {
      ok: false,
      status: 400,
      error: "Missing channel slug to refresh.",
    };
  }

  try {
    const res = await fetch(
      `/api/channels/${encodeURIComponent(targetSlug)}/refresh`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ownerHint: params.ownerUsername || undefined,
        }),
      }
    );

    if (res.status === 401) {
      return {
        ok: false,
        status: 401,
        error: "Sign in to refresh mirrored channels.",
      };
    }

    const payload = await safeReadJson<{
      refreshSummary?: { message?: string };
      error?: string;
    }>(res);

    if (res.ok) {
      invalidateRouteCache("/api/channels");
      invalidateRouteCache("/api/feed");
      invalidateRouteCache("/api/users");
      invalidateRouteCache("/api/arena/following");
      invalidateRouteCache("/api/arena/groups");
      invalidateRouteCache("/api/search");
      return {
        ok: true,
        status: res.status,
        message:
          payload?.refreshSummary?.message ||
          `Refreshed “${params.title || targetSlug}” from Are.na.`,
      };
    }

    // If the channel was just queued in-session and isn't in local DB yet,
    // fall back to /api/bridge/sync.
    if (res.status === 404 || res.status === 400) {
      const fallbackSlug = (params.arenaSlug || targetSlug).trim();
      const channelInput = params.ownerUsername
        ? `${params.ownerUsername}/${fallbackSlug}`
        : fallbackSlug;
      const syncRes = await fetch("/api/bridge/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channelInput,
          syncMode: "pull_mirror",
        }),
      });
      const syncPayload = await safeReadJson<{ error?: string }>(syncRes);
      if (syncRes.ok) {
        invalidateRouteCache("/api/channels");
        invalidateRouteCache("/api/users");
        invalidateRouteCache("/api/arena/following");
        invalidateRouteCache("/api/arena/groups");
        invalidateRouteCache("/api/search");
        return {
          ok: true,
          status: syncRes.status,
          message: `Queued fresh mirror sync for “${params.title || fallbackSlug}”.`,
        };
      }
      return {
        ok: false,
        status: syncRes.status,
        error: syncPayload?.error ?? payload?.error ?? "Unable to refresh mirror.",
      };
    }

    return {
      ok: false,
      status: res.status,
      error: payload?.error ?? "Unable to refresh mirrored channel.",
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: "Network error while refreshing mirrored channel.",
    };
  }
}
