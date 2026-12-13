import React, { Suspense } from "react";
import { HomeWorkspace } from "@/components/HomeWorkspace";

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-arena-bg text-sm text-arena-fg-muted">
          Loading loc.al...
        </div>
      }
    >
      <HomeWorkspace />
    </Suspense>
  );
}
