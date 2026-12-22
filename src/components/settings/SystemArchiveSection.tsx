"use client";

import React from "react";
import Link from "next/link";
import { ArrowRight, Globe, HardDrive, Palette } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";

export function SystemArchiveSection() {
  const { authenticated, user } = useAuth();

  return (
    <div className="space-y-4">
      <h2 className="arena-settings-heading">Archive</h2>

      <div className="space-y-2.5">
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
      </div>

      <div className="arena-settings-card flex-col items-start gap-1">
        <p className="text-sm font-medium text-arena-fg">Session &amp; Backup</p>
        <p className="text-xs text-arena-fg-muted">
          {authenticated && user
            ? `Signed in as @${user.username}. Export any channel from its channel header menu; local vault files remain preserved across sessions.`
            : "Guest browsing is open. Sign in under Account & Are.na to sync private channels and manage your vault."}
        </p>
      </div>
    </div>
  );
}
