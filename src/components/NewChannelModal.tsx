"use client";

import React, { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { X } from "lucide-react";
import { ArenaIcon, type ArenaIconName } from "@/components/ArenaIcon";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import {
  useDismissFloatingLayersOnOpen,
  useIsClient,
} from "@/hooks/use-floating-layer";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import { backdropVariants, glassModalVariants } from "@/lib/motion";
import type { ChannelVisibility } from "@/lib/tokens";
import type { ChannelSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { emitVaultMutation } from "@/lib/vault-events";

const VISIBILITY_OPTIONS: ReadonlyArray<{
  value: ChannelVisibility;
  label: string;
  hint: string;
  icon: ArenaIconName;
  activeClass: string;
}> = [
  {
    value: "open",
    label: "Open",
    hint: "Viewable and connectable",
    icon: "Open",
    activeClass: "arena-channel-open",
  },
  {
    value: "closed",
    label: "Closed",
    hint: "Readable, owner-curated",
    icon: "Closed",
    activeClass: "arena-channel-closed",
  },
  {
    value: "private",
    label: "Private",
    hint: "Owner-only local archive",
    icon: "Private",
    activeClass: "arena-channel-private",
  },
];

export interface NewChannelModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (channel: ChannelSummary) => void;
}

export function NewChannelModal({
  open,
  onClose,
  onCreated,
}: NewChannelModalProps) {
  const [title, setTitle] = useState("");
  const [descriptionMd, setDescriptionMd] = useState("");
  const [visibility, setVisibility] = useState<ChannelVisibility>("closed");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const isClient = useIsClient();

  useDismissFloatingLayersOnOpen(open);

  useModalAccessibility({
    containerRef: dialogRef,
    open,
    onClose,
  });

  // Modal visibility is handled by AnimatePresence below for smooth spring exits

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError("Channel title is required.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const response = await fetch("/api/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          descriptionMd: descriptionMd.trim() || null,
          visibility,
        }),
      });

      const payload = (await response.json()) as {
        channel?: ChannelSummary;
        error?: string;
      };

      if (!response.ok || !payload.channel) {
        setError(payload.error ?? "Failed to create channel.");
        return;
      }

      setTitle("");
      setDescriptionMd("");
      setVisibility("closed");
      emitVaultMutation({
        kind: "channel-created",
        channelId: payload.channel.id,
        channelSlug: payload.channel.slug,
      });
      onCreated(payload.channel);
      onClose();
    } catch {
      setError("Network error while creating channel.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!isClient) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="new-channel-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-channel-title"
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          className="arena-modal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-4 max-[520px]:items-end max-[520px]:p-0"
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
            className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl p-6 max-[520px]:rounded-t-2xl max-[520px]:rounded-b-none max-[520px]:border-x-0 max-[520px]:border-b-0 max-[520px]:px-5 max-[520px]:pt-3 max-[520px]:pb-[calc(1.25rem+env(safe-area-inset-bottom))]"
          >
        <div className="mb-2 flex justify-center min-[521px]:hidden" aria-hidden="true">
          <span className="arena-sheet-handle" />
        </div>
        <div className="flex items-center justify-between gap-4 border-b border-[var(--arena-glass-border)] pb-4">
          <h2
            id="new-channel-title"
            className="text-base font-medium text-arena-fg"
          >
            New Channel
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="inline-flex min-h-[44px] min-w-[44px] cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] text-arena-fg-muted transition-colors hover:bg-arena-surface hover:text-arena-fg"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-5">
          <div className="space-y-1.5">
            <label
              htmlFor="channel-title-input"
              className="block text-xs font-medium text-arena-fg-secondary"
            >
              Title
            </label>
            <input
              id="channel-title-input"
              type="text"
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Vernacular Interfaces"
              className="w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
            />
          </div>

          <div className="space-y-2">
            <span className="block text-xs font-medium text-arena-fg-secondary">
              Visibility
            </span>
            <div className="grid grid-cols-1 gap-2 min-[521px]:grid-cols-3">
              {VISIBILITY_OPTIONS.map((opt) => {
                const active = visibility === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setVisibility(opt.value)}
                    className={cn(
                      "cursor-pointer rounded-[var(--arena-radius-1)] border p-3 text-left transition-colors",
                      active
                        ? opt.activeClass
                        : "border-arena-border bg-arena-bg text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                    )}
                  >
                    <div className="flex items-center gap-1.5 text-xs font-medium">
                      <ArenaIcon name={opt.icon} size={13} />
                      <span>{opt.label}</span>
                    </div>
                    <p className="mt-1 text-[11px] leading-snug opacity-80">
                      {opt.hint}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="channel-desc-input"
              className="block text-xs font-medium text-arena-fg-secondary"
            >
              Description (Markdown)
            </label>
            <textarea
              id="channel-desc-input"
              rows={3}
              value={descriptionMd}
              onChange={(e) => setDescriptionMd(e.target.value)}
              placeholder="Optional research scope, references, or curation notes..."
              className="w-full resize-y rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
            />
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3 py-2 text-xs text-arena-private-fg"
            >
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-[var(--arena-glass-border)] pt-4">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center whitespace-nowrap rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? "Creating..." : "Create Channel"}
            </button>
          </div>
        </form>
          </LiquidGlassSurface>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
