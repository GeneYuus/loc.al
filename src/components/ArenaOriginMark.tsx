"use client";

import React from "react";
import { isSafeHttpUrl } from "@/lib/media-url";
import { cn } from "@/lib/utils";

export interface ArenaOriginMarkProps {
  /** Optional external Are.na URL; renders an external link when valid http(s). */
  href?: string | null;
  /** When true, renders only the quiet `↗` arrow glyph (e.g., resting channel header metadata). */
  compact?: boolean;
  /** Optional explicit text override (defaults to "↗" when compact, "↗ Are.na" otherwise). */
  label?: string;
  title?: string;
  ariaLabel?: string;
  className?: string;
}

/**
 * Unified, quiet provenance mark for Are.na-bridged channels and blocks.
 * Replaces ad-hoc `↗ Are.na` spans across tables, search results, headers, and presentation views.
 */
export function ArenaOriginMark({
  href,
  compact = false,
  label: customLabel,
  title,
  ariaLabel,
  className,
}: ArenaOriginMarkProps) {
  const safeHref = href && isSafeHttpUrl(href) ? href : null;
  const label = customLabel ?? (compact ? "↗" : "↗ Are.na");
  const resolvedAriaLabel =
    ariaLabel ?? title ?? (compact ? "Linked to Are.na" : undefined);

  if (safeHref) {
    return (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        title={title}
        aria-label={resolvedAriaLabel}
        className={cn(
          "inline-flex items-center gap-0.5 text-arena-fg-secondary transition-colors hover:text-arena-fg hover:underline underline-offset-2",
          className
        )}
      >
        <span>{label}</span>
      </a>
    );
  }

  return (
    <span
      title={title}
      aria-label={resolvedAriaLabel}
      className={cn(
        "inline-flex items-center gap-0.5 text-arena-fg-muted",
        compact && "transition-colors hover:text-arena-fg",
        className
      )}
    >
      {label}
    </span>
  );
}
