"use client";

import React, { useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, ExternalLink, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { ArenaIcon } from "@/components/ArenaIcon";
import { useClampedPopoverPosition } from "@/hooks/use-clamped-popover-position";
import { useExclusiveFloatingLayer } from "@/hooks/use-floating-layer";
import { glassPopoverVariants } from "@/lib/motion";

export interface BlockCardActionMenuProps {
  open: boolean;
  onClose: () => void;
  triggerRef?: RefObject<HTMLElement | null>;
  safeSourceUrl?: string | null;
  host?: string | null;
  isPinned?: boolean;
  onConnect?: () => void;
  onTogglePin?: () => void;
  onDisconnect?: () => void;
}

const ESTIMATED_MENU_SIZE = { width: 168, height: 148 };

export function BlockCardActionMenu({
  open,
  onClose,
  triggerRef,
  safeSourceUrl,
  host,
  isPinned = false,
  onConnect,
  onTogglePin,
  onDisconnect,
}: BlockCardActionMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const usePortal = triggerRef !== undefined && typeof document !== "undefined";

  useExclusiveFloatingLayer(open, onClose);

  const clampedPos = useClampedPopoverPosition({
    open,
    enabled: usePortal,
    triggerRef,
    popoverRef: menuRef,
    estimatedSize: ESTIMATED_MENU_SIZE,
    align: "end",
    gap: 6,
    padding: 12,
  });

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (triggerRef?.current?.contains(target)) return;
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose, triggerRef]);

  const menuContent = (
    <AnimatePresence>
      {open && (
        <motion.div
          key="block-card-action-menu"
          ref={menuRef}
          role="menu"
          aria-label="Block actions"
          variants={glassPopoverVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={(e) => e.stopPropagation()}
          style={
            usePortal
              ? {
                  top: clampedPos ? clampedPos.top : -9999,
                  left: clampedPos ? clampedPos.left : -9999,
                  maxWidth: clampedPos ? clampedPos.maxWidth : undefined,
                  visibility: clampedPos ? "visible" : "hidden",
                }
              : undefined
          }
          className={`arena-spec-surface arena-spec-popover min-w-[156px] rounded-[10px] p-1 text-left text-xs text-arena-fg ${
            usePortal ? "fixed z-[55]" : ""
          }`}
        >
          {onConnect && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onClose();
                onConnect();
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-arena-fg transition-colors hover:bg-arena-surface-hover"
            >
              <ArrowRight
                className="h-3.5 w-3.5 shrink-0 text-arena-fg-muted"
                aria-hidden="true"
              />
              <span className="truncate">Connect…</span>
            </button>
          )}

          {safeSourceUrl && (
            <a
              role="menuitem"
              href={safeSourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={`Open ${host || "source"}`}
              onClick={() => onClose()}
              className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-arena-fg transition-colors hover:bg-arena-surface-hover"
            >
              <ExternalLink
                className="h-3.5 w-3.5 shrink-0 text-arena-fg-muted"
                aria-hidden="true"
              />
              <span className="truncate">Open source</span>
            </a>
          )}

          {onTogglePin && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onClose();
                onTogglePin();
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-arena-fg transition-colors hover:bg-arena-surface-hover"
            >
              <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-arena-fg-muted">
                <ArenaIcon name={isPinned ? "Unpin" : "Pin"} size={12} />
              </span>
              <span className="truncate">
                {isPinned ? "Unpin block" : "Pin block"}
              </span>
            </button>
          )}

          {onDisconnect && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onClose();
                onDisconnect();
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-arena-private-fg transition-colors hover:bg-arena-private-bg"
            >
              <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Disconnect</span>
            </button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (usePortal) {
    return createPortal(menuContent, document.body);
  }

  return menuContent;
}
