export const GLOBAL_CHORD_TIMEOUT_MS = 900;

export const GLOBAL_CHORD_ROUTES: Readonly<Record<string, string>> = {
  h: "/",
  e: "/?mode=explore",
  o: "/offline",
  b: "/bridge?tab=sync",
  s: "/settings",
};

export interface EditableTargetLike {
  tagName?: string | null;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

/**
 * Returns true when keyboard focus resides inside an editable control
 * (<input>, <textarea>, <select>, or [contenteditable]), so global shortcuts
 * never hijack typing.
 */
export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as EditableTargetLike;
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === "function") {
    const ce = el.getAttribute("contenteditable");
    if (ce !== null && ce.toLowerCase() !== "false") {
      return true;
    }
  }
  if (typeof el.closest === "function") {
    if (
      el.closest(
        'input, textarea, select, [contenteditable=""], [contenteditable="true"]'
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves the destination route for a two-key `g` navigation chord
 * (`g+h`, `g+e`, `g+o`, `g+b`, `g+s`).
 */
export function resolveGlobalChordRoute(secondKey: string): string | null {
  if (!secondKey || secondKey.length !== 1) return null;
  const normalized = secondKey.toLowerCase();
  return GLOBAL_CHORD_ROUTES[normalized] ?? null;
}

export function hasOpenModalDialog(
  doc?: Pick<Document, "querySelector"> | null
): boolean {
  const root = doc ?? (typeof document !== "undefined" ? document : null);
  if (!root) return false;
  return Boolean(root.querySelector('[role="dialog"][aria-modal="true"]'));
}
