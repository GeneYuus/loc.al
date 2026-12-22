"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, RefreshCw } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { toMediaUrl } from "@/lib/media-url";
import { invalidateRouteCache, safeReadJson } from "@/lib/route-cache";
import type { ArenaConnectionSummary, UserSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

function resolveSettingsAvatarSrc(
  avatarPath: string | null | undefined
): string | null {
  if (!avatarPath) return null;
  return avatarPath.startsWith("http") ? avatarPath : toMediaUrl(avatarPath);
}

function MirroredIdentityAvatar({
  src,
  label,
}: {
  src: string | null;
  label: string;
}) {
  const [failed, setFailed] = useState(false);
  const initials = (label.trim().slice(0, 2) || "L").toUpperCase();

  if (!src || failed) {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-arena-border bg-arena-surface text-xs font-medium text-arena-fg-secondary"
      >
        {initials}
      </span>
    );
  }

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={label}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="h-11 w-11 shrink-0 rounded-full border border-arena-border bg-arena-surface object-cover"
    />
  );
}

export function GeneralProfileSection() {
  const { authenticated, user, arenaConnection, applyAuthSnapshot } = useAuth();

  const [fullNameDraft, setFullNameDraft] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [syncingProfile, setSyncingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const isArenaConnected = Boolean(arenaConnection?.connected);
  const fullName = fullNameDraft ?? user?.fullName ?? "";
  const avatarSrc = resolveSettingsAvatarSrc(user?.avatarPath);
  const displayLabel = user?.fullName || user?.username || "Account";

  const handleSaveLocalDisplayName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authenticated || !user) return;
    setSavingProfile(true);
    setProfileError(null);
    setProfileNotice(null);

    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: fullName.trim() || null,
        }),
      });
      const data = await safeReadJson<{
        owner?: UserSummary;
        user?: UserSummary;
        error?: string;
      }>(res);
      const updatedUser = data?.user ?? data?.owner;
      if (!res.ok || !updatedUser) {
        setProfileError(data?.error ?? "Unable to update profile.");
        return;
      }
      applyAuthSnapshot({ user: updatedUser });
      invalidateRouteCache("/api/users");
      setFullNameDraft(null);
      setProfileNotice("Display name updated.");
    } catch {
      setProfileError("Network error while saving profile.");
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSyncFromArena = async () => {
    if (!authenticated || !user || syncingProfile) return;
    setSyncingProfile(true);
    setProfileError(null);
    setProfileNotice(null);

    try {
      const res = await fetch("/api/auth/arena/refresh-profile", {
        method: "POST",
      });
      const data = await safeReadJson<{
        user?: UserSummary;
        arenaConnection?: ArenaConnectionSummary | null;
        error?: string;
      }>(res);

      if (!res.ok || !data?.user) {
        setProfileError(data?.error ?? "Unable to sync profile from Are.na.");
        return;
      }

      applyAuthSnapshot({
        user: data.user,
        ...(data.arenaConnection !== undefined
          ? { arenaConnection: data.arenaConnection }
          : {}),
      });
      invalidateRouteCache("/api/users");
      setProfileNotice("Synced just now");
    } catch {
      setProfileError("Network error while syncing profile from Are.na.");
    } finally {
      setSyncingProfile(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="arena-settings-heading">Profile</h2>
      </div>

      {!authenticated || !user ? (
        <div className="arena-settings-card flex-col items-start sm:flex-row sm:items-center">
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-medium text-arena-fg">
              Sign in to manage your profile
            </p>
            <p className="text-xs text-arena-fg-muted">
              Guest browsing is always open. Sign in with an Are.na token to mirror your profile and channels.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Link
              href="/login"
              className="arena-settings-btn border border-arena-fg bg-arena-fg text-arena-bg"
            >
              Sign in
            </Link>
            <Link
              href="/setup"
              className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
            >
              Setup
            </Link>
          </div>
        </div>
      ) : isArenaConnected ? (
        <div className="arena-settings-card flex-col items-stretch justify-start gap-4">
          <div className="flex min-w-0 items-start gap-3.5">
            <MirroredIdentityAvatar
              key={avatarSrc ?? "initials"}
              src={avatarSrc}
              label={displayLabel}
            />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <p className="truncate text-sm font-medium text-arena-fg">
                  {displayLabel}
                </p>
                <span className="arena-mono-axis truncate text-xs text-arena-fg-muted">
                  @{user.username}
                </span>
              </div>
              {user.bio && (
                <p className="line-clamp-2 text-xs leading-relaxed text-arena-fg-secondary">
                  {user.bio}
                </p>
              )}
              <p className="arena-mono-axis text-[11px] text-arena-fg-muted">
                Mirrored from Are.na
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 border-t border-arena-border pt-3">
            <button
              type="button"
              disabled={syncingProfile}
              onClick={() => void handleSyncFromArena()}
              className="arena-settings-btn whitespace-nowrap border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5 shrink-0",
                  syncingProfile && "animate-spin motion-reduce:animate-none"
                )}
                aria-hidden="true"
              />
              <span>{syncingProfile ? "Syncing…" : "Sync from Are.na"}</span>
            </button>
            <a
              href="https://www.are.na/settings"
              target="_blank"
              rel="noopener noreferrer"
              className="arena-settings-btn whitespace-nowrap border border-arena-border bg-arena-bg text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
            >
              <span>Edit on Are.na</span>
              <ArrowUpRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </a>
            {profileNotice && (
              <span className="text-xs text-arena-open-fg">{profileNotice}</span>
            )}
          </div>

          {profileError && (
            <p role="alert" className="text-xs text-arena-private-fg">
              {profileError}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-4 border-t border-arena-border pt-3 text-xs">
            <Link
              href={`/${encodeURIComponent(user.username)}`}
              className="inline-flex items-center gap-1 text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
            >
              <span>View profile</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
            <Link
              href={`/${encodeURIComponent(user.username)}/following`}
              className="text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
            >
              Following
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <form onSubmit={handleSaveLocalDisplayName} className="space-y-4">
            <div className="space-y-2">
              <label
                htmlFor="settings-full-name"
                className="arena-settings-label"
              >
                Display Name
              </label>
              <input
                id="settings-full-name"
                type="text"
                value={fullName}
                onChange={(e) => setFullNameDraft(e.target.value)}
                placeholder="Your display name"
                className="arena-settings-input"
              />
              <p className="text-xs text-arena-fg-muted">
                Connect an Are.na token below to mirror your Are.na avatar, bio, and handle automatically.
              </p>
            </div>

            {profileNotice && (
              <p className="text-xs text-arena-open-fg">{profileNotice}</p>
            )}
            {profileError && (
              <p role="alert" className="text-xs text-arena-private-fg">
                {profileError}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 text-xs">
                <Link
                  href={`/${encodeURIComponent(user.username)}`}
                  className="inline-flex items-center gap-1 text-arena-fg-muted hover:text-arena-fg hover:underline"
                >
                  <span>View profile</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
                <Link
                  href={`/${encodeURIComponent(user.username)}/following`}
                  className="text-arena-fg-muted hover:text-arena-fg hover:underline"
                >
                  Following
                </Link>
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="arena-settings-btn border border-arena-fg bg-arena-fg text-arena-bg"
              >
                {savingProfile ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
