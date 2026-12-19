export interface UploadToastState {
  active: boolean;
  total: number;
  completed: number;
  failed: number;
  currentFileName: string | null;
  errorMessage: string | null;
  bytesLoaded?: number;
  bytesTotal?: number;
}

type UploadToastListener = (state: UploadToastState | null) => void;

let currentState: UploadToastState | null = null;
let autoDismissTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<UploadToastListener>();

function notify(): void {
  for (const listener of listeners) {
    try {
      listener(currentState);
    } catch {
      // Ignore subscriber errors so upload publishing stays resilient.
    }
  }
}

export function getUploadToastState(): UploadToastState | null {
  return currentState;
}

export function cancelUploadToastDismiss(): void {
  if (autoDismissTimer !== null) {
    clearTimeout(autoDismissTimer);
    autoDismissTimer = null;
  }
}

export function publishUploadToast(
  next:
    | UploadToastState
    | null
    | ((prev: UploadToastState | null) => UploadToastState | null)
): void {
  cancelUploadToastDismiss();
  currentState = typeof next === "function" ? next(currentState) : next;
  notify();
}

export function dismissUploadToast(): void {
  cancelUploadToastDismiss();
  if (currentState === null) return;
  currentState = null;
  notify();
}

export function scheduleUploadToastDismiss(delayMs = 2200): void {
  cancelUploadToastDismiss();
  autoDismissTimer = setTimeout(() => {
    autoDismissTimer = null;
    currentState = null;
    notify();
  }, delayMs);
}

export function subscribeUploadToast(listener: UploadToastListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
