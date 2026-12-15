"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { glassPopoverVariants } from "@/lib/motion";
import { cn } from "@/lib/utils";

export interface QuietInfoPopoverProps {
  label: string;
  title?: string;
  items: ReadonlyArray<string>;
  align?: "left" | "right";
  className?: string;
}

/**
 * Quiet inline `?` disclosure popover for technical settings that need brief
 * verification context (e.g. Auto-Prune 4-check SHA-256 gate, Twilight solar
 * clock schedule) without adding permanent explanatory prose to the canvas.
 */
export function QuietInfoPopover({
  label,
  title,
  items,
  align = "left",
  className,
}: QuietInfoPopoverProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <span ref={rootRef} className={cn("relative inline-flex items-center", className)}>
      <button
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

      <AnimatePresence>
        {open && (
          <LiquidGlassSurface
            id={popoverId}
            variant="popover"
            role="tooltip"
            variants={glassPopoverVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className={cn(
              "arena-liquid-glass-subtle absolute top-full z-[50] mt-2 w-64 rounded-xl p-3 text-left text-[0.78125rem] leading-snug text-arena-fg-secondary",
              align === "right" ? "right-0" : "left-0"
            )}
          >
            {title && (
              <p className="mb-1.5 text-[0.75rem] font-medium text-arena-fg">
                {title}
              </p>
            )}
            <ul className="space-y-1">
              {items.map((item) => (
                <li key={item} className="arena-mono-axis text-[0.75rem] text-arena-fg-secondary">
                  {item}
                </li>
              ))}
            </ul>
          </LiquidGlassSurface>
        )}
      </AnimatePresence>
    </span>
  );
}
