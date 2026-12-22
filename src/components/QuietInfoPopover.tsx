"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence } from "motion/react";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { useClampedPopoverPosition } from "@/hooks/use-clamped-popover-position";
import {
  useExclusiveFloatingLayer,
  useIsClient,
} from "@/hooks/use-floating-layer";
import { glassPopoverVariants } from "@/lib/motion";
import { cn } from "@/lib/utils";

export interface QuietInfoPopoverProps {
  label: string;
  title?: string;
  items: ReadonlyArray<string>;
  align?: "left" | "right";
  className?: string;
}

const ESTIMATED_INFO_POPOVER_SIZE = { width: 256, height: 140 };

/**
 * Quiet inline `?` disclosure popover for technical settings that need brief
 * verification context (e.g. Auto-Prune 4-check SHA-256 gate, Twilight solar
 * clock schedule) without adding permanent explanatory prose to the canvas.
 * Portaled to document.body at z-[55] with viewport clamping and exclusive
 * floating-layer coordination so it never clips or stacks over other popovers.
 */
export function QuietInfoPopover({
  label,
  title,
  items,
  align = "left",
  className,
}: QuietInfoPopoverProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const isClient = useIsClient();

  const close = useCallback(() => setOpen(false), []);
  useExclusiveFloatingLayer(open, close);

  const clampedPos = useClampedPopoverPosition({
    open,
    enabled: isClient,
    triggerRef,
    popoverRef,
    estimatedSize: ESTIMATED_INFO_POPOVER_SIZE,
    align: align === "right" ? "end" : "start",
    gap: 8,
    padding: 12,
  });

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <span className={cn("relative inline-flex items-center", className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={popoverId}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className={cn(
          "arena-mono-axis inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full border text-[10px] leading-none transition-colors",
          open
            ? "border-arena-fg bg-arena-fg text-arena-bg"
            : "border-arena-border text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
        )}
      >
        ?
      </button>

      {isClient &&
        createPortal(
          <AnimatePresence>
            {open && (
              <LiquidGlassSurface
                key={popoverId}
                ref={popoverRef}
                id={popoverId}
                variant="popover"
                role="tooltip"
                variants={glassPopoverVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
                style={{
                  top: clampedPos ? clampedPos.top : -9999,
                  left: clampedPos ? clampedPos.left : -9999,
                  maxWidth: clampedPos ? clampedPos.maxWidth : undefined,
                  visibility: clampedPos ? "visible" : "hidden",
                }}
                className="fixed z-[55] w-64 rounded-xl p-3 text-left text-[0.78125rem] leading-snug text-arena-fg-secondary"
              >
                {title && (
                  <p className="mb-1.5 text-[0.75rem] font-medium text-arena-fg">
                    {title}
                  </p>
                )}
                <ul className="space-y-1">
                  {items.map((item) => (
                    <li
                      key={item}
                      className="arena-mono-axis break-all text-[0.75rem] text-arena-fg-secondary"
                    >
                      {item}
                    </li>
                  ))}
                </ul>
              </LiquidGlassSurface>
            )}
          </AnimatePresence>,
          document.body
        )}
    </span>
  );
}
