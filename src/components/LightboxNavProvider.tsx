"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";

interface LightboxNavContextValue {
  siblingIds: string[];
  openBlockModal: (
    blockId: string,
    orderedSiblingIds?: string[],
    onMutated?: () => void
  ) => void;
  stepToBlock: (blockId: string) => void;
  notifyBlockMutated: () => void;
  clearLightboxNav: () => void;
}

const LightboxNavContext = createContext<LightboxNavContextValue | null>(null);

export function LightboxNavProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [siblingIds, setSiblingIds] = useState<string[]>([]);
  const onMutatedRef = useRef<(() => void) | undefined>(undefined);

  const openBlockModal = useCallback(
    (
      blockId: string,
      orderedSiblingIds?: string[],
      onMutated?: () => void
    ) => {
      const nextSiblings =
        orderedSiblingIds && orderedSiblingIds.length > 0
          ? orderedSiblingIds
          : [blockId];
      setSiblingIds(nextSiblings);
      onMutatedRef.current = onMutated;
      router.push(`/block/${encodeURIComponent(blockId)}`, { scroll: false });
    },
    [router]
  );

  const stepToBlock = useCallback(
    (blockId: string) => {
      router.replace(`/block/${encodeURIComponent(blockId)}`, {
        scroll: false,
      });
    },
    [router]
  );

  const notifyBlockMutated = useCallback(() => {
    onMutatedRef.current?.();
  }, []);

  const clearLightboxNav = useCallback(() => {
    setSiblingIds([]);
    onMutatedRef.current = undefined;
  }, []);

  const value = useMemo<LightboxNavContextValue>(
    () => ({
      siblingIds,
      openBlockModal,
      stepToBlock,
      notifyBlockMutated,
      clearLightboxNav,
    }),
    [
      clearLightboxNav,
      notifyBlockMutated,
      openBlockModal,
      siblingIds,
      stepToBlock,
    ]
  );

  return (
    <LightboxNavContext.Provider value={value}>
      {children}
    </LightboxNavContext.Provider>
  );
}

export function useLightboxNav(): LightboxNavContextValue {
  const ctx = useContext(LightboxNavContext);
  const router = useRouter();

  return useMemo(() => {
    if (ctx) return ctx;
    return {
      siblingIds: [],
      openBlockModal: (blockId: string) => {
        router.push(`/block/${encodeURIComponent(blockId)}`, { scroll: false });
      },
      stepToBlock: (blockId: string) => {
        router.replace(`/block/${encodeURIComponent(blockId)}`, {
          scroll: false,
        });
      },
      notifyBlockMutated: () => undefined,
      clearLightboxNav: () => undefined,
    };
  }, [ctx, router]);
}
