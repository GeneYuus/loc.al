"use client";

import React, { forwardRef } from "react";
import { motion, type Transition, type Variants } from "motion/react";

export type LiquidGlassVariant = "bar" | "popover" | "modal" | "pill";
export type LiquidGlassElementTag = "div" | "aside" | "nav" | "header";

export interface LiquidGlassSurfaceProps
  extends Omit<
    React.HTMLAttributes<HTMLElement>,
    "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"
  > {
  variant: LiquidGlassVariant;
  /** @deprecated Pass 33 retired pointer-chasing sheen in favor of pure-CSS passive optical FX. Kept as a no-op for API compatibility. */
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
  pill: "arena-liquid-glass-pill",
};

function mergeClasses(
  variant: LiquidGlassVariant,
  className?: string
): string {
  const baseClass = VARIANT_GLASS_CLASS[variant];
  const tokens: string[] = [];
  const existing = className ?? "";
  const existingParts = existing.split(/\s+/).filter(Boolean);
  const hasExplicitGlassClass = existingParts.some(
    (cls) =>
      cls === "arena-liquid-glass" ||
      cls === "arena-liquid-glass-subtle" ||
      cls === "arena-liquid-glass-bar" ||
      cls === "arena-liquid-glass-pill"
  );

  if (!hasExplicitGlassClass) {
    tokens.push(baseClass);
  }
  if (existing) {
    tokens.push(existing);
  }
  return tokens.join(" ");
}

export const LiquidGlassSurface = forwardRef<
  HTMLDivElement,
  LiquidGlassSurfaceProps
>(function LiquidGlassSurface(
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
    ...rest
  },
  forwardedRef
) {
  void interactiveSheen;

  const mergedClassName = mergeClasses(variant, className);
  const hasMotionProps =
    variants !== undefined ||
    initial !== undefined ||
    animate !== undefined ||
    exit !== undefined ||
    transition !== undefined;

  if (hasMotionProps) {
    const motionProps = {
      ref: forwardedRef as React.Ref<never>,
      className: mergedClassName,
      variants,
      initial,
      animate,
      exit,
      transition,
      ...rest,
    };

    if (as === "aside") {
      return (
        <motion.aside
          {...(motionProps as React.ComponentProps<typeof motion.aside>)}
        >
          {children}
        </motion.aside>
      );
    }
    if (as === "nav") {
      return (
        <motion.nav
          {...(motionProps as React.ComponentProps<typeof motion.nav>)}
        >
          {children}
        </motion.nav>
      );
    }
    if (as === "header") {
      return (
        <motion.header
          {...(motionProps as React.ComponentProps<typeof motion.header>)}
        >
          {children}
        </motion.header>
      );
    }
    return (
      <motion.div
        {...(motionProps as React.ComponentProps<typeof motion.div>)}
      >
        {children}
      </motion.div>
    );
  }

  const domProps = {
    ref: forwardedRef as React.Ref<never>,
    className: mergedClassName,
    ...rest,
  };

  if (as === "aside") {
    return (
      <aside {...(domProps as React.HTMLAttributes<HTMLElement>)}>
        {children}
      </aside>
    );
  }
  if (as === "nav") {
    return (
      <nav {...(domProps as React.HTMLAttributes<HTMLElement>)}>
        {children}
      </nav>
    );
  }
  if (as === "header") {
    return (
      <header {...(domProps as React.HTMLAttributes<HTMLElement>)}>
        {children}
      </header>
    );
  }
  return (
    <div {...(domProps as React.HTMLAttributes<HTMLDivElement>)}>
      {children}
    </div>
  );
});
