"use client";

import React from "react";
import { X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { computeUploadProgress } from "@/lib/upload-queue";
import { cn } from "@/lib/utils";

export interface UploadToastState {
  active: boolean;
  total: number;
  completed: number;
  failed: number;
  currentFileName: string | null;
  errorMessage: string | null;
}

export interface UploadProgressToastProps {
  state: UploadToastState | null;
  onDismiss: () => void;
}

function formatUploadStatusLabel(state: UploadToastState): string {
  if (state.active) {
    if (state.total === 1 && state.currentFileName) {
      return `Uploading ${state.currentFileName}…`;
    }
    const currentStep = Math.min(
      state.completed + state.failed + 1,
      Math.max(1, state.total)
    );
    return `Uploading ${currentStep} of ${state.total}…`;
  }

  if (state.failed > 0 && state.completed > 0) {
    return `${state.completed} added · ${state.failed} failed`;
  }

  if (state.failed > 0) {
    return state.failed === 1 ? "Upload failed" : `${state.failed} uploads failed`;
  }

  return `Added ${state.completed} ${state.completed === 1 ? "file" : "files"}`;
}

export function UploadProgressToast({
  state,
  onDismiss,
}: UploadProgressToastProps) {
  const prefersReducedMotion = useReducedMotion();
  const visible = Boolean(state && state.total > 0);
  const progress = state ? computeUploadProgress(state) : 0;
  const label = state ? formatUploadStatusLabel(state) : "";
  const isComplete = Boolean(state && !state.active && state.failed === 0);
  const hasError = Boolean(state && !state.active && state.failed > 0);
  const canDismiss = Boolean(state && (!state.active || state.failed > 0));

  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-[77] max-[520px]:bottom-[calc(4.75rem+env(safe-area-inset-bottom))] max-[520px]:right-4">
      <AnimatePresence initial={false}>
        {visible && state && (
          <motion.div
            key="upload-progress-toast"
            role="status"
            aria-live="polite"
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="arena-liquid-glass-pill pointer-events-auto min-w-[220px] max-w-[300px] rounded-[14px] px-3.5 py-2.5 text-arena-fg select-none"
          >
            <div className="flex items-center justify-between gap-2.5">
              <span
                title={state.errorMessage ?? label}
                className="truncate text-xs font-medium leading-tight text-arena-fg"
              >
                {label}
              </span>
              {canDismiss && (
                <button
                  type="button"
                  onClick={onDismiss}
                  aria-label="Dismiss upload status"
                  className="-mr-1 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-arena-fg-muted transition-colors hover:text-arena-fg"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </div>

            {hasError && state.errorMessage && (
              <p
                title={state.errorMessage}
                className="mt-1 truncate text-[11px] leading-snug text-arena-private-fg"
              >
                {state.errorMessage}
              </p>
            )}

            <div
              aria-hidden="true"
              className="mt-2 h-[2px] w-full overflow-hidden rounded-full bg-arena-border"
            >
              <div
                style={{ width: `${progress}%` }}
                className={cn(
                  "h-full rounded-full transition-[width] duration-200 ease-out",
                  hasError
                    ? "bg-arena-private-fg"
                    : isComplete
                      ? "bg-arena-open-fg"
                      : "bg-arena-fg"
                )}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
