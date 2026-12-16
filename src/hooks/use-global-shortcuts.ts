"use client";

import { useEffect, useRef } from "react";
import {
  GLOBAL_CHORD_ROUTES,
  GLOBAL_CHORD_TIMEOUT_MS,
  hasOpenModalDialog,
  isEditableTarget,
  resolveGlobalChordRoute,
  type EditableTargetLike,
} from "@/lib/global-shortcuts";

export {
  GLOBAL_CHORD_ROUTES,
  GLOBAL_CHORD_TIMEOUT_MS,
  hasOpenModalDialog,
  isEditableTarget,
  resolveGlobalChordRoute,
  type EditableTargetLike,
};

export interface UseGlobalShortcutsOptions {
  onNavigate: (href: string) => void;
  onFocusSearch?: () => boolean;
  onOpenAddBlock?: () => void;
  canOpenAddBlock?: boolean;
  enabled?: boolean;
}

/**
 * Zero-clutter global keyboard navigation mounted once in AppChrome:
 *   `/`      -> Focus TopBar search
 *   `g`+`h`  -> `/` (Feed)
 *   `g`+`e`  -> `/?mode=explore` (Explore)
 *   `g`+`o`  -> `/offline` (Offline View)
 *   `g`+`b`  -> `/bridge` (Are.na Browse & Mirror)
 *   `g`+`s`  -> `/settings` (Settings)
 *   `n`      -> Open AddBlockModal (when signed in)
 */
export function useGlobalShortcuts({
  onNavigate,
  onFocusSearch,
  onOpenAddBlock,
  canOpenAddBlock = false,
  enabled = true,
}: UseGlobalShortcutsOptions): void {
  const pendingGUntilRef = useRef<number>(0);
  const callbacksRef = useRef({
    onNavigate,
    onFocusSearch,
    onOpenAddBlock,
    canOpenAddBlock,
  });

  useEffect(() => {
    callbacksRef.current = {
      onNavigate,
      onFocusSearch,
      onOpenAddBlock,
      canOpenAddBlock,
    };
  }, [onNavigate, onFocusSearch, onOpenAddBlock, canOpenAddBlock]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        pendingGUntilRef.current = 0;
        return;
      }

      if (
        isEditableTarget(event.target) ||
        isEditableTarget(document.activeElement) ||
        hasOpenModalDialog(document)
      ) {
        pendingGUntilRef.current = 0;
        return;
      }

      const key = event.key;
      const now = Date.now();

      if (key === "Escape") {
        pendingGUntilRef.current = 0;
        return;
      }

      // Resolve pending `g + <key>` navigation chord
      if (pendingGUntilRef.current > now) {
        pendingGUntilRef.current = 0;
        const targetRoute = resolveGlobalChordRoute(key);
        if (targetRoute) {
          event.preventDefault();
          callbacksRef.current.onNavigate(targetRoute);
          return;
        }
      }

      if (key === "/") {
        if (callbacksRef.current.onFocusSearch?.()) {
          event.preventDefault();
        }
        return;
      }

      if (key === "g" && !event.shiftKey) {
        pendingGUntilRef.current = now + GLOBAL_CHORD_TIMEOUT_MS;
        return;
      }

      if (key === "n" && !event.shiftKey) {
        if (callbacksRef.current.canOpenAddBlock && callbacksRef.current.onOpenAddBlock) {
          event.preventDefault();
          callbacksRef.current.onOpenAddBlock();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [enabled]);
}
