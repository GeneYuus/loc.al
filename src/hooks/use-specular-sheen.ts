"use client";

import { useEffect, type RefObject } from "react";
import { attachSpecularSheen, clearSpecularStyles } from "@/lib/specular-fx";

/**
 * Thin client React hook wrapper around attachSpecularSheen.
 * Kept in src/hooks/ so src/lib/specular-fx.ts stays 100% React-free and
 * safely importable under --conditions=react-server.
 */
export function useSpecularSheen(
  ref: RefObject<HTMLElement | null>,
  enabled = false
): void {
  useEffect(() => {
    if (!enabled) {
      if (ref.current) {
        clearSpecularStyles(ref.current);
      }
      return;
    }
    return attachSpecularSheen(ref.current, { enabled: true });
  }, [ref, enabled]);
}
