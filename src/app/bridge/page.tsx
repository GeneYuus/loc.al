import React, { Suspense } from "react";
import type { Metadata } from "next";
import { ArenaHubWorkspace } from "@/components/ArenaHubWorkspace";

export const metadata: Metadata = {
  title: "Are.na · loc.al",
  description:
    "Browse and mirror Are.na channels, manage bidirectional sync and followed mirrors, and control online quota and local discovery cache.",
};

export default function BridgePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-arena-bg text-sm text-arena-fg-muted">
          Loading Are.na hub…
        </div>
      }
    >
      <ArenaHubWorkspace />
    </Suspense>
  );
}
