"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { SmoothCollapse } from "@/components/SmoothTransitions";
import { stepSpecularDamping } from "@/lib/specular-fx";
import { cn } from "@/lib/utils";

export interface ArenaFilterSubOption<S extends string = string> {
  id: S;
  label: string;
  count?: number;
  href?: string;
  onPrefetch?: () => void;
}

export interface ArenaFilterRailOption<T extends string = string> {
  id: T;
  label: string;
  count?: number;
  href?: string;
  onPrefetch?: () => void;
  /** Optional nested sub-options that slide down inline directly under this option when active. */
  subOptions?: readonly ArenaFilterSubOption[];
  subValue?: string;
  onSubChange?: (subValue: string) => void;
  subAriaLabel?: string;
}

export interface ArenaFilterRailProps<T extends string = string> {
  label: string;
  ariaLabel?: string;
  options: readonly ArenaFilterRailOption<T>[];
  value: T;
  onChange: (value: T) => void;
  variant?: "responsive" | "desktop" | "mobile";
  className?: string;
}

function findOptionButton(
  container: HTMLElement | null,
  attr: string,
  id: string
): HTMLElement | null {
  if (!container) return null;
  const nodes = container.querySelectorAll<HTMLElement>(`[${attr}]`);
  for (const node of nodes) {
    if (node.getAttribute(attr) === id) {
      return node;
    }
  }
  return null;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Interruptible critically-damped rAF indicator tracker (zero React re-renders,
 * zero spring bounce, zero idle loop). Reversing selection mid-glide or resizing
 * during a SmoothCollapse expand/collapse glides smoothly from the exact live
 * pixel coordinate instead of restarting a CSS transition timer.
 */
function useGlidingIndicator(
  dotRef: React.RefObject<HTMLSpanElement | null>,
  measureTargetTop: () => number | null,
  halfLifeMs = 42
) {
  const currentTopRef = useRef(0);
  const targetTopRef = useRef<number | null>(null);
  const placedRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number | null>(null);

  const stopLoop = useCallback(() => {
    if (
      rafIdRef.current !== null &&
      typeof window !== "undefined" &&
      typeof window.cancelAnimationFrame === "function"
    ) {
      window.cancelAnimationFrame(rafIdRef.current);
    }
    rafIdRef.current = null;
    lastTimeRef.current = null;
  }, []);

  const writeDot = useCallback(
    (top: number, visible: boolean) => {
      const dot = dotRef.current;
      if (!dot) return;
      dot.style.transform = `translate3d(0, ${top}px, 0)`;
      dot.style.opacity = visible ? "1" : "0";
    },
    [dotRef]
  );

  const syncTarget = useCallback(
    (snapImmediate = false) => {
      const dot = dotRef.current;
      if (!dot) return;

      const measured = measureTargetTop();
      if (measured === null) {
        stopLoop();
        targetTopRef.current = null;
        dot.style.opacity = "0";
        return;
      }

      targetTopRef.current = measured;
      const shouldSnap =
        snapImmediate ||
        !placedRef.current ||
        prefersReducedMotion() ||
        typeof window === "undefined" ||
        typeof window.requestAnimationFrame !== "function";

      if (shouldSnap) {
        stopLoop();
        currentTopRef.current = measured;
        placedRef.current = true;
        writeDot(measured, true);
        return;
      }

      if (rafIdRef.current !== null) {
        return;
      }

      const tick = (nowMs: number) => {
        rafIdRef.current = null;
        const target = targetTopRef.current;
        if (target === null) {
          lastTimeRef.current = null;
          return;
        }
        const dtMs =
          lastTimeRef.current !== null && Number.isFinite(nowMs)
            ? Math.min(48, Math.max(4, nowMs - lastTimeRef.current))
            : 16;
        lastTimeRef.current = Number.isFinite(nowMs) ? nowMs : null;

        const nextTop = stepSpecularDamping(
          currentTopRef.current,
          target,
          dtMs,
          halfLifeMs
        );

        if (Math.abs(nextTop - target) < 0.25) {
          currentTopRef.current = target;
          lastTimeRef.current = null;
          writeDot(target, true);
          return;
        }

        currentTopRef.current = nextTop;
        writeDot(nextTop, true);
        rafIdRef.current = window.requestAnimationFrame(tick);
      };

      lastTimeRef.current = null;
      rafIdRef.current = window.requestAnimationFrame(tick);
    },
    [dotRef, halfLifeMs, measureTargetTop, stopLoop, writeDot]
  );

  const resetPlacement = useCallback(() => {
    stopLoop();
    placedRef.current = false;
    targetTopRef.current = null;
  }, [stopLoop]);

  useEffect(() => stopLoop, [stopLoop]);

  return { syncTarget, resetPlacement };
}

function DesktopSubRail({
  subOptions,
  subValue,
  onSubChange,
  ariaLabel,
  open,
}: {
  subOptions: readonly ArenaFilterSubOption[];
  subValue?: string;
  onSubChange?: (subValue: string) => void;
  ariaLabel: string;
  open: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dotRef = useRef<HTMLSpanElement | null>(null);

  const measureSubTop = useCallback(() => {
    const container = containerRef.current;
    if (!container || !subValue) return null;
    const activeEl = findOptionButton(container, "data-sub-option", subValue);
    if (!activeEl) return null;
    return activeEl.offsetTop + activeEl.offsetHeight / 2 - 2;
  }, [subValue]);

  const { syncTarget, resetPlacement } = useGlidingIndicator(
    dotRef,
    measureSubTop,
    38
  );

  useLayoutEffect(() => {
    if (!open) {
      resetPlacement();
      return;
    }
    syncTarget();
  }, [open, resetPlacement, syncTarget, subOptions.length]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onSubChange) return;
    const interactive = subOptions.filter((opt) => !opt.href);
    if (interactive.length < 2) return;
    const idx = interactive.findIndex((opt) => opt.id === subValue);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const next =
        interactive[(idx + 1 + interactive.length) % interactive.length];
      if (next) {
        onSubChange(next.id);
        findOptionButton(
          containerRef.current,
          "data-sub-option",
          next.id
        )?.focus();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const prev =
        interactive[(idx - 1 + interactive.length) % interactive.length];
      if (prev) {
        onSubChange(prev.id);
        findOptionButton(
          containerRef.current,
          "data-sub-option",
          prev.id
        )?.focus();
      }
    }
  };

  return (
    <SmoothCollapse open={open} className="w-full">
      <div
        ref={containerRef}
        role="radiogroup"
        aria-label={ariaLabel}
        onKeyDown={handleKeyDown}
        className="relative mt-0.5 mb-1.5 ml-1.5 space-y-0.5 border-l border-arena-border/75 pl-2.5"
      >
        <span
          ref={dotRef}
          aria-hidden="true"
          style={{ opacity: 0 }}
          className="pointer-events-none absolute -left-[2.5px] top-0 h-[4px] w-[4px] rounded-full bg-arena-fg-secondary transition-opacity duration-[180ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
        />
        {subOptions.map((sub) => {
          const isSubActive = !sub.href && sub.id === subValue;
          const subClass = cn(
            "relative flex w-full cursor-pointer items-center gap-1.5 text-left text-[13px] leading-6 whitespace-nowrap transition-colors duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)]",
            isSubActive
              ? "font-medium text-arena-fg"
              : "text-arena-fg-muted hover:text-arena-fg"
          );

          if (sub.href) {
            return (
              <Link
                key={sub.id}
                href={sub.href}
                tabIndex={open ? 0 : -1}
                onPointerEnter={sub.onPrefetch}
                onFocus={sub.onPrefetch}
                className={subClass}
              >
                <span>{sub.label}</span>
                {typeof sub.count === "number" && (
                  <span className="arena-mono-axis text-xs text-arena-fg-subtle">
                    {sub.count}
                  </span>
                )}
              </Link>
            );
          }

          return (
            <button
              key={sub.id}
              data-sub-option={sub.id}
              type="button"
              role="radio"
              aria-checked={isSubActive}
              tabIndex={open ? 0 : -1}
              onClick={() => onSubChange?.(sub.id)}
              onPointerEnter={sub.onPrefetch}
              onFocus={sub.onPrefetch}
              className={subClass}
            >
              <span>{sub.label}</span>
              {typeof sub.count === "number" && (
                <span className="arena-mono-axis text-xs text-arena-fg-subtle">
                  {sub.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </SmoothCollapse>
  );
}

export function ArenaFilterRail<T extends string = string>({
  label,
  ariaLabel,
  options,
  value,
  onChange,
  variant = "responsive",
  className,
}: ArenaFilterRailProps<T>) {
  const groupLabel = ariaLabel ?? label;
  const desktopListRef = useRef<HTMLDivElement | null>(null);
  const mobileListRef = useRef<HTMLDivElement | null>(null);
  const desktopDotRef = useRef<HTMLSpanElement | null>(null);

  const activeOption = options.find((opt) => !opt.href && opt.id === value);
  const hasActiveSubOptions = Boolean(
    activeOption?.subOptions && activeOption.subOptions.length > 0
  );

  const measureDesktopTop = useCallback(() => {
    const container = desktopListRef.current;
    if (!container) return null;
    const activeEl = findOptionButton(container, "data-rail-option", value);
    if (!activeEl) return null;

    const containerRect = container.getBoundingClientRect();
    const elRect = activeEl.getBoundingClientRect();
    return containerRect.height === 0 && elRect.height === 0
      ? activeEl.offsetTop + activeEl.offsetHeight / 2 - 2.5
      : elRect.top - containerRect.top + elRect.height / 2 - 2.5;
  }, [value]);

  const { syncTarget: syncDesktopIndicator } = useGlidingIndicator(
    desktopDotRef,
    measureDesktopTop,
    40
  );

  useLayoutEffect(() => {
    syncDesktopIndicator();
  }, [syncDesktopIndicator, options.length, hasActiveSubOptions]);

  // Continuously track row height shifts when nested sub-rails expand or collapse above the active item
  useEffect(() => {
    const container = desktopListRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      syncDesktopIndicator();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [syncDesktopIndicator]);

  const handleDesktopKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      e.target !== e.currentTarget &&
      (e.target as HTMLElement).closest("[role='radiogroup']") !==
        e.currentTarget
    ) {
      return;
    }
    const interactive = options.filter((opt) => !opt.href);
    if (interactive.length < 2) return;
    const idx = interactive.findIndex((opt) => opt.id === value);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next =
        interactive[(idx + 1 + interactive.length) % interactive.length];
      if (next) {
        onChange(next.id);
        findOptionButton(
          desktopListRef.current,
          "data-rail-option",
          next.id
        )?.focus();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev =
        interactive[(idx - 1 + interactive.length) % interactive.length];
      if (prev) {
        onChange(prev.id);
        findOptionButton(
          desktopListRef.current,
          "data-rail-option",
          prev.id
        )?.focus();
      }
    }
  };

  const handleMobileKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const interactive = options.filter((opt) => !opt.href);
    if (interactive.length < 2) return;
    const idx = interactive.findIndex((opt) => opt.id === value);
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const next =
        interactive[(idx + 1 + interactive.length) % interactive.length];
      if (next) {
        onChange(next.id);
        findOptionButton(
          mobileListRef.current,
          "data-mobile-rail-option",
          next.id
        )?.focus();
      }
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const prev =
        interactive[(idx - 1 + interactive.length) % interactive.length];
      if (prev) {
        onChange(prev.id);
        findOptionButton(
          mobileListRef.current,
          "data-mobile-rail-option",
          prev.id
        )?.focus();
      }
    }
  };

  const renderDesktop = () => (
    <div
      className={cn(
        variant === "responsive" ? "hidden min-[521px]:block" : "block"
      )}
    >
      <p className="mb-2 border-b border-arena-border/80 pb-1 text-xs font-normal text-arena-fg-muted">
        {label}
      </p>
      <div
        ref={desktopListRef}
        role="radiogroup"
        aria-label={groupLabel}
        onKeyDown={handleDesktopKeyDown}
        className="relative space-y-0.5 border-l border-arena-border/80 pl-3"
      >
        <span
          ref={desktopDotRef}
          aria-hidden="true"
          style={{ opacity: 0 }}
          className="pointer-events-none absolute -left-[3px] top-0 h-[5px] w-[5px] rounded-full bg-arena-fg transition-opacity duration-[180ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
        />
        {options.map((option) => {
          const active = !option.href && option.id === value;
          const hasSub = Boolean(
            option.subOptions && option.subOptions.length > 0
          );
          const itemClass = cn(
            "relative flex w-full cursor-pointer items-center gap-1.5 text-left text-[13px] leading-6 whitespace-nowrap transition-colors duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)]",
            active
              ? "font-medium text-arena-fg"
              : "text-arena-fg-muted hover:text-arena-fg"
          );

          if (option.href) {
            return (
              <Link
                key={option.id}
                href={option.href}
                onPointerEnter={option.onPrefetch}
                onFocus={option.onPrefetch}
                className={itemClass}
              >
                <span>{option.label}</span>
                {typeof option.count === "number" && (
                  <span className="arena-mono-axis text-xs text-arena-fg-subtle">
                    {option.count}
                  </span>
                )}
              </Link>
            );
          }

          return (
            <div key={option.id} className="min-w-0">
              <button
                data-rail-option={option.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onChange(option.id)}
                onPointerEnter={option.onPrefetch}
                onFocus={option.onPrefetch}
                className={itemClass}
              >
                <span>{option.label}</span>
                {typeof option.count === "number" && (
                  <span className="arena-mono-axis text-xs text-arena-fg-subtle">
                    {option.count}
                  </span>
                )}
              </button>
              {hasSub && option.subOptions && (
                <DesktopSubRail
                  subOptions={option.subOptions}
                  subValue={option.subValue}
                  onSubChange={option.onSubChange}
                  ariaLabel={option.subAriaLabel ?? `${option.label} filter`}
                  open={active}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );

  const renderMobile = () => (
    <div
      className={cn(
        variant === "responsive" ? "min-[521px]:hidden" : "block"
      )}
    >
      <p className="mb-2 border-b border-arena-border/80 pb-1.5 text-xs text-arena-fg-muted">
        {label}
      </p>
      <div
        ref={mobileListRef}
        role="radiogroup"
        aria-label={groupLabel}
        onKeyDown={handleMobileKeyDown}
        className="flex flex-wrap gap-2"
      >
        {options.map((option) => {
          const active = !option.href && option.id === value;
          const pillClass = cn(
            "inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] bg-arena-surface px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)]",
            active
              ? "text-arena-fg"
              : "text-arena-fg-secondary hover:text-arena-fg"
          );

          if (option.href) {
            return (
              <Link
                key={option.id}
                href={option.href}
                onPointerEnter={option.onPrefetch}
                onFocus={option.onPrefetch}
                className={pillClass}
              >
                <span>{option.label}</span>
                {typeof option.count === "number" && (
                  <span className="arena-mono-axis text-xs text-arena-fg-muted">
                    {option.count}
                  </span>
                )}
              </Link>
            );
          }

          return (
            <button
              key={option.id}
              data-mobile-rail-option={option.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChange(option.id)}
              onPointerEnter={option.onPrefetch}
              onFocus={option.onPrefetch}
              className={pillClass}
            >
              {active && (
                <CheckCircle2
                  className="h-[14px] w-[14px] shrink-0 text-arena-fg-muted"
                  aria-hidden="true"
                />
              )}
              <span>{option.label}</span>
              {typeof option.count === "number" && (
                <span className="arena-mono-axis text-xs text-arena-fg-muted">
                  {option.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Smooth inline slide-down nested sub-options on mobile */}
      {options.some((opt) => opt.subOptions && opt.subOptions.length > 0) && (
        <SmoothCollapse open={hasActiveSubOptions}>
          {activeOption?.subOptions && activeOption.subOptions.length > 0 && (
            <div
              role="radiogroup"
              aria-label={
                activeOption.subAriaLabel ?? `${activeOption.label} filter`
              }
              className="mt-2 flex flex-wrap gap-1.5 border-l border-arena-border/80 pl-2.5"
            >
              {activeOption.subOptions.map((sub) => {
                const isSubActive = !sub.href && sub.id === activeOption.subValue;
                const subPillClass = cn(
                  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border px-3 text-[13px] whitespace-nowrap transition-colors duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)]",
                  isSubActive
                    ? "border-arena-border-strong bg-arena-surface font-medium text-arena-fg"
                    : "border-arena-border bg-arena-bg text-arena-fg-muted hover:text-arena-fg"
                );

                if (sub.href) {
                  return (
                    <Link
                      key={sub.id}
                      href={sub.href}
                      tabIndex={hasActiveSubOptions ? 0 : -1}
                      onPointerEnter={sub.onPrefetch}
                      onFocus={sub.onPrefetch}
                      className={subPillClass}
                    >
                      <span>{sub.label}</span>
                      {typeof sub.count === "number" && (
                        <span className="arena-mono-axis text-xs text-arena-fg-muted">
                          {sub.count}
                        </span>
                      )}
                    </Link>
                  );
                }

                return (
                  <button
                    key={sub.id}
                    type="button"
                    role="radio"
                    aria-checked={isSubActive}
                    tabIndex={hasActiveSubOptions ? 0 : -1}
                    onClick={() => activeOption.onSubChange?.(sub.id)}
                    onPointerEnter={sub.onPrefetch}
                    onFocus={sub.onPrefetch}
                    className={subPillClass}
                  >
                    <span>{sub.label}</span>
                    {typeof sub.count === "number" && (
                      <span className="arena-mono-axis text-xs text-arena-fg-muted">
                        {sub.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </SmoothCollapse>
      )}
    </div>
  );

  return (
    <div className={cn("min-w-0", className)}>
      {variant !== "mobile" && renderDesktop()}
      {variant !== "desktop" && renderMobile()}
    </div>
  );
}
