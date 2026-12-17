import type { Transition, Variants } from "motion/react";

/**
 * Adaptive display-refresh-rate spring physics with crisp, zero-bounce settle.
 * Strictly animates GPU compositor properties (transform & opacity) synchronized
 * to native vsync (60Hz / 120Hz ProMotion / 144Hz+ — never frame-capped).
 */
export const IOS_SPRING_SNAPPY: Transition = {
  type: "spring",
  stiffness: 460,
  damping: 38,
  mass: 0.85,
};

export const IOS_SPRING_TAB: Transition = {
  type: "spring",
  stiffness: 540,
  damping: 42,
  mass: 0.78,
};

export const IOS_SPRING_SLIDE: Transition = {
  type: "spring",
  stiffness: 430,
  damping: 37,
  mass: 0.9,
};

export const IOS_BACKDROP_TRANSITION: Transition = {
  duration: 0.19,
  ease: [0.16, 1, 0.3, 1],
};

export const backdropVariants: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: IOS_BACKDROP_TRANSITION },
  exit: { opacity: 0, transition: { duration: 0.15, ease: [0.16, 1, 0.3, 1] } },
};

export const glassModalVariants: Variants = {
  hidden: { opacity: 0, scale: 0.96, y: 12 },
  visible: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: IOS_SPRING_SNAPPY,
  },
  exit: {
    opacity: 0,
    scale: 0.97,
    y: 8,
    transition: { duration: 0.14, ease: [0.16, 1, 0.3, 1] },
  },
};

export const glassPopoverVariants: Variants = {
  hidden: { opacity: 0, y: -4 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.16, ease: [0.16, 1, 0.3, 1] },
  },
  exit: {
    opacity: 0,
    y: -3,
    transition: { duration: 0.12, ease: [0.16, 1, 0.3, 1] },
  },
};

export const glassPopoverUpVariants: Variants = {
  hidden: { opacity: 0, y: 6 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.16, ease: [0.16, 1, 0.3, 1] },
  },
  exit: {
    opacity: 0,
    y: 4,
    transition: { duration: 0.12, ease: [0.16, 1, 0.3, 1] },
  },
};

export const drawerLeftVariants: Variants = {
  hidden: { x: "-100%", opacity: 0.6 },
  visible: {
    x: 0,
    opacity: 1,
    transition: IOS_SPRING_SLIDE,
  },
  exit: {
    x: "-100%",
    opacity: 0.6,
    transition: { duration: 0.18, ease: [0.32, 0.72, 0, 1] },
  },
};

export const sheetBottomVariants: Variants = {
  hidden: { y: "100%", opacity: 0.7 },
  visible: {
    y: 0,
    opacity: 1,
    transition: IOS_SPRING_SLIDE,
  },
  exit: {
    y: "100%",
    opacity: 0.7,
    transition: { duration: 0.18, ease: [0.32, 0.72, 0, 1] },
  },
};

export const lightboxSlideVariants: Variants = {
  enter: (direction: number) => ({
    x: direction === 0 ? 0 : direction > 0 ? 44 : -44,
    opacity: 0,
    scale: 0.992,
  }),
  center: {
    x: 0,
    opacity: 1,
    scale: 1,
    transition: IOS_SPRING_SLIDE,
  },
  exit: (direction: number) => ({
    x: direction === 0 ? 0 : direction > 0 ? -36 : 36,
    opacity: 0,
    scale: 0.992,
    transition: { duration: 0.14, ease: [0.16, 1, 0.3, 1] },
  }),
};

export const settingsPanelVariants: Variants = {
  hidden: { opacity: 0, y: 4 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.14, ease: [0.16, 1, 0.3, 1] },
  },
  exit: {
    opacity: 0,
    y: -2,
    transition: { duration: 0.1 },
  },
};
