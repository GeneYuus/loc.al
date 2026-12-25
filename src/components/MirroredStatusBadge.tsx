"use client";

import Link from "next/link";
import { Check } from "lucide-react";
import {
  formatMirroredStatusLabel,
  getMirroredStatusTitle,
} from "@/lib/mirrored-status";
import type { BridgeSyncMode } from "@/lib/types";
import { cn } from "@/lib/utils";

export { formatMirroredStatusLabel };

export interface MirroredStatusBadgeProps {
  mode?: BridgeSyncMode | null;
  compact?: boolean;
  href?: string;
  title?: string;
  countLabel?: string | null;
  className?: string;
}

/**
 * Quiet, pure-monochrome Are.na-native mirrored status indicator.
 * Renders as a link when `href` is provided, otherwise as an inline span.
 */
export function MirroredStatusBadge({
  mode,
  compact = false,
  href,
  title,
  countLabel,
  className,
}: MirroredStatusBadgeProps) {
  const label = formatMirroredStatusLabel(mode, compact);
  const resolvedTitle = title ?? getMirroredStatusTitle(mode);
  const baseClass = cn(
    "inline-flex items-center gap-1 rounded-[var(--arena-radius-1)] text-xs text-arena-fg-muted",
    href && "transition-colors hover:text-arena-fg hover:underline",
    className
  );

  const inner = (
    <>
      <Check className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{label}</span>
      {countLabel && (
        <span className="arena-mono-axis tabular-nums text-arena-fg-subtle">
          {countLabel}
        </span>
      )}
    </>
  );

  if (href) {
    return (
      <Link
        href={href}
        title={resolvedTitle}
        data-mirrored-badge="true"
        data-sync-mode={mode ?? "none"}
        className={baseClass}
      >
        {inner}
      </Link>
    );
  }

  return (
    <span
      title={resolvedTitle}
      data-mirrored-badge="true"
      data-sync-mode={mode ?? "none"}
      className={baseClass}
    >
      {inner}
    </span>
  );
}
