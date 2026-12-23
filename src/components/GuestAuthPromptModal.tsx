"use client";

import React, { useRef } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import {
  useDismissFloatingLayersOnOpen,
  useIsClient,
} from "@/hooks/use-floating-layer";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import { backdropVariants, glassModalVariants } from "@/lib/motion";

export interface GuestAuthPromptModalProps {
  open: boolean;
  actionLabel: string;
  onClose: () => void;
}

export function GuestAuthPromptModal({
  open,
  actionLabel,
  onClose,
}: GuestAuthPromptModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const isClient = useIsClient();

  useDismissFloatingLayersOnOpen(open);

  useModalAccessibility({
    containerRef: dialogRef,
    open,
    onClose,
  });

  if (!isClient) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="guest-auth-prompt-modal"
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="arena-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="guest-auth-prompt-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <LiquidGlassSurface
            ref={dialogRef}
            variant="modal"
            specularSheen
            variants={glassModalVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl p-6 text-arena-fg"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="guest-auth-prompt-title"
                  className="text-base font-medium text-arena-fg"
                >
                  Sign in to {actionLabel}
                </h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close prompt"
                className="cursor-pointer rounded-[var(--arena-radius-1)] p-1 text-arena-fg-muted hover:bg-arena-surface hover:text-arena-fg"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <p className="mt-3 text-sm leading-relaxed text-arena-fg-secondary">
              Browsing public channels, blocks, search, and the Are.na Bridge is open
              to guests. Sign in or create a local account to save changes, curate
              private channels, or connect your Are.na account.
            </p>

            <div className="mt-6 flex flex-wrap items-center gap-2.5">
              <Link
                href="/login"
                onClick={onClose}
                className="inline-flex items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90"
              >
                Sign in
              </Link>
              <Link
                href="/setup"
                onClick={onClose}
                className="inline-flex items-center justify-center rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg transition-colors hover:bg-arena-surface"
              >
                Create account &amp; Setup
              </Link>
              <button
                type="button"
                onClick={onClose}
                className="ml-auto cursor-pointer px-2 py-2 text-xs text-arena-fg-muted hover:text-arena-fg"
              >
                Continue browsing
              </button>
            </div>
          </LiquidGlassSurface>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
