import React, { Suspense } from "react";
import { OfflineVaultWorkspace } from "@/components/OfflineVaultWorkspace";

export const metadata = {
  title: "Offline View — loc.al",
  description:
    "Full local Are.na replication displaying locally mirrored channels, blocks, and SHA-256 verified pruned files with zero external API calls.",
};

export default function OfflinePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-arena-bg px-6 py-16 text-center text-sm text-arena-fg-muted">
          Loading local vault...
        </div>
      }
    >
      <OfflineVaultWorkspace />
    </Suspense>
  );
}
