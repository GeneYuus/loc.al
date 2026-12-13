"use client";

import { useCallback, useState } from "react";

export interface UseKeyboardListNavigationOptions<T> {
  items: readonly T[];
  onSelect: (item: T, index: number) => void;
  onEscape?: () => void;
}

/**
 * Keyboard list navigation hook inspired by Are.na's `use-keyboard-list-navigation`.
 * Supports ArrowDown, ArrowUp (wrap-around), Home, End, Enter, and Escape.
 */
export function useKeyboardListNavigation<T>({
  items,
  onSelect,
  onEscape,
}: UseKeyboardListNavigationOptions<T>) {
  const [rawIndex, setRawIndex] = useState(0);

  const activeIndex =
    items.length === 0 ? -1 : Math.min(Math.max(rawIndex, 0), items.length - 1);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "Escape") {
        if (onEscape) {
          event.preventDefault();
          onEscape();
        }
        return;
      }

      if (items.length === 0) return;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        setRawIndex((prev) => {
          const clamped = Math.min(Math.max(prev, 0), items.length - 1);
          return (clamped + 1) % items.length;
        });
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setRawIndex((prev) => {
          const clamped = Math.min(Math.max(prev, 0), items.length - 1);
          return (clamped - 1 + items.length) % items.length;
        });
      } else if (event.key === "Home") {
        event.preventDefault();
        setRawIndex(0);
      } else if (event.key === "End") {
        event.preventDefault();
        setRawIndex(items.length - 1);
      } else if (event.key === "Enter") {
        event.preventDefault();
        const targetIndex = Math.min(Math.max(rawIndex, 0), items.length - 1);
        const item = items[targetIndex];
        if (item !== undefined) {
          onSelect(item, targetIndex);
        }
      }
    },
    [items, onEscape, onSelect, rawIndex]
  );

  return {
    activeIndex,
    setActiveIndex: setRawIndex,
    handleKeyDown,
  };
}
