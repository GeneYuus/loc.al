"use client";

import React, { useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { BlockLightbox } from "@/components/BlockLightbox";
import { useLightboxNav } from "@/components/LightboxNavProvider";

export interface InterceptingBlockModalProps {
  blockId: string;
}

export function InterceptingBlockModal({
  blockId,
}: InterceptingBlockModalProps) {
  const router = useRouter();
  const { siblingIds, stepToBlock, notifyBlockMutated } = useLightboxNav();

  const currentIndex = useMemo(
    () => siblingIds.indexOf(blockId),
    [blockId, siblingIds]
  );

  const prevId = currentIndex > 0 ? siblingIds[currentIndex - 1] : null;
  const nextId =
    currentIndex >= 0 && currentIndex < siblingIds.length - 1
      ? siblingIds[currentIndex + 1]
      : null;

  const handleClose = useCallback(() => {
    router.back();
  }, [router]);

  return (
    <BlockLightbox
      blockId={blockId}
      mode="modal"
      onClose={handleClose}
      onPrev={prevId ? () => stepToBlock(prevId) : undefined}
      onNext={nextId ? () => stepToBlock(nextId) : undefined}
      onBlockChanged={notifyBlockMutated}
      onBlockDeleted={() => {
        notifyBlockMutated();
      }}
    />
  );
}
