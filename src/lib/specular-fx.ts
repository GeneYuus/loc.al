export interface SpecularMediaMatcher {
  matchMedia: (query: string) => { matches: boolean };
}

export interface SpecularRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SpecularCoords {
  xPct: number;
  yPct: number;
}

export interface AttachSpecularSheenOptions {
  enabled?: boolean;
  env?: SpecularMediaMatcher | null;
}

function resolveMediaMatcher(
  env?: SpecularMediaMatcher | null
): SpecularMediaMatcher | null {
  if (env && typeof env.matchMedia === "function") {
    return env;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    return window;
  }
  return null;
}

/**
 * Pointer specular sheen is strictly opt-in and enabled only on fine-pointer
 * desktop devices when neither reduced-motion nor reduced-transparency is active.
 */
export function supportsPointerSpecular(
  env?: SpecularMediaMatcher | null
): boolean {
  const matcher = resolveMediaMatcher(env);
  if (!matcher) return false;

  const hasFinePointer = matcher.matchMedia("(pointer: fine)").matches;
  if (!hasFinePointer) return false;

  const hoverNone = matcher.matchMedia("(hover: none)").matches;
  if (hoverNone) return false;

  const reducedMotion = matcher.matchMedia(
    "(prefers-reduced-motion: reduce)"
  ).matches;
  if (reducedMotion) return false;

  const reducedTransparency = matcher.matchMedia(
    "(prefers-reduced-transparency: reduce)"
  ).matches;
  if (reducedTransparency) return false;

  return true;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(100, Math.max(0, value));
  return Math.round(clamped * 100) / 100;
}

/**
 * Pure clamped [0, 100]% normalizer (2-decimal precision), safe for 0-sized rects.
 */
export function computeSpecularCoords(
  clientX: number,
  clientY: number,
  rect: SpecularRect
): SpecularCoords {
  if (
    !rect ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    !Number.isFinite(clientX) ||
    !Number.isFinite(clientY)
  ) {
    return { xPct: 50, yPct: 0 };
  }

  const rawX = ((clientX - rect.left) / rect.width) * 100;
  const rawY = ((clientY - rect.top) / rect.height) * 100;

  return {
    xPct: clampPercent(rawX),
    yPct: clampPercent(rawY),
  };
}

export function clearSpecularStyles(element: HTMLElement): void {
  element.removeAttribute("data-spec-reactive");
  element.style.removeProperty("--spec-x");
  element.style.removeProperty("--spec-y");
  element.style.removeProperty("--spec-active");
}

/**
 * rAF-throttled passive pointer specular sheen controller.
 * Writes --spec-x, --spec-y, --spec-active directly to element style
 * (0 React re-renders, 0 idle loops, caches rect on pointerenter).
 */
export function attachSpecularSheen(
  element: HTMLElement | null,
  options?: AttachSpecularSheenOptions
): () => void {
  if (!element) return () => {};

  if (
    options?.enabled === false ||
    !supportsPointerSpecular(options?.env ?? null)
  ) {
    clearSpecularStyles(element);
    return () => {};
  }

  element.setAttribute("data-spec-reactive", "true");
  element.style.setProperty("--spec-active", "0");

  let cachedRect: SpecularRect | null = null;
  let rafId: number | null = null;
  let pendingX = 0;
  let pendingY = 0;
  let active = false;

  const scheduleFrame =
    typeof window !== "undefined" &&
    typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame.bind(window)
      : (cb: FrameRequestCallback) => {
          cb(0);
          return 0;
        };

  const cancelFrame =
    typeof window !== "undefined" &&
    typeof window.cancelAnimationFrame === "function"
      ? window.cancelAnimationFrame.bind(window)
      : () => {};

  const flush = () => {
    rafId = null;
    if (!active) return;
    if (!cachedRect) {
      cachedRect = element.getBoundingClientRect();
    }
    const { xPct, yPct } = computeSpecularCoords(pendingX, pendingY, cachedRect);
    element.style.setProperty("--spec-x", `${xPct}%`);
    element.style.setProperty("--spec-y", `${yPct}%`);
    element.style.setProperty("--spec-active", "1");
  };

  const handlePointerEnter = (event: PointerEvent) => {
    if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") {
      return;
    }
    cachedRect = element.getBoundingClientRect();
    pendingX = event.clientX;
    pendingY = event.clientY;
    active = true;
    if (rafId === null) {
      rafId = scheduleFrame(flush);
    }
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") {
      return;
    }
    if (!cachedRect) {
      cachedRect = element.getBoundingClientRect();
    }
    pendingX = event.clientX;
    pendingY = event.clientY;
    active = true;
    if (rafId === null) {
      rafId = scheduleFrame(flush);
    }
  };

  const handlePointerLeave = () => {
    active = false;
    cachedRect = null;
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
    element.style.setProperty("--spec-active", "0");
  };

  element.addEventListener("pointerenter", handlePointerEnter, { passive: true });
  element.addEventListener("pointermove", handlePointerMove, { passive: true });
  element.addEventListener("pointerleave", handlePointerLeave, { passive: true });
  element.addEventListener("pointercancel", handlePointerLeave, { passive: true });

  return () => {
    active = false;
    cachedRect = null;
    if (rafId !== null) {
      cancelFrame(rafId);
      rafId = null;
    }
    element.removeEventListener("pointerenter", handlePointerEnter);
    element.removeEventListener("pointermove", handlePointerMove);
    element.removeEventListener("pointerleave", handlePointerLeave);
    element.removeEventListener("pointercancel", handlePointerLeave);
    clearSpecularStyles(element);
  };
}
