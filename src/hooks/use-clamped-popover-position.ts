"use client";

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import {
  computeClampedPopoverPosition,
  type ClampedPopoverPosition,
  type PopoverSizeLike,
} from "@/lib/popover-position";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface UseClampedPopoverPositionOptions {
  open: boolean;
  enabled: boolean;
  triggerRef?: RefObject<HTMLElement | null>;
  popoverRef: RefObject<HTMLElement | null>;
  estimatedSize: PopoverSizeLike;
  align?: "start" | "end";
  gap?: number;
  padding?: number;
}

export function useClampedPopoverPosition({
  open,
  enabled,
  triggerRef,
  popoverRef,
  estimatedSize,
  align = "start",
  gap = 6,
  padding = 12,
}: UseClampedPopoverPositionOptions): ClampedPopoverPosition | null {
  const [position, setPosition] = useState<ClampedPopoverPosition | null>(null);
  const estWidth = estimatedSize.width;
  const estHeight = estimatedSize.height;

  useIsomorphicLayoutEffect(() => {
    if (!open || !enabled) {
      return;
    }

    const updatePosition = () => {
      const triggerEl = triggerRef?.current;
      if (!triggerEl || typeof window === "undefined") return;

      const triggerRect = triggerEl.getBoundingClientRect();
      const popRect = popoverRef.current?.getBoundingClientRect();
      const width = popRect && popRect.width > 0 ? popRect.width : estWidth;
      const height = popRect && popRect.height > 0 ? popRect.height : estHeight;

      const next = computeClampedPopoverPosition(
        triggerRect,
        { width, height },
        { width: window.innerWidth, height: window.innerHeight },
        padding,
        { align, gap }
      );

      setPosition((prev) =>
        prev &&
        prev.top === next.top &&
        prev.left === next.left &&
        prev.placement === next.placement &&
        prev.maxWidth === next.maxWidth
          ? prev
          : next
      );
    };

    updatePosition();
    const rafId = window.requestAnimationFrame(updatePosition);

    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && popoverRef.current) {
      resizeObserver = new ResizeObserver(updatePosition);
      resizeObserver.observe(popoverRef.current);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      resizeObserver?.disconnect();
    };
  }, [open, enabled, triggerRef, popoverRef, estWidth, estHeight, align, gap, padding]);

  return open && enabled ? position : null;
}
