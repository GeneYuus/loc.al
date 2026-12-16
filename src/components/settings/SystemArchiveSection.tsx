"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Globe, HardDrive, LogOut, Palette } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

export function SystemArchiveSection() {
  const router = useRouter();
  const { authenticated, signOut } = useAuth();
  const [signingOut, setSigningOut] = useState(false);

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
      router.push("/");
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="space-y-4">
      <h2 className="arena-settings-heading">Archive &amp; Session</h2>

      <div className="space-y-2.5">
        <Link
          href="/tokens"
          className="arena-settings-card hover:border-arena-border-strong"
        >
          <div className="flex min-w-0 items-center gap-3">
            <Palette
              className="h-4 w-4 shrink-0 text-arena-fg-muted"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-sm font-medium text-arena-fg">Design Tokens</p>
              <p className="text-xs text-arena-fg-muted">
                Inspect live @aredotna/tokens palettes, typography, and spacing.
              </p>
            </div>
          </div>
          <ArrowRight
            className="h-4 w-4 shrink-0 text-arena-fg-muted"
            aria-hidden="true"
          />
        </Link>

        <Link
          href="/offline"
          className="arena-settings-card hover:border-arena-border-strong"
        >
          <div className="flex min-w-0 items-center gap-3">
            <HardDrive
              className="h-4 w-4 shrink-0 text-arena-fg-muted"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-sm font-medium text-arena-fg">Offline Vault</p>
              <p className="text-xs text-arena-fg-muted">
                Browse SHA-256 verified media, pruned files, and disk storage health.
              </p>
            </div>
          </div>
          <ArrowRight
            className="h-4 w-4 shrink-0 text-arena-fg-muted"
            aria-hidden="true"
          />
        </Link>

        <Link
          href="/bridge"
          className="arena-settings-card hover:border-arena-border-strong"
        >
          <div className="flex min-w-0 items-center gap-3">
            <Globe
              className="h-4 w-4 shrink-0 text-arena-fg-muted"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-sm font-medium text-arena-fg">
                Are.na Browse &amp; Mirror
              </p>
              <p className="text-xs text-arena-fg-muted">
                Inspect remote Are.na channels, users, and mirror blocks into loc.al.
              </p>
            </div>
          </div>
          <ArrowRight
            className="h-4 w-4 shrink-0 text-arena-fg-muted"
            aria-hidden="true"
          />
        </Link>
      </div>

      {authenticated && (
        <div className="arena-settings-card flex-col items-start sm:flex-row sm:items-center">
          <div className="min-w-0 space-y-0.5">
            <p className="text-sm font-medium text-arena-fg">Session</p>
            <p className="text-xs text-arena-fg-muted">
              Sign out of this browser. Your local archive and channels remain preserved.
            </p>
          </div>
          <button
            type="button"
            disabled={signingOut}
            onClick={() => void handleSignOut()}
            className="arena-settings-btn border border-arena-private-border bg-arena-bg text-arena-private-fg hover:bg-arena-private-bg"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{signingOut ? "Signing out…" : "Sign out"}</span>
          </button>
        </div>
      )}
    </div>
  );
}
