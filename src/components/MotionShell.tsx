"use client";

import React from "react";
import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { IOS_SPRING_SNAPPY } from "@/lib/motion";

export function MotionShell({ children }: { children: React.ReactNode }) {
  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion="user" transition={IOS_SPRING_SNAPPY}>
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}
