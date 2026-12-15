"use client";

import React, { useState } from "react";
import { Check, ChevronLeft, ChevronRight, Link2 } from "lucide-react";
import { buildPageRange } from "@/lib/pagination";
import { cn } from "@/lib/utils";

export interface PaginationBarProps {
  page: number;
  totalPages: number;
  totalItems?: number;
  itemLabel?: string;
  onPageChange: (nextPage: number) => void;
  getPageHref?: (page: number) => string;
  showCopyLink?: boolean;
  className?: string;
}

/**
 * Quiet, Are.na-monochrome enumerated pagination bar (`← Prev  1  2  3  Next →`)
 * with optional one-click copy of the current page's internal URL.
 */
export function PaginationBar({
  page,
  totalPages,
  totalItems,
  itemLabel = "items",
  onPageChange,
  getPageHref,
  showCopyLink = true,
  className,
}: PaginationBarProps) {
  const [copied, setCopied] = useState(false);

  if (totalPages <= 1 && !showCopyLink) {
    return null;
  }

  const tokens = buildPageRange(page, Math.max(1, totalPages), 1);

  const handleCopyCurrentUrl = async () => {
    if (typeof window === "undefined") return;
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback: ignore if clipboard permission denied
    }
  };

  const handleLinkClick = (
    event: React.MouseEvent<HTMLAnchorElement>,
    targetPage: number
  ) => {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    if (targetPage !== page && targetPage >= 1 && targetPage <= totalPages) {
      onPageChange(targetPage);
    }
  };

  return (
    <nav
      aria-label="Pagination"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 border-t border-arena-border pt-4 text-xs text-arena-fg-muted",
        className
      )}
    >
      <div className="flex items-center gap-3">
        <span className="arena-mono-axis tabular-nums">
          Page {page} of {Math.max(1, totalPages)}
          {typeof totalItems === "number"
            ? ` · ${totalItems} ${itemLabel}`
            : ""}
        </span>

        {showCopyLink && (
          <button
            type="button"
            onClick={() => void handleCopyCurrentUrl()}
            className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-arena-fg-muted transition-colors hover:text-arena-fg"
            title="Copy internal link to this page"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-arena-open-fg" aria-hidden="true" />
                <span className="text-arena-open-fg">Link copied</span>
              </>
            ) : (
              <>
                <Link2 className="h-3 w-3" aria-hidden="true" />
                <span>Copy page link</span>
              </>
            )}
          </button>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex flex-wrap items-center gap-1">
          {getPageHref && page > 1 ? (
            <a
              href={getPageHref(page - 1)}
              onClick={(e) => handleLinkClick(e, page - 1)}
              className="inline-flex items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border px-2.5 py-1 text-xs text-arena-fg transition-colors hover:border-arena-border-strong"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Prev</span>
            </a>
          ) : (
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => onPageChange(page - 1)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border px-2.5 py-1 text-xs text-arena-fg transition-colors hover:border-arena-border-strong disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Prev</span>
            </button>
          )}

          {tokens.map((token, idx) =>
            token === "ellipsis" ? (
              <span
                key={`ellipsis-${idx}`}
                aria-hidden="true"
                className="px-1.5 text-arena-fg-subtle"
              >
                …
              </span>
            ) : getPageHref ? (
              <a
                key={token}
                href={getPageHref(token)}
                onClick={(e) => handleLinkClick(e, token)}
                aria-current={token === page ? "page" : undefined}
                className={cn(
                  "arena-mono-axis inline-flex min-w-[28px] items-center justify-center rounded-[var(--arena-radius-1)] border px-2 py-1 text-xs tabular-nums transition-colors",
                  token === page
                    ? "border-arena-fg bg-arena-fg font-medium text-arena-bg"
                    : "border-transparent text-arena-fg-secondary hover:border-arena-border hover:text-arena-fg"
                )}
              >
                {token}
              </a>
            ) : (
              <button
                key={token}
                type="button"
                aria-current={token === page ? "page" : undefined}
                onClick={() => {
                  if (token !== page) onPageChange(token);
                }}
                className={cn(
                  "arena-mono-axis inline-flex min-w-[28px] cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border px-2 py-1 text-xs tabular-nums transition-colors",
                  token === page
                    ? "border-arena-fg bg-arena-fg font-medium text-arena-bg"
                    : "border-transparent text-arena-fg-secondary hover:border-arena-border hover:text-arena-fg"
                )}
              >
                {token}
              </button>
            )
          )}

          {getPageHref && page < totalPages ? (
            <a
              href={getPageHref(page + 1)}
              onClick={(e) => handleLinkClick(e, page + 1)}
              className="inline-flex items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border px-2.5 py-1 text-xs text-arena-fg transition-colors hover:border-arena-border-strong"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : (
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => onPageChange(page + 1)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-[var(--arena-radius-1)] border border-arena-border px-2.5 py-1 text-xs text-arena-fg transition-colors hover:border-arena-border-strong disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </nav>
  );
}
