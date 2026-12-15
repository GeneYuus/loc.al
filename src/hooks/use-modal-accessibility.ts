"use client";

import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

// Reference-counted body scroll lock & modal stack so nested dialogs
// (e.g., Connect modal over Lightbox) never prematurely unlock scroll or
// trigger Escape on a lower modal layer.
let activeScrollLockCount = 0;
let savedBodyOverflow = "";
let savedBodyPaddingRight = "";
const modalCloseStack: Array<symbol> = [];

function lockBodyScroll(): void {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (activeScrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    savedBodyPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth =
      window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (scrollbarWidth > 0) {
      const computedPadding =
        Number.parseFloat(window.getComputedStyle(document.body).paddingRight) ||
        0;
      document.body.style.paddingRight = `${computedPadding + scrollbarWidth}px`;
    }
  }
  activeScrollLockCount += 1;
}

function unlockBodyScroll(): void {
  if (typeof document === "undefined") return;
  activeScrollLockCount = Math.max(0, activeScrollLockCount - 1);
  if (activeScrollLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
    document.body.style.paddingRight = savedBodyPaddingRight;
  }
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  ).filter((el) => {
    if (el.getAttribute("aria-hidden") === "true") return false;
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden";
  });
}

export interface UseModalAccessibilityOptions {
  open: boolean;
  onClose?: () => void;
  containerRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Set false if the parent manages its own Escape shortcut (e.g. Lightbox editing state) */
  closeOnEscape?: boolean;
  /** Set false for non-blocking overlays that should not lock page scroll */
  lockScroll?: boolean;
}

/**
 * Shared accessible modal behavior for every `role="dialog" aria-modal="true"`
 * surface in `loc.al`:
 * - Body scroll lock with scrollbar-width compensation (nested-safe)
 * - Focus trap (`Tab` / `Shift+Tab`) inside `containerRef`
 * - Top-of-stack `Escape` key dismissal
 * - Restores focus to the triggering element on close
 */
export function useModalAccessibility({
  open,
  onClose,
  containerRef,
  initialFocusRef,
  closeOnEscape = true,
  lockScroll = true,
}: UseModalAccessibilityOptions): void {
  const onCloseRef = useRef(onClose);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;

    const modalToken = Symbol("loc-al-modal");
    modalCloseStack.push(modalToken);
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    if (lockScroll) {
      lockBodyScroll();
    }

    const focusTimer = window.requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      if (initialFocusRef?.current && container.contains(initialFocusRef.current)) {
        initialFocusRef.current.focus();
        return;
      }
      if (container.contains(document.activeElement)) {
        return;
      }
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        if (!container.hasAttribute("tabindex")) {
          container.setAttribute("tabindex", "-1");
        }
        container.focus();
      }
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      const isTopModal =
        modalCloseStack[modalCloseStack.length - 1] === modalToken;
      if (!isTopModal) return;

      if (event.key === "Escape" && closeOnEscape && onCloseRef.current) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab") return;
      const container = containerRef.current;
      if (!container) return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;

      if (event.shiftKey) {
        if (!active || active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else {
        if (!active || active === last || !container.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.removeEventListener("keydown", handleKeyDown);
      const idx = modalCloseStack.lastIndexOf(modalToken);
      if (idx !== -1) {
        modalCloseStack.splice(idx, 1);
      }
      if (lockScroll) {
        unlockBodyScroll();
      }
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected && typeof prev.focus === "function") {
        window.requestAnimationFrame(() => {
          prev.focus();
        });
      }
    };
  }, [open, containerRef, initialFocusRef, closeOnEscape, lockScroll]);
}
