import React from "react";
import Link from "next/link";
import { ArrowLeft, Search } from "lucide-react";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-[1440px] items-center justify-center px-4 py-12 sm:px-6">
      <section className="w-full max-w-md rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-8">
        <p className="arena-mono-axis text-xs text-arena-fg-muted">
          loc.al · 404
        </p>

        <h1 className="mt-3 text-lg font-medium tracking-tight text-arena-fg">
          Page not found
        </h1>

        <p className="mt-2 text-[13px] leading-relaxed text-arena-fg-secondary">
          This route, channel, or profile does not exist locally.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-2.5 border-t border-arena-border pt-5">
          <Link
            href="/"
            className="inline-flex h-9 items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3.5 text-[13px] font-medium text-arena-bg transition-opacity hover:opacity-90"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Return to Feed</span>
          </Link>

          <Link
            href="/bridge"
            className="inline-flex h-9 items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Open Bridge</span>
          </Link>
        </div>
      </section>
    </main>
  );
}
