import React, { Suspense } from "react";
import { SettingsWorkspace } from "@/components/SettingsWorkspace";

export default function SettingsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-arena-bg text-sm text-arena-fg-muted">
          Loading settings...
        </div>
      }
    >
      <SettingsWorkspace />
    </Suspense>
  );
}
