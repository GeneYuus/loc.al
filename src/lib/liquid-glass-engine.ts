/**
 * Shared, zero-dependency, SSR-safe Native Lagless Liquid Glass optical ticker.
 *
 * Guarantees:
 * - Single shared requestAnimationFrame loop across all interactive surfaces.
 * - Frame-rate-independent exponential damping (60Hz–144Hz ProMotion) with dt <= 0.05s clamp.
 * - Calm-sleep hibernation: auto-cancels RAF once every subscribed surface settles (< 0.001).
 * - Passive touch/wheel scroll-yield gate: suspends specular updates for 120ms during scroll.
 * - Capability gate: returns a zero-overhead no-op controller on SSR, coarse touch devices
 *   (hover: none), prefers-reduced-motion: reduce, or prefers-reduced-transparency: reduce.
 */

export const MAX_DT_SECONDS = 0.05;
export const SETTLE_EPSILON = 0.001;
export const DEFAULT_DAMP_LAMBDA = 14;
export const SCROLL_YIELD_MS = 120;

export interface LiquidGlassSurfaceRegistration {
  element?: HTMLElement | null;
  onApply?: (xPct: number, yPct: number) => void;
  initialX?: number;
  initialY?: number;
  lambda?: number;
}

export interface LiquidGlassController {
  readonly isNoop: boolean;
  register(id: string, options: LiquidGlassSurfaceRegistration): () => void;
  setTarget(id: string, xPct: number, yPct: number): void;
  resetTarget(id: string, xPct?: number, yPct?: number): void;
  yieldOnTouchScroll(nowMs?: number): void;
  isHibernating(): boolean;
  isYielding(nowMs?: number): boolean;
  dispose(): void;
}

interface SurfaceState {
  element: HTMLElement | null;
  onApply?: (xPct: number, yPct: number) => void;
  currentX: number;
  currentY: number;
  targetX: number;
  targetY: number;
  lambda: number;
  settled: boolean;
}

export interface LiquidGlassTickerOptions {
  now?: () => number;
  requestFrame?: (callback: FrameRequestCallback) => number;
  cancelFrame?: (handle: number) => void;
  setTimeoutFn?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void;
  attachWindowListeners?: boolean;
  scrollYieldMs?: number;
}

/**
 * Frame-rate-independent exponential damping step.
 * Clamps dt to [0, MAX_DT_SECONDS] so background tab resumes never jump.
 */
export function dampStep(
  current: number,
  target: number,
  lambda: number = DEFAULT_DAMP_LAMBDA,
  dtSeconds: number = 1 / 60
): number {
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0 || lambda <= 0) {
    return current;
  }
  const clampedDt = Math.min(dtSeconds, MAX_DT_SECONDS);
  const alpha = 1 - Math.exp(-lambda * clampedDt);
  return current + (target - current) * alpha;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(100, Math.max(0, value));
}

export function canRunInteractiveLiquidGlass(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return false;
  }
  if (window.matchMedia("(prefers-reduced-transparency: reduce)").matches) {
    return false;
  }
  if (window.matchMedia("(hover: none)").matches) {
    return false;
  }
  if (!window.matchMedia("(pointer: fine)").matches) {
    return false;
  }
  return true;
}

export function createNoopLiquidGlassController(): LiquidGlassController {
  return {
    isNoop: true,
    register: () => () => {},
    setTarget: () => {},
    resetTarget: () => {},
    yieldOnTouchScroll: () => {},
    isHibernating: () => true,
    isYielding: () => false,
    dispose: () => {},
  };
}

export class LiquidGlassTicker implements LiquidGlassController {
  public readonly isNoop = false;

  private readonly surfaces = new Map<string, SurfaceState>();
  private readonly now: () => number;
  private readonly requestFrame: (callback: FrameRequestCallback) => number;
  private readonly cancelFrame: (handle: number) => void;
  private readonly setTimeoutFn: (
    callback: () => void,
    ms: number
  ) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (handle: ReturnType<typeof setTimeout>) => void;
  private readonly scrollYieldMs: number;

  private rafId: number | null = null;
  private lastTickMs: number | null = null;
  private yieldUntilMs = 0;
  private resumeTimerId: ReturnType<typeof setTimeout> | null = null;
  private listenersAttached = false;
  private disposed = false;

  private readonly handleScrollEvent = (): void => {
    this.yieldOnTouchScroll();
  };

  constructor(options: LiquidGlassTickerOptions = {}) {
    this.now =
      options.now ??
      (() =>
        typeof performance !== "undefined" && typeof performance.now === "function"
          ? performance.now()
          : Date.now());
    this.requestFrame =
      options.requestFrame ??
      ((cb) => {
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
          return window.requestAnimationFrame(cb);
        }
        return 0;
      });
    this.cancelFrame =
      options.cancelFrame ??
      ((id) => {
        if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
          window.cancelAnimationFrame(id);
        }
      });
    this.setTimeoutFn =
      options.setTimeoutFn ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
    this.clearTimeoutFn =
      options.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id));
    this.scrollYieldMs = options.scrollYieldMs ?? SCROLL_YIELD_MS;

    if (options.attachWindowListeners !== false && typeof window !== "undefined") {
      this.attachScrollListeners();
    }
  }

  private attachScrollListeners(): void {
    if (this.listenersAttached || typeof window === "undefined") return;
    const listenerOpts: AddEventListenerOptions = { passive: true };
    window.addEventListener("scroll", this.handleScrollEvent, listenerOpts);
    window.addEventListener("wheel", this.handleScrollEvent, listenerOpts);
    window.addEventListener("touchmove", this.handleScrollEvent, listenerOpts);
    this.listenersAttached = true;
  }

  private detachScrollListeners(): void {
    if (!this.listenersAttached || typeof window === "undefined") return;
    window.removeEventListener("scroll", this.handleScrollEvent);
    window.removeEventListener("wheel", this.handleScrollEvent);
    window.removeEventListener("touchmove", this.handleScrollEvent);
    this.listenersAttached = false;
  }

  public register(
    id: string,
    options: LiquidGlassSurfaceRegistration
  ): () => void {
    if (this.disposed) return () => {};
    const initialX = clampPct(options.initialX ?? 50);
    const initialY = clampPct(options.initialY ?? 0);
    const state: SurfaceState = {
      element: options.element ?? null,
      onApply: options.onApply,
      currentX: initialX,
      currentY: initialY,
      targetX: initialX,
      targetY: initialY,
      lambda: options.lambda ?? DEFAULT_DAMP_LAMBDA,
      settled: true,
    };
    this.surfaces.set(id, state);
    this.applyToSurface(state);

    return () => {
      this.surfaces.delete(id);
      if (!this.hasUnsettledSurfaces()) {
        this.hibernate();
      }
    };
  }

  public setTarget(id: string, xPct: number, yPct: number): void {
    if (this.disposed) return;
    const state = this.surfaces.get(id);
    if (!state) return;
    const nextX = clampPct(xPct);
    const nextY = clampPct(yPct);
    state.targetX = nextX;
    state.targetY = nextY;

    const dx = Math.abs(state.targetX - state.currentX);
    const dy = Math.abs(state.targetY - state.currentY);
    if (dx < SETTLE_EPSILON && dy < SETTLE_EPSILON) {
      state.currentX = state.targetX;
      state.currentY = state.targetY;
      state.settled = true;
      this.applyToSurface(state);
      return;
    }

    state.settled = false;
    this.wakeIfAllowed();
  }

  public resetTarget(id: string, xPct: number = 50, yPct: number = 0): void {
    this.setTarget(id, xPct, yPct);
  }

  /**
   * Pauses specular updates for `scrollYieldMs` (default 120ms) while the user
   * scrolls or wheels so scroll frame pacing remains locked to native refresh rate.
   */
  public yieldOnTouchScroll(nowMs?: number): void {
    if (this.disposed) return;
    const now = nowMs ?? this.now();
    this.yieldUntilMs = Math.max(this.yieldUntilMs, now + this.scrollYieldMs);

    // Immediately pause active RAF during scroll so zero extra frames run.
    this.hibernate();

    if (this.resumeTimerId !== null) {
      this.clearTimeoutFn(this.resumeTimerId);
      this.resumeTimerId = null;
    }

    if (this.hasUnsettledSurfaces()) {
      this.resumeTimerId = this.setTimeoutFn(() => {
        this.resumeTimerId = null;
        if (!this.disposed && !this.isYielding() && this.hasUnsettledSurfaces()) {
          this.wakeIfAllowed();
        }
      }, this.scrollYieldMs);
    }
  }

  public isHibernating(): boolean {
    return this.rafId === null;
  }

  public isYielding(nowMs?: number): boolean {
    const now = nowMs ?? this.now();
    return now < this.yieldUntilMs;
  }

  /**
   * Advances one damped compositor step. Exposed publicly for deterministic
   * unit testing as well as internal RAF callbacks.
   * Returns true if another frame is needed, or false if hibernating.
   */
  public step(nowMs: number): boolean {
    if (this.disposed) {
      this.hibernate();
      return false;
    }

    if (nowMs < this.yieldUntilMs) {
      this.hibernate();
      return false;
    }

    const dtSeconds =
      this.lastTickMs === null
        ? 1 / 60
        : Math.max(0, (nowMs - this.lastTickMs) / 1000);
    this.lastTickMs = nowMs;

    let anyActive = false;

    for (const state of this.surfaces.values()) {
      if (state.settled) continue;

      const nextX = dampStep(state.currentX, state.targetX, state.lambda, dtSeconds);
      const nextY = dampStep(state.currentY, state.targetY, state.lambda, dtSeconds);

      const dx = Math.abs(state.targetX - nextX);
      const dy = Math.abs(state.targetY - nextY);

      if (dx < SETTLE_EPSILON && dy < SETTLE_EPSILON) {
        state.currentX = state.targetX;
        state.currentY = state.targetY;
        state.settled = true;
      } else {
        state.currentX = nextX;
        state.currentY = nextY;
        anyActive = true;
      }

      this.applyToSurface(state);
    }

    if (!anyActive) {
      this.hibernate();
      return false;
    }

    return true;
  }

  public dispose(): void {
    this.disposed = true;
    this.hibernate();
    if (this.resumeTimerId !== null) {
      this.clearTimeoutFn(this.resumeTimerId);
      this.resumeTimerId = null;
    }
    this.detachScrollListeners();
    this.surfaces.clear();
  }

  private hasUnsettledSurfaces(): boolean {
    for (const state of this.surfaces.values()) {
      if (!state.settled) return true;
    }
    return false;
  }

  private applyToSurface(state: SurfaceState): void {
    if (state.element) {
      state.element.style.setProperty("--glass-spot-x", `${state.currentX.toFixed(2)}%`);
      state.element.style.setProperty("--glass-spot-y", `${state.currentY.toFixed(2)}%`);
    }
    if (state.onApply) {
      state.onApply(state.currentX, state.currentY);
    }
  }

  private wakeIfAllowed(): void {
    if (this.disposed || this.rafId !== null) return;
    if (this.isYielding()) return;
    if (!this.hasUnsettledSurfaces()) return;

    this.lastTickMs = this.now();
    const tick = (frameTimeMs: number) => {
      this.rafId = null;
      const effectiveNow =
        Number.isFinite(frameTimeMs) && frameTimeMs > 0 ? frameTimeMs : this.now();
      const needsMore = this.step(effectiveNow);
      if (needsMore && !this.disposed && !this.isYielding(effectiveNow)) {
        this.rafId = this.requestFrame(tick);
      }
    };
    this.rafId = this.requestFrame(tick);
  }

  private hibernate(): void {
    if (this.rafId !== null) {
      this.cancelFrame(this.rafId);
      this.rafId = null;
    }
    this.lastTickMs = null;
  }
}

let sharedTicker: LiquidGlassTicker | null = null;
const noopController = createNoopLiquidGlassController();

/**
 * Returns the shared singleton optical ticker when the device supports fine
 * pointer + full transparency/motion; otherwise returns a zero-overhead no-op.
 */
export function getLiquidGlassTicker(): LiquidGlassController {
  if (!canRunInteractiveLiquidGlass()) {
    return noopController;
  }
  if (!sharedTicker) {
    sharedTicker = new LiquidGlassTicker();
  }
  return sharedTicker;
}
