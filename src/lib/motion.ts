import type { Transition, Variants } from "motion/react";

/**
 * Strictly stationary opacity-only motion core (Pass 45).
 *
 * Every transition uses pure opacity micro-fades (zero x/y/scale/rotate
 * spatial displacement and zero spring physics) so frosted glass surfaces
 * stay locked to the compositor grid with zero backdrop-filter settle hitch.
 */
export const FADE_EASE = [0.2, 0, 0, 1] as const;

export const FADE_INSTANT: Transition = {
  duration: 0.08,
  ease: FADE_EASE,
};

export const FADE_FAST: Transition = {
  duration: 0.11,
  ease: FADE_EASE,
};

export const FADE_SURFACE: Transition = {
  duration: 0.14,
  ease: FADE_EASE,
};

export const FADE_EXIT: Transition = {
  duration: 0.1,
  ease: FADE_EASE,
};

export const backdropVariants: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: FADE_SURFACE },
  exit: { opacity: 0, transition: FADE_EXIT },
};

export const glassModalVariants: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: FADE_SURFACE },
  exit: { opacity: 0, transition: FADE_EXIT },
};

export const glassPopoverVariants: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: FADE_FAST },
  exit: { opacity: 0, transition: FADE_EXIT },
};

export const glassPopoverUpVariants: Variants = glassPopoverVariants;

export const sheetBottomVariants: Variants = glassModalVariants;

export const glassToastVariants: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: FADE_FAST },
  exit: { opacity: 0, transition: FADE_EXIT },
};

export const lightboxCrossfadeVariants: Variants = {
  enter: { opacity: 0 },
  center: { opacity: 1, transition: FADE_INSTANT },
  exit: { opacity: 0, transition: FADE_INSTANT },
};

export const settingsPanelVariants: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: FADE_FAST },
  exit: { opacity: 0, pointerEvents: "none", transition: FADE_INSTANT },
};
