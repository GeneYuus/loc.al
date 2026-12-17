"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Clock } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useAuth } from "@/components/AuthProvider";
import { subscribeArenaSyncToast } from "@/lib/sync-toast";
import type { ArenaSyncFeedback } from "@/lib/types";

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

export function SyncToastProvider() {
  const { authenticated, arenaConnection } = useAuth();
  const prefersReducedMotion = useReducedMotion();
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
      className="pointer-events-none fixed z-[76] flex flex-col gap-1.5 min-[521px]:bottom-5 min-[521px]:right-5 min-[521px]:items-end max-[520px]:top-[calc(env(safe-area-inset-top)+12px)] max-[520px]:left-1/2 max-[520px]:-translate-x-1/2 max-[520px]:items-center"
    >
      <AnimatePresence initial={false}>
        {toasts.map(({ id, feedback }) => {
          const label = formatToastLabel(feedback);
          const isError = feedback.status === "error";
          const tooltip = feedback.reason?.trim() || label;

          return (
            <motion.div
              key={id}
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 6 }
              }
              animate={
                prefersReducedMotion
                  ? { opacity: 1 }
                  : { opacity: 1, y: 0 }
              }
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, y: 4 }
              }
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              title={tooltip}
              onClick={isError ? () => dismissToast(id) : undefined}
              className={`arena-liquid-glass-pill inline-flex h-[30px] max-w-[260px] items-center gap-2 px-3 text-[11px] font-medium leading-none tracking-[-0.005em] text-[var(--arena-fg)] select-none ${
                isError ? "pointer-events-auto cursor-pointer" : "pointer-events-none"
              }`}
            >
              {feedback.status === "synced" && (
                <span
                  aria-hidden="true"
                  className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                >
                  <Check className="h-2.5 w-2.5 stroke-[2.6]" />
                </span>
              )}
              {feedback.status === "queued" && (
                <Clock
                  aria-hidden="true"
                  className="h-3 w-3 shrink-0 text-[var(--arena-muted)]"
                />
              )}
              {feedback.status === "local_only" && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--arena-muted)]/70"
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
