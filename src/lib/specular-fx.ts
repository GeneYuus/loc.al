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

/**
 * Frame-rate-independent critically-damped exponential interpolation (zero
 * overshoot, zero spring bounce). Ensures rapid pointer reversals or mid-fade
 * re-entries glide smoothly from the exact in-flight value without jumping.
 */
export function stepSpecularDamping(
  current: number,
  target: number,
  dtMs: number,
  halfLifeMs: number
): number {
  if (!Number.isFinite(current) || !Number.isFinite(target)) {
    return Number.isFinite(target) ? target : 0;
  }
  if (!Number.isFinite(halfLifeMs) || halfLifeMs <= 0) {
    return target;
  }
  const rawDt = Number.isFinite(dtMs) ? dtMs : 16;
  if (rawDt <= 0) {
    return current;
  }
  const safeDt = Math.min(64, rawDt);
  const factor = 1 - Math.exp((-Math.LN2 * safeDt) / halfLifeMs);
  return current + (target - current) * factor;
}

export function clearSpecularStyles(element: HTMLElement): void {
  element.removeAttribute("data-spec-reactive");
  element.style.removeProperty("--spec-x");
  element.style.removeProperty("--spec-y");
  element.style.removeProperty("--spec-active");
}

const POS_HALF_LIFE_MS = 52;
const ACTIVE_IN_HALF_LIFE_MS = 52;
const ACTIVE_OUT_HALF_LIFE_MS = 72;
const POS_EPSILON = 0.08;
const ACTIVE_EPSILON = 0.004;
const INVISIBLE_SNAP_THRESHOLD = 0.02;

/**
 * Self-terminating rAF-damped passive pointer specular sheen controller.
 * Writes --spec-x, --spec-y, --spec-active directly to element style
 * (0 React re-renders, 0 idle loops, caches rect on pointerenter).
 *
 * When the pointer exits and re-enters mid-fade (currentActive > 0.02),
 * coordinates glide smoothly from their live position to the new pointer
 * coordinates instead of teleporting across the surface.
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
  element.style.setProperty("--spec-x", "50%");
  element.style.setProperty("--spec-y", "0%");
  element.style.setProperty("--spec-active", "0");

  let cachedRect: SpecularRect | null = null;
  let rafId: number | null = null;
  let lastTimeMs: number | null = null;
  let hasEntered = false;

  let currentX = 50;
  let currentY = 0;
  let currentActive = 0;

  let targetX = 50;
  let targetY = 0;
  let targetActive = 0;

  const hasBrowserRaf =
    typeof window !== "undefined" &&
    typeof window.requestAnimationFrame === "function";

  const scheduleFrame = hasBrowserRaf
    ? window.requestAnimationFrame.bind(window)
    : (cb: FrameRequestCallback) => {
        cb(16);
        return 0;
      };

  const cancelFrame =
    typeof window !== "undefined" &&
    typeof window.cancelAnimationFrame === "function"
      ? window.cancelAnimationFrame.bind(window)
      : () => {};

  const writeVars = () => {
    element.style.setProperty("--spec-x", `${clampPercent(currentX)}%`);
    element.style.setProperty("--spec-y", `${clampPercent(currentY)}%`);
    const roundedActive = Math.round(Math.min(1, Math.max(0, currentActive)) * 1000) / 1000;
    element.style.setProperty("--spec-active", `${roundedActive}`);
  };

  const tick = (nowMs: number) => {
    rafId = null;
    const dtMs =
      lastTimeMs !== null && Number.isFinite(nowMs)
        ? Math.min(48, Math.max(4, nowMs - lastTimeMs))
        : 16;
    lastTimeMs = Number.isFinite(nowMs) ? nowMs : null;

    currentX = stepSpecularDamping(currentX, targetX, dtMs, POS_HALF_LIFE_MS);
    currentY = stepSpecularDamping(currentY, targetY, dtMs, POS_HALF_LIFE_MS);
    const activeHalfLife =
      targetActive > currentActive
        ? ACTIVE_IN_HALF_LIFE_MS
        : ACTIVE_OUT_HALF_LIFE_MS;
    currentActive = stepSpecularDamping(
      currentActive,
      targetActive,
      dtMs,
      activeHalfLife
    );

    const posSettled =
      Math.abs(currentX - targetX) < POS_EPSILON &&
      Math.abs(currentY - targetY) < POS_EPSILON;
    const activeSettled = Math.abs(currentActive - targetActive) < ACTIVE_EPSILON;

    if (posSettled && activeSettled) {
      currentX = targetX;
      currentY = targetY;
      currentActive = targetActive;
      lastTimeMs = null;
      writeVars();
      return;
    }

    writeVars();
    if (hasBrowserRaf) {
      rafId = scheduleFrame(tick);
    }
  };

  const ensureLoop = () => {
    if (rafId !== null) return;
    lastTimeMs = null;
    rafId = scheduleFrame(tick);
  };

  const handlePointerEnter = (event: PointerEvent) => {
    if (
      event.pointerType &&
      event.pointerType !== "mouse" &&
      event.pointerType !== "pen"
    ) {
      return;
    }
    cachedRect = element.getBoundingClientRect();
    const { xPct, yPct } = computeSpecularCoords(
      event.clientX,
      event.clientY,
      cachedRect
    );
    targetX = xPct;
    targetY = yPct;
    targetActive = 1;

    // Only snap origin when completely invisible; if re-entering mid-fade, glide smoothly
    if (!hasEntered || currentActive <= INVISIBLE_SNAP_THRESHOLD) {
      currentX = xPct;
      currentY = yPct;
      writeVars();
    }
    hasEntered = true;
    ensureLoop();
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (
      event.pointerType &&
      event.pointerType !== "mouse" &&
      event.pointerType !== "pen"
    ) {
      return;
    }
    if (!cachedRect) {
      cachedRect = element.getBoundingClientRect();
    }
    const { xPct, yPct } = computeSpecularCoords(
      event.clientX,
      event.clientY,
      cachedRect
    );
    targetX = xPct;
    targetY = yPct;
    targetActive = 1;
    hasEntered = true;
    ensureLoop();
  };

  const handlePointerLeave = () => {
    cachedRect = null;
    targetActive = 0;
    ensureLoop();
  };

  element.addEventListener("pointerenter", handlePointerEnter, {
    passive: true,
  });
  element.addEventListener("pointermove", handlePointerMove, { passive: true });
  element.addEventListener("pointerleave", handlePointerLeave, {
    passive: true,
  });
  element.addEventListener("pointercancel", handlePointerLeave, {
    passive: true,
  });

  return () => {
    cachedRect = null;
    lastTimeMs = null;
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
