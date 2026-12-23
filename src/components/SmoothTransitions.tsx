"use client";

import React from "react";
import { AnimatePresence, m, useIsPresent } from "motion/react";
import { FADE_EXIT, FADE_FAST, FADE_SURFACE } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * Smooth CSS grid-row collapse/reveal primitive (`0fr` <-> `1fr`) paired with
 * gentle opacity easing. Never uses layout-thrashing catch-all transitions or spring
 * physics, incurs zero extra React renders, and honors `prefers-reduced-motion`.
 */
export function SmoothCollapse({
  open,
  children,
  className,
  innerClassName,
}: {
  open: boolean;
  children: React.ReactNode;
  className?: string;
  innerClassName?: string;
}) {
  return (
    <div
      aria-hidden={!open}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
        open
          ? "grid-rows-[1fr] opacity-100"
          : "pointer-events-none grid-rows-[0fr] opacity-0",
        className
      )}
    >
      <div className={cn("min-h-0 overflow-hidden", innerClassName)}>
        {children}
      </div>
    </div>
  );
}

/**
 * Smooth enter/exit container for dynamic status banners, error notices,
 * and contextual messages so they fade cleanly in and out without snapping.
 */
export function SmoothBanner({
  show,
  bannerKey = "banner",
  children,
  className,
}: {
  show: boolean;
  bannerKey?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <AnimatePresence initial={false}>
      {show ? (
        <m.div
          key={bannerKey}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: FADE_FAST }}
          exit={{ opacity: 0, pointerEvents: "none", transition: FADE_EXIT }}
          className={className}
        >
          {children}
        </m.div>
      ) : null}
    </AnimatePresence>
  );
}

function SmoothViewPane({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const isPresent = useIsPresent();

  return (
    <m.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: FADE_SURFACE }}
      exit={{ opacity: 0, transition: FADE_EXIT }}
      className={cn(
        "min-w-0",
        !isPresent &&
          "pointer-events-none absolute inset-x-0 top-0 max-h-[85vh] overflow-hidden select-none",
        className
      )}
    >
      {children}
    </m.div>
  );
}

/**
 * Overlapping stationary cross-fade stage for workspace view changes.
 *
 * - First paint (`initial={false}`) renders at opacity 1 with zero delay.
 * - Switching `viewKey` fades the exiting pane out cleanly in an absolute
 *   non-blocking layer while the incoming pane immediately enters normal flow
 *   (zero sequential wait-mode click stalls, zero sticky breakage).
 * - Setting `dimmed` gently softens opacity during in-place background refresh
 *   so grids never blank out to empty loaders.
 */
export function SmoothViewStage({
  viewKey,
  dimmed = false,
  className,
  paneClassName,
  children,
}: {
  viewKey: string;
  dimmed?: boolean;
  className?: string;
  paneClassName?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "relative min-w-0 transition-opacity duration-[200ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
        dimmed ? "opacity-65" : "opacity-100",
        className
      )}
    >
      <AnimatePresence initial={false}>
        <SmoothViewPane key={viewKey} className={paneClassName}>
          {children}
        </SmoothViewPane>
      </AnimatePresence>
    </div>
  );
}

/**
 * Synchronizes the browser URL in-place without triggering a Next.js App Router
 * page teardown or scroll jump, preserving deep links and Back/Forward history.
 */
export function syncUrlInPlace(
  nextUrl: string,
  mode: "replace" | "push" = "replace"
): void {
  if (typeof window === "undefined") return;
  try {
    const current = `${window.location.pathname}${window.location.search}`;
    if (current === nextUrl) return;
    if (mode === "push") {
      window.history.pushState(window.history.state, "", nextUrl);
    } else {
      window.history.replaceState(window.history.state, "", nextUrl);
    }
  } catch {
    // Ignore restricted history API contexts
  }
}
