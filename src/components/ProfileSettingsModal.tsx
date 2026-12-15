"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { ArrowRight, Moon, Sun, User, X } from "lucide-react";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import { useTheme } from "@/hooks/use-theme";
import { backdropVariants, glassModalVariants } from "@/lib/motion";
import type { UserSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface ProfileSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onProfileUpdated?: (user: UserSummary) => void;
}

export function ProfileSettingsModal({
  open,
  onClose,
  onProfileUpdated,
}: ProfileSettingsModalProps) {
  const { theme, toggleTheme } = useTheme();
  const [user, setUser] = useState<UserSummary | null>(null);
  const [fullName, setFullName] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useModalAccessibility({
    containerRef: dialogRef,
    open,
    onClose,
  });

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    fetch("/api/profile", { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as {
          user?: UserSummary;
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok || !data.user) {
          setError(data.error ?? "Unable to load profile.");
          return;
        }
        setError(null);
        setUser(data.user);
        setFullName(data.user.fullName ?? "");
      })
      .catch(() => {
        if (!cancelled) {
          setError("Unable to reach /api/profile.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoaded(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setSavedNotice(false);

    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName: fullName.trim() || null }),
      });
      const data = (await res.json()) as {
        user?: UserSummary;
        error?: string;
      };
      if (!res.ok || !data.user) {
        setError(data.error ?? "Failed to update profile.");
        return;
      }
      setUser(data.user);
      setFullName(data.user.fullName ?? "");
      setSavedNotice(true);
      onProfileUpdated?.(data.user);
      window.setTimeout(() => setSavedNotice(false), 2000);
    } catch {
      setError("Network error while saving profile.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="profile-settings-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="profile-settings-heading"
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="arena-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <LiquidGlassSurface
            ref={dialogRef}
            variant="modal"
            variants={glassModalVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="arena-liquid-glass max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl text-arena-fg"
          >
        <div className="flex items-center justify-between border-b border-arena-border px-5 py-4">
          <div className="flex items-center gap-2">
            <User className="h-4 w-4 text-arena-fg-muted" aria-hidden="true" />
            <h2
              id="profile-settings-heading"
              className="text-sm font-medium text-arena-fg"
            >
              Profile &amp; Preferences
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile settings"
            className="cursor-pointer rounded-[3px] p-1 text-arena-fg-muted transition-colors hover:bg-arena-surface hover:text-arena-fg"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="divide-y divide-arena-border">
          {/* Local Owner Profile Form */}
          <form onSubmit={handleSubmit} className="space-y-4 p-5">
            {!loaded ? (
              <p className="text-xs text-arena-fg-muted">Loading profile...</p>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-medium text-arena-fg-secondary">
                      Local Owner Handle
                    </p>
                    <p className="arena-mono-axis mt-0.5 text-sm text-arena-fg">
                      @{user?.username ?? "local"}
                    </p>
                  </div>
                  <Link
                    href={`/${encodeURIComponent(user?.username ?? "local")}`}
                    onClick={onClose}
                    className="inline-flex items-center gap-1 rounded-[3px] border border-arena-border bg-arena-surface px-2.5 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
                  >
                    <span>Profile Index</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="profile-display-name"
                    className="block text-xs font-medium text-arena-fg-secondary"
                  >
                    Display Name
                  </label>
                  <input
                    id="profile-display-name"
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Local Archivist"
                    maxLength={120}
                    className="w-full rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
                  />
                </div>

                {error && (
                  <p role="alert" className="text-xs text-arena-private-fg">
                    {error}
                  </p>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-arena-open-fg">
                    {savedNotice ? "Profile saved" : ""}
                  </span>
                  <button
                    type="submit"
                    disabled={saving}
                    className="cursor-pointer rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-60"
                  >
                    {saving ? "Saving..." : "Save profile"}
                  </button>
                </div>
              </>
            )}
          </form>

          {/* Appearance Preference */}
          <div className="space-y-2.5 p-5">
            <p className="text-xs font-medium text-arena-fg-secondary">
              Appearance
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  if (theme !== "light") toggleTheme();
                }}
                className={cn(
                  "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[3px] border px-3 py-2 text-xs font-medium transition-colors",
                  theme === "light"
                    ? "border-arena-fg bg-arena-fg text-arena-bg"
                    : "border-arena-border bg-arena-bg text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Light</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (theme !== "dark") toggleTheme();
                }}
                className={cn(
                  "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[3px] border px-3 py-2 text-xs font-medium transition-colors",
                  theme === "dark"
                    ? "border-arena-fg bg-arena-fg text-arena-bg"
                    : "border-arena-border bg-arena-bg text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Dark</span>
              </button>
            </div>
          </div>

          {/* Workspace Shortcuts */}
          <div className="space-y-2 p-5">
            <p className="text-xs font-medium text-arena-fg-secondary">
              Archive Tools
            </p>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <Link
                href="/bridge"
                onClick={onClose}
                className="rounded-[3px] border border-arena-border bg-arena-surface px-3 py-2 text-center font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
              >
                Are.na Bridge
              </Link>
              <Link
                href="/search"
                onClick={onClose}
                className="rounded-[3px] border border-arena-border bg-arena-surface px-3 py-2 text-center font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
              >
                Search
              </Link>
              <Link
                href="/tokens"
                onClick={onClose}
                className="rounded-[3px] border border-arena-border bg-arena-surface px-3 py-2 text-center font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
              >
                Tokens
              </Link>
            </div>
          </div>
        </div>
          </LiquidGlassSurface>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
