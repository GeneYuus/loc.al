"use client";

import React, { type RefObject } from "react";
import {
  ArrowRight,
  ExternalLink,
  GripVertical,
  MoreHorizontal,
} from "lucide-react";
import { cn } from "@/lib/utils";

export interface BlockHoverOverlayProps {
  /** Keeps overlay visible and interactive while a menu or connect popover is open. */
  active: boolean;
  draggable?: boolean;
  showMenuTrigger?: boolean;
  menuOpen?: boolean;
  menuTriggerRef?: RefObject<HTMLButtonElement | null>;
  onMenuToggle?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  connectTriggerRef?: RefObject<HTMLButtonElement | null>;
  onConnectToggle: (e: React.MouseEvent<HTMLButtonElement>) => void;
  authorLabel?: string | null;
  timestampLabel?: string | null;
  /** Optional direct borderless external link when a card has no overflow action menu. */
  externalHref?: string | null;
  externalTitle?: string;
  externalAriaLabel?: string;
}

/**
 * Unified minimal Are.na archival hover overlay shared across Channel, Home Feed,
 * and Explore block cards. Uses a symmetric, low-jerk opacity curve so moving the
 * pointer off and back onto a card mid-fade reverses fluidly without snapping.
 * Gates pointer events while opacity-0 so touch taps never hit invisible buttons
 * and stops keyboard propagation to parent card roles.
 */
export function BlockHoverOverlay({
  active,
  draggable = false,
  showMenuTrigger = false,
  menuOpen = false,
  menuTriggerRef,
  onMenuToggle,
  connectTriggerRef,
  onConnectToggle,
  authorLabel,
  timestampLabel,
  externalHref,
  externalTitle,
  externalAriaLabel,
}: BlockHoverOverlayProps) {
  const interactivePointerClass = active
    ? "pointer-events-auto"
    : "pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto";

  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-0 z-20 flex flex-col justify-between bg-gradient-to-b from-black/32 via-black/18 to-black/60 p-2.5 transition-opacity duration-[230ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
        active
          ? "opacity-100"
          : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
      )}
    >
      {/* Top row: borderless drag handle (left, manual mode only) & overflow / external trigger (right) */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center">
          {draggable && (
            <span
              title="Drag to reorder"
              aria-hidden="true"
              className={cn(
                interactivePointerClass,
                "hidden [@media(hover:hover)_and_(pointer:fine)]:inline-flex cursor-grab items-center justify-center p-1 text-white/80 transition-colors duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)] hover:text-white active:cursor-grabbing"
              )}
            >
              <GripVertical className="h-4 w-4" aria-hidden="true" />
            </span>
          )}
        </div>

        <div className="flex items-center">
          {showMenuTrigger && onMenuToggle ? (
            <button
              ref={menuTriggerRef}
              type="button"
              data-block-menu-trigger="true"
              aria-label="Block actions"
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              onKeyDown={(e) => e.stopPropagation()}
              onClick={onMenuToggle}
              className={cn(
                interactivePointerClass,
                "inline-flex min-h-[32px] min-w-[32px] cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] p-1 text-white/85 transition-colors duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)] hover:bg-black/25 hover:text-white"
              )}
            >
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : externalHref ? (
            <a
              href={externalHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              title={externalTitle}
              aria-label={externalAriaLabel}
              className={cn(
                interactivePointerClass,
                "inline-flex min-h-[32px] min-w-[32px] cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] p-1 text-white/85 transition-colors duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)] hover:bg-black/25 hover:text-white"
              )}
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          ) : null}
        </div>
      </div>

      {/* Bottom-center: restrained Are.na Connect trigger + quiet author & relative timestamp */}
      <div className="flex flex-col items-center gap-1 pb-0.5 text-center">
        <button
          ref={connectTriggerRef}
          type="button"
          data-connect-trigger="true"
          onKeyDown={(e) => e.stopPropagation()}
          onClick={onConnectToggle}
          className={cn(
            interactivePointerClass,
            "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[var(--arena-radius-1)] px-2.5 py-1 text-[13px] font-semibold tracking-tight text-white transition-[background-color,opacity] duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)] hover:bg-black/25"
          )}
        >
          <span>Connect</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {(authorLabel || timestampLabel) && (
          <div className="flex max-w-full flex-col items-center text-[11px] leading-snug text-white/80">
            {authorLabel && (
              <span className="max-w-full truncate">
                Added by {authorLabel}
              </span>
            )}
            {timestampLabel && (
              <span className="max-w-full truncate">{timestampLabel}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
