"use client";

import React, { useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { invalidateRouteCache, safeReadJson } from "@/lib/route-cache";
import type { UserSummary } from "@/lib/types";

export function GeneralProfileSection() {
  const { authenticated, user, applyAuthSnapshot } = useAuth();

  const [fullNameDraft, setFullNameDraft] = useState<string | null>(null);
  const [avatarPathDraft, setAvatarPathDraft] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const fullName = fullNameDraft ?? user?.fullName ?? "";
  const avatarPath = avatarPathDraft ?? user?.avatarPath ?? "";

  const handleSaveProfile = async (e: React.FormEvent) => {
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
          avatarPath: avatarPath.trim() || null,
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
      setAvatarPathDraft(null);
      setProfileNotice("Profile updated.");
    } catch {
      setProfileError("Network error while saving profile.");
    } finally {
      setSavingProfile(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="arena-settings-heading">General &amp; Profile</h2>
        {authenticated && user && (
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
        )}
      </div>

      {!authenticated || !user ? (
        <div className="arena-settings-card flex-col items-start sm:flex-row sm:items-center">
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-medium text-arena-fg">
              Sign in to manage your profile
            </p>
            <p className="text-xs text-arena-fg-muted">
              Guest browsing is always open. Sign in for private channels and Are.na sync.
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
      ) : (
        <form onSubmit={handleSaveProfile} className="space-y-5">
          <div className="space-y-2">
            <label htmlFor="settings-full-name" className="arena-settings-label">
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
          </div>

          <div className="space-y-2">
            <label htmlFor="settings-username" className="arena-settings-label">
              Username
            </label>
            <input
              id="settings-username"
              type="text"
              readOnly
              value={`@${user.username}${user.role === "admin" ? " · admin" : ""}`}
              className="arena-settings-input arena-mono-axis"
            />
          </div>

          <div className="space-y-2">
            <label htmlFor="settings-avatar-url" className="arena-settings-label">
              Avatar URL (optional)
            </label>
            <input
              id="settings-avatar-url"
              type="url"
              value={avatarPath}
              onChange={(e) => setAvatarPathDraft(e.target.value)}
              placeholder="https://..."
              className="arena-settings-input"
            />
          </div>

          {profileNotice && (
            <p className="text-xs text-arena-open-fg">{profileNotice}</p>
          )}
          {profileError && (
            <p role="alert" className="text-xs text-arena-private-fg">
              {profileError}
            </p>
          )}

          <div className="arena-settings-actions">
            <button
              type="submit"
              disabled={savingProfile}
              className="arena-settings-btn border border-arena-fg bg-arena-fg text-arena-bg"
            >
              {savingProfile ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
