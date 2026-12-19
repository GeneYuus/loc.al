/**
 * Canonical elevation ladder and lightweight client-side coordinators for
 * overlapping floating layers in loc.al:
 *
 * 1. Exclusive Floating Popover Coordinator — guarantees at most ONE floating
 *    popover, dropdown menu, or mobile dock sheet is open at a time, and
 *    auto-dismisses all floating popovers whenever a modal, fullscreen viewer,
 *    drag-and-drop upload veil, or route navigation activates.
 *
 * 2. Fullscreen Overlay Registry — tracks active fullscreen viewers
 *    (BlockLightbox modal, PresentationMode) so the unified animated toast
 *    stack on mobile clears their top navigation bars cleanly.
 */

export const Z_INDEX_LADDER = {
  stickyTableHeader: 10,
  cardHoverOverlay: 20,
  desktopHeader: 30,
  activeCard: 30,
  mobileDock: 40,
  navPopover: 50,
  floatingPopover: 55,
  dragUploadVeil: 58,
  modal: 60,
  fullscreenOverlay: 70,
  nestedModal: 75,
  toastStack: 77,
  vaultSplash: 80,
  commandPalette: 85,
} as const;

export type ZIndexLayerName = keyof typeof Z_INDEX_LADDER;

type CloseFn = () => void;

const activeFloatingLayers = new Map<string, CloseFn>();

/**
 * Marks `id` as the sole active floating popover/dropdown. Any other currently
 * open floating layers are closed synchronously via their registered callbacks.
 */
export function activateFloatingLayer(id: string, close: CloseFn): void {
  const toDismiss: Array<[string, CloseFn]> = [];
  for (const [existingId, existingClose] of activeFloatingLayers.entries()) {
    if (existingId !== id) {
      toDismiss.push([existingId, existingClose]);
    }
  }

  for (const [existingId] of toDismiss) {
    activeFloatingLayers.delete(existingId);
  }

  activeFloatingLayers.set(id, close);

  for (const [, existingClose] of toDismiss) {
    try {
      existingClose();
    } catch {
      // Ignore errors from already-unmounted listeners
    }
  }
}

/**
 * Releases `id` from the active floating layer registry when it closes normally
 * or unmounts.
 */
export function releaseFloatingLayer(id: string): void {
  activeFloatingLayers.delete(id);
}

/**
 * Dismisses every currently open floating popover, dropdown, or mobile dock
 * sheet. Called when modals, fullscreen viewers, drag veils, or route changes
 * take focus.
 */
export function dismissAllFloatingLayers(): void {
  if (activeFloatingLayers.size === 0) return;
  const entries = Array.from(activeFloatingLayers.values());
  activeFloatingLayers.clear();
  for (const close of entries) {
    try {
      close();
    } catch {
      // Ignore errors from stale callbacks
    }
  }
}

export function getActiveFloatingLayerId(): string | null {
  for (const id of activeFloatingLayers.keys()) {
    return id;
  }
  return null;
}

export function getActiveFloatingLayerCount(): number {
  return activeFloatingLayers.size;
}

export function resetFloatingLayerRegistryForTests(): void {
  activeFloatingLayers.clear();
}

/* ─── Fullscreen Overlay Registry (Adaptive Mobile Toast Clearance) ─── */

const activeFullscreenOverlays = new Set<string>();
const fullscreenListeners = new Set<() => void>();

function notifyFullscreenListeners(): void {
  for (const listener of fullscreenListeners) {
    try {
      listener();
    } catch {
      // Ignore listener exceptions
    }
  }
}

/**
 * Registers an active fullscreen viewer (BlockLightbox modal, PresentationMode)
 * so the shared toast stack automatically clears mobile top navigation bars.
 */
export function registerFullscreenOverlay(id: string): () => void {
  const alreadyPresent = activeFullscreenOverlays.has(id);
  activeFullscreenOverlays.add(id);
  if (!alreadyPresent) {
    notifyFullscreenListeners();
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (activeFullscreenOverlays.delete(id)) {
      notifyFullscreenListeners();
    }
  };
}

export function hasActiveFullscreenOverlay(): boolean {
  return activeFullscreenOverlays.size > 0;
}

export function getActiveFullscreenOverlayCount(): number {
  return activeFullscreenOverlays.size;
}

export function subscribeFullscreenOverlay(listener: () => void): () => void {
  fullscreenListeners.add(listener);
  return () => {
    fullscreenListeners.delete(listener);
  };
}

export function resetFullscreenOverlayRegistryForTests(): void {
  activeFullscreenOverlays.clear();
  fullscreenListeners.clear();
}
