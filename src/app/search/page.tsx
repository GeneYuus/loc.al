import { Suspense } from "react";
import { SearchWorkspace } from "@/components/SearchWorkspace";

export default function SearchPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-arena-bg px-6 py-16 text-center text-sm text-arena-fg-muted">
          Loading search...
        </div>
      }
    >
      <SearchWorkspace />
    </Suspense>
  );
}
