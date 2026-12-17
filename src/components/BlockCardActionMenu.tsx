"use client";

import React, { useEffect, useRef } from "react";
import { ExternalLink, X } from "lucide-react";
import { ArenaIcon } from "@/components/ArenaIcon";

export interface BlockCardActionMenuProps {
  open: boolean;
  onClose: () => void;
  safeSourceUrl?: string | null;
  host?: string | null;
  isPinned?: boolean;
  onTogglePin?: () => void;
  onDisconnect?: () => void;
}

export function BlockCardActionMenu({
  open,
  onClose,
  safeSourceUrl,
  host,
  isPinned = false,
  onTogglePin,
  onDisconnect,
}: BlockCardActionMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (target.closest("[data-block-menu-trigger='true']")) return;
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Block actions"
      onClick={(e) => e.stopPropagation()}
      className="arena-liquid-glass-menu min-w-[152px] rounded-[10px] p-1 text-left text-xs text-arena-fg"
    >
      {safeSourceUrl && (
        <a
          role="menuitem"
          href={safeSourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={`Open ${host || "source"}`}
          onClick={() => onClose()}
          className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-arena-fg transition-colors hover:bg-arena-surface-hover"
        >
          <ExternalLink className="h-3.5 w-3.5 shrink-0 text-arena-fg-muted" aria-hidden="true" />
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
          className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-arena-fg transition-colors hover:bg-arena-surface-hover"
        >
          <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-arena-fg-muted">
            <ArenaIcon name={isPinned ? "Unpin" : "Pin"} size={12} />
          </span>
          <span className="truncate">{isPinned ? "Unpin block" : "Pin block"}</span>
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
          className="flex w-full cursor-pointer items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-left text-arena-private-fg transition-colors hover:bg-arena-private-bg"
        >
          <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">Disconnect</span>
        </button>
      )}
    </div>
  );
}
