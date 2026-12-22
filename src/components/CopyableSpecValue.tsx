"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/utils";

export interface CopyableSpecValueProps {
  /** Full string copied to the clipboard and revealed on hover/focus. */
  value: string;
  /** Optional shortened display text (defaults to `value`). */
  displayText?: string;
  /** Optional semantic label for accessibility & tooltip header. */
  label?: string;
  className?: string;
}

interface TooltipCoords {
  left: number;
  top?: number;
  bottom?: number;
  maxWidth: number;
}

export function CopyableSpecValue({
  value,
  displayText,
  label,
  className,
}: CopyableSpecValueProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const [copied, setCopied] = useState(false);
  const [coords, setCoords] = useState<TooltipCoords | null>(null);

  const updateCoords = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const margin = 12;
    const maxWidth = Math.min(340, window.innerWidth - margin * 2);
    const left = Math.max(
      margin,
      Math.min(rect.right - maxWidth, window.innerWidth - maxWidth - margin)
    );
    const spaceAbove = rect.top;
    const preferAbove = spaceAbove >= 84;
    if (preferAbove) {
      setCoords({
        left,
        bottom: window.innerHeight - rect.top + 8,
        maxWidth,
      });
    } else {
      setCoords({
        left,
        top: rect.bottom + 8,
        maxWidth,
      });
    }
  }, []);

  useEffect(() => {
    if (!hovered) return;
    const onScrollOrResize = () => updateCoords();
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [hovered, updateCoords]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    if (!value) return;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else if (typeof document !== "undefined") {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.setAttribute("readonly", "true");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 1600);
    } catch {
      // Clipboard blocked by browser policy; keep quiet without alert
    }
  }, [value]);

  const showOpen = () => {
    updateCoords();
    setHovered(true);
  };

  const tooltipNode =
    hovered && coords && typeof document !== "undefined"
      ? createPortal(
          <div
            role="tooltip"
            style={{
              position: "fixed",
              left: `${coords.left}px`,
              top: coords.top !== undefined ? `${coords.top}px` : undefined,
              bottom:
                coords.bottom !== undefined ? `${coords.bottom}px` : undefined,
              maxWidth: `${coords.maxWidth}px`,
            }}
            className="arena-spec-surface arena-spec-popover pointer-events-none z-[85] rounded-[var(--arena-radius-1)] px-2.5 py-2 text-left text-[11px] leading-snug text-arena-fg"
          >
            {label && (
              <div className="mb-0.5 flex items-center justify-between gap-3 text-[10px] text-arena-fg-muted">
                <span>{label}</span>
                <span className="arena-mono-axis">
                  {copied ? "Copied" : "Click to copy"}
                </span>
              </div>
            )}
            <div className="arena-mono-axis arena-wrap-anywhere text-arena-fg">
              {value}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onMouseEnter={showOpen}
        onMouseLeave={() => setHovered(false)}
        onFocus={showOpen}
        onBlur={() => setHovered(false)}
        onClick={() => void handleCopy()}
        aria-label={
          label ? `Copy ${label}: ${value}` : `Copy ${value}`
        }
        className={cn(
          "group inline-flex max-w-full cursor-pointer items-center justify-end gap-1.5 rounded-[2px] px-1 py-0.5 text-right transition-colors hover:bg-arena-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-arena-focus",
          className
        )}
      >
        <span className="min-w-0 truncate">
          {copied ? "Copied" : (displayText ?? value)}
        </span>
        {copied ? (
          <Check
            className="h-3 w-3 shrink-0 text-arena-open-fg"
            aria-hidden="true"
          />
        ) : (
          <Copy
            className="h-3 w-3 shrink-0 text-arena-fg-subtle opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            aria-hidden="true"
          />
        )}
      </button>
      {tooltipNode}
    </>
  );
}
