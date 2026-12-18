"use client";

import React from "react";
import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { FADE_FAST } from "@/lib/motion";

export function MotionShell({ children }: { children: React.ReactNode }) {
  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion="user" transition={FADE_FAST}>
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}
