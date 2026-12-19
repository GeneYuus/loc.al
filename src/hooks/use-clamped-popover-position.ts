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
  align?: "start" | "center" | "end";
  preferPlacement?: "bottom" | "top";
  gap?: number;
  padding?: number;
  matchTriggerWidth?: boolean;
}

export interface ClampedPopoverMeasurement extends ClampedPopoverPosition {
  triggerWidth: number;
}

export function useClampedPopoverPosition({
  open,
  enabled,
  triggerRef,
  popoverRef,
  estimatedSize,
  align = "start",
  preferPlacement = "bottom",
  gap = 6,
  padding = 12,
  matchTriggerWidth = false,
}: UseClampedPopoverPositionOptions): ClampedPopoverMeasurement | null {
  const [position, setPosition] = useState<ClampedPopoverMeasurement | null>(null);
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
      const width = matchTriggerWidth
        ? Math.max(triggerRect.width, estWidth)
        : popRect && popRect.width > 0
          ? popRect.width
          : estWidth;
      const height = popRect && popRect.height > 0 ? popRect.height : estHeight;

      const nextBase = computeClampedPopoverPosition(
        triggerRect,
        { width, height },
        { width: window.innerWidth, height: window.innerHeight },
        padding,
        { align, gap, preferPlacement }
      );
      const next: ClampedPopoverMeasurement = {
        ...nextBase,
        triggerWidth: Math.round(triggerRect.width),
      };

      setPosition((prev) =>
        prev &&
        prev.top === next.top &&
        prev.left === next.left &&
        prev.placement === next.placement &&
        prev.maxWidth === next.maxWidth &&
        prev.triggerWidth === next.triggerWidth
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
  }, [
    open,
    enabled,
    triggerRef,
    popoverRef,
    estWidth,
    estHeight,
    align,
    preferPlacement,
    gap,
    padding,
    matchTriggerWidth,
  ]);

  return open && enabled ? position : null;
}
