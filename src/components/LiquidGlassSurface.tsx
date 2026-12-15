"use client";

import React, { forwardRef, useCallback, useEffect, useId, useRef } from "react";
import { motion, type Transition, type Variants } from "motion/react";
import { getLiquidGlassTicker } from "@/lib/liquid-glass-engine";

export type LiquidGlassVariant = "bar" | "popover" | "modal" | "pill";
export type LiquidGlassElementTag = "div" | "aside" | "nav" | "header";

export interface LiquidGlassSurfaceProps
  extends Omit<React.HTMLAttributes<HTMLElement>, "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"> {
  variant: LiquidGlassVariant;
  interactiveSheen?: boolean;
  as?: LiquidGlassElementTag;
  variants?: Variants;
  initial?: string | boolean;
  animate?: string | boolean;
  exit?: string;
  transition?: Transition;
  children?: React.ReactNode;
}

const VARIANT_GLASS_CLASS: Record<LiquidGlassVariant, string> = {
  bar: "arena-liquid-glass-bar",
  popover: "arena-liquid-glass-subtle",
  modal: "arena-liquid-glass",
  pill: "arena-liquid-glass-subtle",
};

function mergeClasses(variant: LiquidGlassVariant, reactive: boolean, className?: string): string {
  const baseClass = VARIANT_GLASS_CLASS[variant];
  const tokens: string[] = [];
  const existing = className ?? "";
  const existingParts = existing.split(/\s+/).filter(Boolean);
  const hasExplicitGlassClass = existingParts.some(
    (cls) =>
      cls === "arena-liquid-glass" ||
      cls === "arena-liquid-glass-subtle" ||
      cls === "arena-liquid-glass-bar"
  );

  if (!hasExplicitGlassClass) {
    tokens.push(baseClass);
  }
  if (reactive && !existingParts.includes("arena-glass-sheen-reactive")) {
    tokens.push("arena-glass-sheen-reactive");
  }
  if (existing) {
    tokens.push(existing);
  }
  return tokens.join(" ");
}

function assignRef<T>(ref: React.ForwardedRef<T>, value: T | null): void {
  if (typeof ref === "function") {
    ref(value);
  } else if (ref) {
    ref.current = value;
  }
}

export const LiquidGlassSurface = forwardRef<HTMLDivElement, LiquidGlassSurfaceProps>(
  function LiquidGlassSurface(
    {
      variant,
      interactiveSheen,
      as = "div",
      variants,
      initial,
      animate,
      exit,
      transition,
      className,
      children,
      onPointerEnter,
      onPointerMove,
      onPointerLeave,
      ...rest
    },
    forwardedRef
  ) {
    const surfaceId = useId();
    const internalRef = useRef<HTMLElement | null>(null);

    // Default interactive whisper-subtle sheen strictly to modals & popovers;
    // bars and floating pills stay optically calm unless explicitly opted in.
    const sheenEnabled =
      interactiveSheen ?? (variant === "modal" || variant === "popover");

    const setMergedRef = useCallback(
      (node: HTMLElement | null) => {
        internalRef.current = node;
        assignRef(forwardedRef, node as HTMLDivElement | null);
      },
      [forwardedRef]
    );

    useEffect(() => {
      if (!sheenEnabled) return;
      const el = internalRef.current;
      if (!el) return;
      const controller = getLiquidGlassTicker();
      if (controller.isNoop) return;

      return controller.register(surfaceId, {
        element: el,
        initialX: 50,
        initialY: 0,
      });
    }, [sheenEnabled, surfaceId]);

    const updateSpotFromEvent = useCallback(
      (e: React.PointerEvent<HTMLElement>) => {
        if (!sheenEnabled || e.pointerType === "touch") return;
        const controller = getLiquidGlassTicker();
        if (controller.isNoop) return;
        const rect = e.currentTarget.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const xPct = ((e.clientX - rect.left) / rect.width) * 100;
        const yPct = ((e.clientY - rect.top) / rect.height) * 100;
        controller.setTarget(surfaceId, xPct, yPct);
      },
      [sheenEnabled, surfaceId]
    );

    const handlePointerEnter = useCallback(
      (e: React.PointerEvent<HTMLElement>) => {
        updateSpotFromEvent(e);
        onPointerEnter?.(e);
      },
      [onPointerEnter, updateSpotFromEvent]
    );

    const handlePointerMove = useCallback(
      (e: React.PointerEvent<HTMLElement>) => {
        updateSpotFromEvent(e);
        onPointerMove?.(e);
      },
      [onPointerMove, updateSpotFromEvent]
    );

    const handlePointerLeave = useCallback(
      (e: React.PointerEvent<HTMLElement>) => {
        if (sheenEnabled && e.pointerType !== "touch") {
          const controller = getLiquidGlassTicker();
          if (!controller.isNoop) {
            controller.resetTarget(surfaceId, 50, 0);
          }
        }
        onPointerLeave?.(e);
      },
      [onPointerLeave, sheenEnabled, surfaceId]
    );

    const mergedClassName = mergeClasses(variant, sheenEnabled, className);
    const hasMotionProps =
      variants !== undefined ||
      initial !== undefined ||
      animate !== undefined ||
      exit !== undefined ||
      transition !== undefined;

    if (hasMotionProps) {
      const motionProps = {
        ref: setMergedRef,
        className: mergedClassName,
        variants,
        initial,
        animate,
        exit,
        transition,
        onPointerEnter: sheenEnabled || onPointerEnter ? handlePointerEnter : undefined,
        onPointerMove: sheenEnabled || onPointerMove ? handlePointerMove : undefined,
        onPointerLeave: sheenEnabled || onPointerLeave ? handlePointerLeave : undefined,
        ...rest,
      };

      if (as === "aside") {
        return <motion.aside {...(motionProps as React.ComponentProps<typeof motion.aside>)}>{children}</motion.aside>;
      }
      if (as === "nav") {
        return <motion.nav {...(motionProps as React.ComponentProps<typeof motion.nav>)}>{children}</motion.nav>;
      }
      if (as === "header") {
        return <motion.header {...(motionProps as React.ComponentProps<typeof motion.header>)}>{children}</motion.header>;
      }
      return <motion.div {...(motionProps as React.ComponentProps<typeof motion.div>)}>{children}</motion.div>;
    }

    const domProps = {
      ref: setMergedRef,
      className: mergedClassName,
      onPointerEnter: sheenEnabled || onPointerEnter ? handlePointerEnter : undefined,
      onPointerMove: sheenEnabled || onPointerMove ? handlePointerMove : undefined,
      onPointerLeave: sheenEnabled || onPointerLeave ? handlePointerLeave : undefined,
      ...rest,
    };

    if (as === "aside") {
      return <aside {...(domProps as React.HTMLAttributes<HTMLElement>)}>{children}</aside>;
    }
    if (as === "nav") {
      return <nav {...(domProps as React.HTMLAttributes<HTMLElement>)}>{children}</nav>;
    }
    if (as === "header") {
      return <header {...(domProps as React.HTMLAttributes<HTMLElement>)}>{children}</header>;
    }
    return <div {...(domProps as React.HTMLAttributes<HTMLDivElement>)}>{children}</div>;
  }
);
