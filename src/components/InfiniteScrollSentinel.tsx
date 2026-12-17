"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export interface InfiniteScrollBatchResult {
  visibleCount: number;
  hasMore: boolean;
  loadMore: () => void;
}

/**
 * Progressively reveals items in fixed-size batches as the user scrolls.
 * Automatically resets back to `batchSize` whenever `resetKey` changes.
 */
export function useInfiniteScrollBatch(
  totalCount: number,
  batchSize: number,
  resetKey: string,
  enabled: boolean = true
): InfiniteScrollBatchResult {
  const safeBatch = Math.max(1, Math.floor(batchSize));
  const [batchState, setBatchState] = useState(() => ({
    resetKey,
    count: safeBatch,
  }));

  const currentCount =
    batchState.resetKey === resetKey ? batchState.count : safeBatch;
  const effectiveCount = Math.min(currentCount, totalCount);
  const hasMore = enabled && effectiveCount < totalCount;

  const loadMore = useCallback(() => {
    setBatchState((prev) => {
      const base = prev.resetKey === resetKey ? prev.count : safeBatch;
      const next = Math.min(totalCount, base + safeBatch);
      if (prev.resetKey === resetKey && prev.count === next) {
        return prev;
      }
      return {
        resetKey,
        count: next,
      };
    });
  }, [resetKey, totalCount, safeBatch]);

  return {
    visibleCount: effectiveCount,
    hasMore,
    loadMore,
  };
}

export interface InfiniteScrollSentinelProps {
  onIntersect: () => void;
  disabled?: boolean;
  /**
   * Optional key (such as current visibleCount or loaded item count) that re-arms
   * the IntersectionObserver so tall viewports continue filling automatically when
   * the sentinel remains inside the viewport after appending a batch.
   */
  triggerKey?: string | number;
  rootMargin?: string;
  className?: string;
}

export function InfiniteScrollSentinel({
  onIntersect,
  disabled = false,
  triggerKey,
  rootMargin = "320px 0px",
  className,
}: InfiniteScrollSentinelProps) {
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const onIntersectRef = useRef(onIntersect);

  useEffect(() => {
    onIntersectRef.current = onIntersect;
  }, [onIntersect]);

  useEffect(() => {
    const node = nodeRef.current;
    if (disabled || !node || typeof IntersectionObserver === "undefined") {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onIntersectRef.current();
        }
      },
      { rootMargin }
    );
    observer.observe(node);

    return () => {
      observer.disconnect();
    };
  }, [disabled, rootMargin, triggerKey]);

  return (
    <div
      ref={nodeRef}
      aria-hidden="true"
      className={cn("h-4 w-full", className)}
    />
  );
}
