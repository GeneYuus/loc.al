"use client";

import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import {
  activateFloatingLayer,
  dismissAllFloatingLayers,
  hasActiveFullscreenOverlay,
  registerFullscreenOverlay,
  releaseFloatingLayer,
  subscribeFullscreenOverlay,
} from "@/lib/floating-layer";

const subscribeClientHydration = () => () => {};
const getClientTrue = () => true;
const getServerFalse = () => false;

/**
 * Hydration-safe client detection for document.body portals without causing
 * React hydration mismatches or setState-in-effect warnings.
 */
export function useIsClient(): boolean {
  return useSyncExternalStore(
    subscribeClientHydration,
    getClientTrue,
    getServerFalse
  );
}

/**
 * Enforces exclusive single-popover behavior: whenever `open` transitions to
 * true, any other open floating popover/dropdown across the app is closed
 * automatically.
 */
export function useExclusiveFloatingLayer(
  open: boolean,
  onClose: () => void,
  customId?: string
): void {
  const generatedId = useId();
  const layerId = customId ?? generatedId;
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) {
      releaseFloatingLayer(layerId);
      return;
    }

    activateFloatingLayer(layerId, () => {
      onCloseRef.current();
    });

    return () => {
      releaseFloatingLayer(layerId);
    };
  }, [open, layerId]);
}

/**
 * Dismisses any open floating popovers, dropdowns, or mobile dock sheets
 * whenever a higher-priority layer (modal, fullscreen viewer, drag-and-drop
 * upload veil) becomes active.
 */
export function useDismissFloatingLayersOnOpen(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    dismissAllFloatingLayers();
  }, [open]);
}

/**
 * Registers an active fullscreen viewer (BlockLightbox modal, PresentationMode)
 * so the unified toast stack on mobile clears its top navigation bar.
 */
export function useFullscreenOverlayRegistration(
  active: boolean,
  customId?: string
): void {
  const generatedId = useId();
  const overlayId = customId ?? generatedId;

  useEffect(() => {
    if (!active) return;
    return registerFullscreenOverlay(overlayId);
  }, [active, overlayId]);
}

/**
 * Subscribes to whether any fullscreen viewer is currently mounted.
 */
export function useHasFullscreenOverlay(): boolean {
  return useSyncExternalStore(
    subscribeFullscreenOverlay,
    hasActiveFullscreenOverlay,
    getServerFalse
  );
}
