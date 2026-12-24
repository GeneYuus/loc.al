"use client";

import React, { useEffect } from "react";
import { AlertTriangle, ArrowLeft, RefreshCw } from "lucide-react";
import "./globals.css";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[loc.al] global error boundary:", error);
  }, [error]);

  const message =
    error?.message?.trim() || "An unexpected application error occurred.";

  return (
    <html lang="en">
      <body className="min-h-screen bg-arena-bg text-arena-fg antialiased">
        <main className="mx-auto flex min-h-screen max-w-[1440px] items-center justify-center px-4 py-12 sm:px-6">
          <section
            role="alert"
            className="w-full max-w-md rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-8"
          >
            <div className="flex items-center gap-2 text-xs text-arena-fg-muted">
              <AlertTriangle
                className="h-3.5 w-3.5 text-arena-private-fg"
                aria-hidden="true"
              />
              <span className="arena-mono-axis">loc.al · Recovery</span>
            </div>

            <h1 className="mt-3 text-lg font-medium tracking-tight text-arena-fg">
              Application interrupted
            </h1>

            <p className="arena-wrap-anywhere mt-2 text-[13px] leading-relaxed text-arena-fg-secondary">
              {message}
            </p>

            {error?.digest && (
              <p className="arena-mono-axis mt-3 text-xs text-arena-fg-subtle">
                Ref {error.digest}
              </p>
            )}

            <div className="mt-6 flex flex-wrap items-center gap-2.5 border-t border-arena-border pt-5">
              <button
                type="button"
                onClick={() => reset()}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3.5 text-[13px] font-medium text-arena-bg transition-opacity hover:opacity-90"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Try again</span>
              </button>

              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a
                href="/"
                className="inline-flex h-9 items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3.5 text-[13px] font-medium text-arena-fg transition-colors hover:border-arena-border-strong"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Return to Feed</span>
              </a>
            </div>
          </section>
        </main>
      </body>
    </html>
  );
}
