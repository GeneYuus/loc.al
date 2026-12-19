"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Clock } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useAuth } from "@/components/AuthProvider";
import { useHasFullscreenOverlay } from "@/hooks/use-floating-layer";
import { glassToastVariants } from "@/lib/motion";
import { subscribeArenaSyncToast } from "@/lib/sync-toast";
import type { ArenaSyncFeedback } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ToastEntry {
  id: number;
  feedback: ArenaSyncFeedback;
}

const DEFAULT_DISMISS_MS = 2_600;
const ERROR_DISMISS_MS = 4_200;
const MAX_VISIBLE_TOASTS = 2;

function formatToastLabel(feedback: ArenaSyncFeedback): string {
  const title = feedback.channelTitle?.trim();
  switch (feedback.status) {
    case "synced":
      return title ? `Synced · ${title}` : "Synced to Are.na";
    case "queued":
      return "Queued for Are.na";
    case "local_only":
      return "Saved locally";
    case "error":
      return "Are.na sync failed";
  }
}

export interface SyncToastProviderProps {
  /** When true, renders without its own fixed container inside AppChrome's unified toast stack. */
  embedded?: boolean;
}

export function SyncToastProvider({ embedded = false }: SyncToastProviderProps = {}) {
  const { authenticated, arenaConnection } = useAuth();
  const hasFullscreenOverlay = useHasFullscreenOverlay();
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const nextIdRef = useRef(1);
  const timersRef = useRef<Map<number, number>>(new Map());

  const hasArenaWriteScope = Boolean(
    authenticated &&
      arenaConnection?.connected &&
      arenaConnection.scope === "write"
  );
  const hasArenaWriteScopeRef = useRef(hasArenaWriteScope);
  useEffect(() => {
    hasArenaWriteScopeRef.current = hasArenaWriteScope;
  }, [hasArenaWriteScope]);

  const dismissToast = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeArenaSyncToast((feedback) => {
      // Only surface "Saved locally" when the user holds an active Are.na write token
      // and explicitly acted on a local-only channel (never spam guests or disconnected users).
      if (feedback.status === "local_only" && !hasArenaWriteScopeRef.current) {
        return;
      }

      const id = nextIdRef.current++;
      const durationMs =
        feedback.status === "error" ? ERROR_DISMISS_MS : DEFAULT_DISMISS_MS;

      setToasts((prev) => {
        const next = [...prev, { id, feedback }];
        if (next.length > MAX_VISIBLE_TOASTS) {
          const evicted = next.slice(0, next.length - MAX_VISIBLE_TOASTS);
          for (const item of evicted) {
            const existingTimer = timersRef.current.get(item.id);
            if (existingTimer !== undefined) {
              window.clearTimeout(existingTimer);
              timersRef.current.delete(item.id);
            }
          }
          return next.slice(-MAX_VISIBLE_TOASTS);
        }
        return next;
      });

      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, durationMs);
      timersRef.current.set(id, timer);
    });

    const activeTimers = timersRef.current;
    return () => {
      unsubscribe();
      for (const timer of activeTimers.values()) {
        window.clearTimeout(timer);
      }
      activeTimers.clear();
    };
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="false"
      className={
        embedded
          ? "flex flex-col gap-1.5 min-[521px]:items-end max-[520px]:items-center"
          : cn(
              "pointer-events-none fixed z-[77] flex flex-col gap-1.5 min-[521px]:bottom-5 min-[521px]:right-5 min-[521px]:items-end max-[520px]:inset-x-4 max-[520px]:items-center",
              hasFullscreenOverlay
                ? "max-[520px]:top-[calc(env(safe-area-inset-top)+60px)]"
                : "max-[520px]:top-[calc(env(safe-area-inset-top)+12px)]"
            )
      }
    >
      <AnimatePresence initial={false}>
        {toasts.map(({ id, feedback }) => {
          const label = formatToastLabel(feedback);
          const isError = feedback.status === "error";
          const tooltip = feedback.reason?.trim() || label;

          return (
            <motion.div
              key={id}
              variants={glassToastVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              title={tooltip}
              onClick={isError ? () => dismissToast(id) : undefined}
              className={cn(
                "arena-spec-surface arena-spec-pill inline-flex h-[32px] max-w-[300px] max-[520px]:max-w-[calc(100vw-2rem)] items-center gap-2 rounded-full px-3.5 text-xs font-medium leading-none tracking-[-0.005em] text-[var(--arena-fg)] select-none",
                isError ? "pointer-events-auto cursor-pointer" : "pointer-events-none"
              )}
            >
              {feedback.status === "synced" && (
                <span
                  aria-hidden="true"
                  className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-arena-open-bg text-arena-open-fg"
                >
                  <Check className="h-2.5 w-2.5 stroke-[2.6]" />
                </span>
              )}
              {feedback.status === "queued" && (
                <Clock
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0 text-arena-fg-muted"
                />
              )}
              {feedback.status === "local_only" && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-arena-fg-muted/70"
                />
              )}
              {feedback.status === "error" && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--arena-danger)]"
                />
              )}
              <span className="truncate">{label}</span>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
