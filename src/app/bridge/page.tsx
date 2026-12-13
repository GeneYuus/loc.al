import React, { Suspense } from "react";
import { BridgeWorkspace } from "@/components/BridgeWorkspace";

export default function BridgePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-arena-bg text-sm text-arena-fg-muted">
          Loading Are.na Bridge...
        </div>
      }
    >
      <BridgeWorkspace />
    </Suspense>
  );
}
