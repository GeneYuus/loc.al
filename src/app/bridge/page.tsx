import React, { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ArenaHubWorkspace } from "@/components/ArenaHubWorkspace";

export const metadata: Metadata = {
  title: "Are.na Browse & Mirror · loc.al",
  description:
    "Inspect Are.na channels, users, and blocks and mirror them directly into your local loc.al archive.",
};

interface BridgePageProps {
  searchParams: Promise<{ tab?: string | string[] }>;
}

export default async function BridgePage({ searchParams }: BridgePageProps) {
  const params = await searchParams;
  const rawTab = Array.isArray(params.tab) ? params.tab[0] : params.tab;

  if (rawTab === "sync") {
    redirect("/settings#autopilot");
  }
  if (rawTab === "storage" || rawTab === "quota") {
    redirect("/settings#auto-prune");
  }

  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-arena-bg text-sm text-arena-fg-muted">
          Loading Are.na browse…
        </div>
      }
    >
      <ArenaHubWorkspace />
    </Suspense>
  );
}
