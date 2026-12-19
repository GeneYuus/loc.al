export interface TriggerRectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface PopoverSizeLike {
  width: number;
  height: number;
}

export interface ViewportSizeLike {
  width: number;
  height: number;
}

export interface ClampedPopoverOptions {
  align?: "start" | "center" | "end";
  gap?: number;
  preferPlacement?: "bottom" | "top";
}

export interface ClampedPopoverPosition {
  top: number;
  left: number;
  placement: "bottom" | "top";
  maxWidth: number;
}

/**
 * Pure geometry helper that anchors a floating popover/menu to a trigger rect,
 * flips vertically when viewport space is insufficient, and clamps left/top
 * strictly inside [padding, viewport - size - padding].
 */
export function computeClampedPopoverPosition(
  triggerRect: TriggerRectLike,
  popoverSize: PopoverSizeLike,
  viewport: ViewportSizeLike,
  padding = 12,
  options?: ClampedPopoverOptions
): ClampedPopoverPosition {
  const safePadding = Math.max(0, Number.isFinite(padding) ? padding : 12);
  const gap = Math.max(0, Number.isFinite(options?.gap) ? (options?.gap ?? 6) : 6);
  const align = options?.align ?? "start";
  const preferPlacement = options?.preferPlacement ?? "bottom";

  const vw = Math.max(0, Number.isFinite(viewport.width) ? viewport.width : 0);
  const vh = Math.max(0, Number.isFinite(viewport.height) ? viewport.height : 0);
  const pw = Math.max(0, Number.isFinite(popoverSize.width) ? popoverSize.width : 0);
  const ph = Math.max(0, Number.isFinite(popoverSize.height) ? popoverSize.height : 0);

  const maxWidth = Math.max(0, vw - safePadding * 2);
  const effectiveWidth = Math.min(pw, maxWidth > 0 ? maxWidth : pw);

  const preferredLeft =
    align === "end"
      ? triggerRect.right - effectiveWidth
      : align === "center"
        ? triggerRect.left + triggerRect.width / 2 - effectiveWidth / 2
        : triggerRect.left;
  const maxLeft = Math.max(safePadding, vw - effectiveWidth - safePadding);
  const clampedLeft = Math.min(Math.max(preferredLeft, safePadding), maxLeft);

  const spaceBelow = vh - triggerRect.bottom - gap - safePadding;
  const spaceAbove = triggerRect.top - gap - safePadding;

  let placement: "bottom" | "top" = preferPlacement;
  let top: number;

  if (preferPlacement === "top") {
    if (spaceAbove >= ph || spaceAbove >= spaceBelow) {
      placement = "top";
      top = Math.max(safePadding, triggerRect.top - gap - ph);
    } else {
      placement = "bottom";
      const maxTop = Math.max(safePadding, vh - ph - safePadding);
      top = Math.min(Math.max(triggerRect.bottom + gap, safePadding), maxTop);
    }
  } else if (spaceBelow >= ph || spaceBelow >= spaceAbove) {
    placement = "bottom";
    const maxTop = Math.max(safePadding, vh - ph - safePadding);
    top = Math.min(Math.max(triggerRect.bottom + gap, safePadding), maxTop);
  } else {
    placement = "top";
    top = Math.max(safePadding, triggerRect.top - gap - ph);
  }

  return {
    top: Math.round(top),
    left: Math.round(clampedLeft),
    placement,
    maxWidth: Math.round(maxWidth),
  };
}
