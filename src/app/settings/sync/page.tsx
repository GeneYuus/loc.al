import { Suspense } from "react";
import { SyncSettingsWorkspace } from "@/components/SyncSettingsWorkspace";

export const metadata = {
  title: "Sync & Archive · loc.al",
  description:
    "Manage bidirectional Are.na account sync, channel sync modes, rate limits, conflicts, and your local-only archive vault.",
};

export default function SyncSettingsPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-arena-bg px-6 py-16 text-center text-sm text-arena-fg-muted">
          Loading sync dashboard…
        </div>
      }
    >
      <SyncSettingsWorkspace />
    </Suspense>
  );
}
