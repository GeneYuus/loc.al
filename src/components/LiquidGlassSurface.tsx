"use client";

import React, { forwardRef, useCallback, useRef } from "react";
import { motion, type Transition, type Variants } from "motion/react";
import { useSpecularSheen } from "@/hooks/use-specular-sheen";

export type LiquidGlassVariant = "popover" | "modal" | "pill";
export type LiquidGlassElementTag = "div" | "aside" | "nav";

export interface LiquidGlassSurfaceProps
  extends Omit<
    React.HTMLAttributes<HTMLElement>,
    "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"
  > {
  variant: LiquidGlassVariant;
  /** Opt-in rAF-throttled monochrome pointer specular sheen (modals & mobile dock pill). */
  specularSheen?: boolean;
  as?: LiquidGlassElementTag;
  variants?: Variants;
  initial?: string | boolean;
  animate?: string | boolean;
  exit?: string;
  transition?: Transition;
  children?: React.ReactNode;
}

const VARIANT_SPEC_CLASS: Record<LiquidGlassVariant, string> = {
  popover: "arena-spec-surface arena-spec-popover",
  modal: "arena-spec-surface arena-spec-modal",
  pill: "arena-spec-surface arena-spec-pill",
};

function mergeClasses(
  variant: LiquidGlassVariant,
  className?: string
): string {
  const baseClass = VARIANT_SPEC_CLASS[variant];
  const existing = className ?? "";
  const existingParts = existing.split(/\s+/).filter(Boolean);
  const hasExplicitSpecClass = existingParts.some(
    (cls) =>
      cls === "arena-spec-popover" ||
      cls === "arena-spec-modal" ||
      cls === "arena-spec-pill"
  );

  const tokens: string[] = [];
  if (!hasExplicitSpecClass) {
    tokens.push(baseClass);
  } else if (!existingParts.includes("arena-spec-surface")) {
    tokens.push("arena-spec-surface");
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
    specularSheen = false,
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
  const internalRef = useRef<HTMLElement | null>(null);

  const assignRef = useCallback(
    (node: HTMLElement | null) => {
      internalRef.current = node;
      if (typeof forwardedRef === "function") {
        forwardedRef(node as HTMLDivElement | null);
      } else if (forwardedRef) {
        (forwardedRef as React.MutableRefObject<HTMLDivElement | null>).current =
          node as HTMLDivElement | null;
      }
    },
    [forwardedRef]
  );

  useSpecularSheen(internalRef, specularSheen);

  const mergedClassName = mergeClasses(variant, className);
  const hasMotionProps =
    variants !== undefined ||
    initial !== undefined ||
    animate !== undefined ||
    exit !== undefined ||
    transition !== undefined;

  if (hasMotionProps) {
    const motionProps = {
      ref: assignRef as React.Ref<never>,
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
    return (
      <motion.div
        {...(motionProps as React.ComponentProps<typeof motion.div>)}
      >
        {children}
      </motion.div>
    );
  }

  const domProps = {
    ref: assignRef as React.Ref<never>,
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
  return (
    <div {...(domProps as React.HTMLAttributes<HTMLDivElement>)}>
      {children}
    </div>
  );
});
