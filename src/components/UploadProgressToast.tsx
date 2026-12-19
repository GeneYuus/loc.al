"use client";

import React, { useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useHasFullscreenOverlay } from "@/hooks/use-floating-layer";
import { glassToastVariants } from "@/lib/motion";
import { computeUploadProgress } from "@/lib/upload-queue";
import {
  dismissUploadToast as dismissGlobalUploadToast,
  getUploadToastState,
  subscribeUploadToast,
  type UploadToastState,
} from "@/lib/upload-toast";
import { cn } from "@/lib/utils";

export type { UploadToastState };

export interface UploadProgressToastProps {
  /** Optional controlled state; when omitted, subscribes to the global upload-toast store. */
  state?: UploadToastState | null;
  onDismiss?: () => void;
  /** When true, omits its own fixed positioning wrapper so AppChrome's shared toast stack owns layout. */
  embedded?: boolean;
}

function formatUploadStatusLabel(
  state: UploadToastState,
  progressPct: number
): string {
  if (state.active) {
    const showPct =
      typeof state.bytesTotal === "number" &&
      state.bytesTotal > 0 &&
      progressPct > 0;
    const pctSuffix = showPct ? ` · ${progressPct}%` : "…";
    if (state.total === 1 && state.currentFileName) {
      return `Uploading ${state.currentFileName}${pctSuffix}`;
    }
    const currentStep = Math.min(
      state.completed + state.failed + 1,
      Math.max(1, state.total)
    );
    return `Uploading ${currentStep} of ${state.total}${pctSuffix}`;
  }

  if (state.failed > 0 && state.completed > 0) {
    return `${state.completed} added · ${state.failed} failed`;
  }

  if (state.failed > 0) {
    return state.failed === 1 ? "Upload failed" : `${state.failed} uploads failed`;
  }

  return `Added ${state.completed} ${state.completed === 1 ? "file" : "files"}`;
}

const getServerUploadToastSnapshot = (): UploadToastState | null => null;

export function UploadProgressToast({
  state: controlledState,
  onDismiss,
  embedded = false,
}: UploadProgressToastProps) {
  const isControlled = controlledState !== undefined;
  const hasFullscreenOverlay = useHasFullscreenOverlay();
  const globalState = useSyncExternalStore(
    subscribeUploadToast,
    getUploadToastState,
    getServerUploadToastSnapshot
  );

  const state = isControlled ? controlledState : globalState;
  const handleDismiss = onDismiss ?? dismissGlobalUploadToast;

  const visible = Boolean(state && state.total > 0);
  const progress = state ? computeUploadProgress(state) : 0;
  const progressScale = Math.max(0, Math.min(1, progress / 100));
  const label = state ? formatUploadStatusLabel(state, progress) : "";
  const isComplete = Boolean(state && !state.active && state.failed === 0);
  const hasError = Boolean(state && !state.active && state.failed > 0);
  const canDismiss = Boolean(state && (!state.active || state.failed > 0));

  const toastNode = (
    <AnimatePresence initial={false}>
      {visible && state && (
        <motion.div
          key="upload-progress-toast"
          role="status"
          aria-live="polite"
          variants={glassToastVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="arena-spec-surface arena-spec-pill pointer-events-auto min-w-[220px] max-w-[300px] max-[520px]:w-full max-[520px]:max-w-[320px] rounded-[14px] px-3.5 py-2.5 text-arena-fg select-none"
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
                onClick={handleDismiss}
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
              style={{ transform: `scaleX(${progressScale})` }}
              className={cn(
                "h-full w-full origin-left rounded-full transition-transform duration-150 ease-out",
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
  );

  if (embedded) {
    return toastNode;
  }

  return (
    <div
      className={cn(
        "pointer-events-none fixed z-[77] flex flex-col gap-2 min-[521px]:bottom-5 min-[521px]:right-5 min-[521px]:items-end max-[520px]:inset-x-4 max-[520px]:items-center",
        hasFullscreenOverlay
          ? "max-[520px]:top-[calc(env(safe-area-inset-top)+60px)]"
          : "max-[520px]:top-[calc(env(safe-area-inset-top)+12px)]"
      )}
    >
      {toastNode}
    </div>
  );
}
