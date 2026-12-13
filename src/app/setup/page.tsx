import React, { Suspense } from "react";
import { SetupWorkspace } from "@/components/SetupWorkspace";

export const metadata = {
  title: "Setup · loc.al",
  description:
    "Optional account registration, Are.na OAuth or Personal Access Token connection, and workspace preferences.",
};

export default function SetupPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-arena-bg text-xs text-arena-fg-muted">
          Loading setup...
        </div>
      }
    >
      <SetupWorkspace />
    </Suspense>
  );
}
