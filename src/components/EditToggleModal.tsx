"use client";

import {
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, X } from "lucide-react";
import { LiquidGlassSurface } from "@/components/LiquidGlassSurface";
import { useDismissFloatingLayersOnOpen } from "@/hooks/use-floating-layer";
import { useModalAccessibility } from "@/hooks/use-modal-accessibility";
import {
  backdropVariants,
  glassModalVariants,
  sheetBottomVariants,
} from "@/lib/motion";

export interface EditToggleModalSection {
  id: string;
  label: string;
  description?: string;
  content: ReactNode;
}

export interface EditToggleModalDangerZone {
  title: string;
  description: string;
  actionLabel: string;
  confirmLabel: string;
  busyLabel?: string;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
}

export interface EditToggleModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  layer?: "workspace" | "nested";
  size?: "sm" | "md" | "lg";
  sections?: EditToggleModalSection[];
  children?: ReactNode;
  dangerZone?: EditToggleModalDangerZone;
  footer?: ReactNode;
  error?: string | null;
  initialFocusRef?: RefObject<HTMLElement | null>;
}

const MOBILE_SHEET_QUERY = "(max-width: 520px)";

function subscribeMobileSheet(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const mq = window.matchMedia(MOBILE_SHEET_QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

function getMobileSheetSnapshot(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia(MOBILE_SHEET_QUERY).matches;
}

function subscribeClientHydration(): () => void {
  return () => {};
}

const SIZE_CLASSES: Record<"sm" | "md" | "lg", string> = {
  sm: "max-w-[420px]",
  md: "max-w-[520px]",
  lg: "max-w-[600px]",
};

function DangerZoneBlock({ dangerZone }: { dangerZone: EditToggleModalDangerZone }) {
  const [confirming, setConfirming] = useState(false);

  return (
    <section
      aria-label={dangerZone.title}
      className="border-t border-[var(--arena-glass-border)] pt-4"
    >
      <div className="rounded-[var(--arena-radius-1)] border border-[var(--arena-danger)]/35 bg-[var(--arena-danger-bg)]/45 p-3.5">
        <div className="flex items-start gap-2.5">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--arena-danger)]"
            aria-hidden="true"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--arena-danger)]">
              {dangerZone.title}
            </h3>
            <p className="text-xs leading-relaxed text-[var(--arena-fg-muted)]">
              {dangerZone.description}
            </p>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          {!confirming ? (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              disabled={dangerZone.busy}
              className="inline-flex min-h-[34px] max-[520px]:min-h-[44px] max-[520px]:w-full cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-[var(--arena-danger)]/45 bg-[var(--arena-bg)] px-3 py-1.5 text-xs font-medium text-[var(--arena-danger)] transition-colors hover:bg-[var(--arena-danger)] hover:text-[var(--arena-bg)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {dangerZone.actionLabel}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setConfirming(false)}
                disabled={dangerZone.busy}
                className="inline-flex min-h-[34px] max-[520px]:min-h-[44px] max-[520px]:flex-1 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-[var(--arena-border)] bg-[var(--arena-bg)] px-3 py-1.5 text-xs font-medium text-[var(--arena-fg-muted)] transition-colors hover:border-[var(--arena-border-strong)] hover:text-[var(--arena-fg)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await dangerZone.onConfirm();
                  } finally {
                    setConfirming(false);
                  }
                }}
                disabled={dangerZone.busy}
                className="inline-flex min-h-[34px] max-[520px]:min-h-[44px] max-[520px]:flex-1 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border border-[var(--arena-danger)] bg-[var(--arena-danger)] px-3 py-1.5 text-xs font-semibold text-[var(--arena-bg)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {dangerZone.busy
                  ? dangerZone.busyLabel ?? "Working…"
                  : dangerZone.confirmLabel}
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export function EditToggleModal({
  open,
  onClose,
  title,
  subtitle,
  icon,
  layer = "workspace",
  size = "md",
  sections,
  children,
  dangerZone,
  footer,
  error,
  initialFocusRef,
}: EditToggleModalProps) {
  const titleId = useId();
  const subtitleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  const isClient = useSyncExternalStore(
    subscribeClientHydration,
    () => true,
    () => false
  );

  const isMobileSheet = useSyncExternalStore(
    subscribeMobileSheet,
    getMobileSheetSnapshot,
    () => false
  );

  useDismissFloatingLayersOnOpen(open);

  useModalAccessibility({
    open,
    onClose,
    containerRef: dialogRef,
    initialFocusRef,
  });

  if (!isClient) return null;

  const zClass = layer === "nested" ? "z-[75]" : "z-[60]";
  const sizeClass = SIZE_CLASSES[size];

  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          key="edit-toggle-modal-overlay"
          variants={backdropVariants}
          initial="hidden"
          animate="visible"
          exit="exit"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              onClose();
            }
          }}
          className={`arena-modal-backdrop fixed inset-0 ${zClass} flex ${
            isMobileSheet
              ? "items-end justify-center p-0"
              : "items-center justify-center p-4"
          }`}
          data-layer={layer}
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={subtitle ? subtitleId : undefined}
            variants={isMobileSheet ? sheetBottomVariants : glassModalVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            onClick={(event) => event.stopPropagation()}
            className={`arena-edit-modal-sheet w-full ${
              isMobileSheet ? "max-w-full" : sizeClass
            }`}
          >
            <LiquidGlassSurface
              variant="modal"
              specularSheen
              className={`flex max-h-[86dvh] w-full flex-col overflow-hidden ${
                isMobileSheet
                  ? "rounded-t-2xl rounded-b-none border-b-0"
                  : "rounded-[var(--arena-radius-2)]"
              }`}
            >
              {isMobileSheet ? (
                <div
                  className="flex shrink-0 justify-center pt-2.5 pb-1"
                  aria-hidden="true"
                >
                  <div className="arena-sheet-handle" />
                </div>
              ) : null}

              {/* Modal header */}
              <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--arena-glass-border)] px-5 py-3.5">
                <div className="flex min-w-0 items-start gap-2.5">
                  {icon ? (
                    <span
                      className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--arena-radius-1)] border border-[var(--arena-border)] bg-[var(--arena-surface)] text-[var(--arena-fg-muted)]"
                      aria-hidden="true"
                    >
                      {icon}
                    </span>
                  ) : null}
                  <div className="min-w-0">
                    <h2
                      id={titleId}
                      className="truncate text-sm font-semibold text-[var(--arena-fg)]"
                    >
                      {title}
                    </h2>
                    {subtitle ? (
                      <p
                        id={subtitleId}
                        className="mt-0.5 truncate text-xs text-[var(--arena-fg-muted)]"
                      >
                        {subtitle}
                      </p>
                    ) : null}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onClose}
                  aria-label={`Close ${title}`}
                  className="inline-flex h-8 w-8 max-[520px]:h-11 max-[520px]:w-11 shrink-0 cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] text-[var(--arena-fg-muted)] transition-colors hover:bg-[var(--arena-surface-hover)] hover:text-[var(--arena-fg)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              {/* Scrollable body */}
              <div
                className={`flex-1 space-y-5 overflow-y-auto px-5 py-4 ${
                  !footer && isMobileSheet
                    ? "pb-[max(0.875rem,env(safe-area-inset-bottom))]"
                    : ""
                }`}
              >
                {error ? (
                  <div
                    role="alert"
                    className="rounded-[var(--arena-radius-1)] border border-[var(--arena-danger)]/40 bg-[var(--arena-danger-bg)] px-3 py-2 text-xs text-[var(--arena-danger)]"
                  >
                    {error}
                  </div>
                ) : null}

                {sections && sections.length > 0
                  ? sections.map((section, idx) => (
                      <section
                        key={section.id}
                        aria-labelledby={`${titleId}-sec-${section.id}`}
                        className={
                          idx > 0
                            ? "border-t border-[var(--arena-glass-border)] pt-4"
                            : ""
                        }
                      >
                        <div className="mb-2.5">
                          <h3
                            id={`${titleId}-sec-${section.id}`}
                            className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--arena-fg-muted)]"
                          >
                            {section.label}
                          </h3>
                          {section.description ? (
                            <p className="mt-0.5 text-xs text-[var(--arena-fg-subtle)]">
                              {section.description}
                            </p>
                          ) : null}
                        </div>
                        <div className="space-y-3">{section.content}</div>
                      </section>
                    ))
                  : null}

                {children}

                {dangerZone ? <DangerZoneBlock dangerZone={dangerZone} /> : null}
              </div>

              {/* Optional sticky footer */}
              {footer ? (
                <div
                  className={`shrink-0 border-t border-[var(--arena-glass-border)] bg-transparent px-5 py-3 ${
                    isMobileSheet
                      ? "pb-[max(0.875rem,env(safe-area-inset-bottom))]"
                      : ""
                  }`}
                >
                  {footer}
                </div>
              ) : null}
            </LiquidGlassSurface>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body
  );
}
