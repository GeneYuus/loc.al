# Pass 15 — Exact Are.na Block/Connection Modal Fix (`GeneYuus/loc.al`)

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking). Attach `HANDOFF.md` and `image_28998e.png` so Neon sees the exact left-edge clipping bug on narrow/portrait viewports.

## Verified Root Cause in `GeneYuus/loc.al`

Direct audit of `src/components/BlockLightbox.tsx` and `src/components/ConnectPopover.tsx` identified the exact lines causing the left-edge clipping (`"Image"` -> `"nage"`, `"Pavilion"` -> `"avilion"`, `"Connections"` -> `"onnections"`, `"Permalink"` -> `"ermalink"`) and clipped edge chevrons in `image_28998e.png`:

1. **`src/components/BlockLightbox.tsx:1586`** uses `fixed inset-0 z-50 h-[100dvh] w-[100dvw] bg-arena-bg`.
2. **`src/components/BlockLightbox.tsx:682`** ALSO sets `h-[100dvh] w-[100dvw] overflow-y-auto md:overflow-hidden`.
   * Using `w-[100dvw]` inside a `fixed inset-0` overlay exceeds `100%` whenever a scrollbar or preview iframe gutter is present, shifting/clipping content horizontally against `html/body { overflow-x: clip }`.
3. **`src/components/BlockLightbox.tsx:937`** sets `<aside className="flex w-full shrink-0 flex-col border-t border-arena-border bg-arena-bg md:h-full md:w-[320px] md:overflow-y-auto md:border-t-0 md:border-l lg:w-[360px]">`:
   * Missing `min-w-0 max-w-full box-border overflow-x-hidden`.
   * Uses `md:` (`768px`) instead of Are.na's exact `520px` responsive split breakpoint.
   * Lacks Are.na's draggable `1px` hairline resize divider (`350px` default, `280px–560px` clamp).
4. **`src/components/ConnectPopover.tsx:328`** uses `max-w-[calc(100vw-2rem)]` instead of `max-w-full`, which can still exceed a narrow container width.
5. **`src/components/BlockLightbox.tsx:1494`** footer row (`Permalink`, `Shield`, `Push`, `Delete`) lacks bottom clearance, so bottom-corner badges/safe areas overlap `Permalink`.

## Objective

Read `HANDOFF.md` first, then update `src/components/BlockLightbox.tsx` and `src/components/ConnectPopover.tsx` to eliminate all horizontal clipping and match **Are.na's exact `/block/[blockId]` Stitches layout, responsive `520px` breakpoint, resizable split rail, and component styling** using the existing `@aredotna/tokens` CSS variables in `src/app/globals.css` (`bg-arena-*`, `border-arena-*`, `text-arena-*`, `rounded-[var(--arena-radius-1)]`, `arena-channel-*`). Do **not** introduce duplicate `--colors-*` variables — keep `src/app/globals.css` as the single token source of truth.

## Deliverables

1. **Zero-Clipping Modal Shell & Exact Are.na `520px` Split Geometry (`src/components/BlockLightbox.tsx`)**
   * **Outer Modal Dialog (line `1586`):** Replace `h-[100dvh] w-[100dvw]` with:
     `fixed inset-0 z-50 h-full w-full max-w-full overflow-hidden bg-arena-bg`
   * **Inner Layout Wrapper (lines `678–685`):** Replace `w-[100dvw]` and `md:flex-row` with Are.na's exact `520px` breakpoint:
     * Modal mode: `relative w-full max-w-full min-w-0 h-full overflow-x-hidden max-[520px]:block max-[520px]:overflow-y-auto min-[521px]:flex min-[521px]:flex-row min-[521px]:overflow-hidden bg-arena-bg`
     * Page mode (`/block/[id]`): `relative w-full max-w-full min-w-0 min-h-[calc(100dvh-57px)] overflow-x-hidden max-[520px]:block min-[521px]:flex min-[521px]:flex-row bg-arena-bg`
   * **Left / Top Media Stage (lines `687–731`):**
     * Desktop (`min-[521px]`): `flex-[2] min-w-0 h-full overflow-y-auto overflow-x-hidden relative flex flex-col items-center justify-center px-12 py-10`.
     * Narrow / Mobile (`max-[520px]`): `relative w-full max-w-full min-w-0 box-border h-[50dvh] min-h-[260px] max-h-[520px] flex flex-col items-center justify-center px-10 py-4` (use `h-auto min-h-0` when rendering embedded media/text sheets so content is never crushed).
     * Keep prev/next arrows cleanly inset (`left-3` / `right-3`, `z-10`) inside the padded stage so chevrons never clip at `0px` or `100%`.
     * Keep the centered quiet file spec caption (`800 × 800 · image/svg+xml · 1.0 KB` in `11px` `text-arena-fg-subtle`) cleanly wrapped (`max-w-full text-center`).
   * **Draggable Hairline Divider (Desktop `min-[521px]` only):**
     * Add a `1px` vertical divider between the stage and `<aside>` (`hidden min-[521px]:block relative w-px shrink-0 bg-arena-border transition-colors hover:bg-arena-focus cursor-ew-resize`) with a `15px`-wide invisible pointer hit target (`before:absolute before:inset-y-0 before:-left-[7px] before:w-[15px] before:content-['']`).
     * Pointer drag resizes the right rail smoothly between `280px` and `560px` (default `350px`), persisted to `localStorage` under `loc-al-block-sidebar-width` (guarded for SSR).
   * **Right / Bottom Metadata & Connections Rail (line `937`):**
     * `<aside>` classes: `flex w-full max-w-full min-w-0 box-border shrink-0 flex-col overflow-x-hidden border-t border-arena-border bg-arena-bg min-[521px]:h-full min-[521px]:overflow-y-auto min-[521px]:border-t-0` with inline desktop width `style={isWide ? { width: sidebarWidth } : undefined}` (where `isWide` tracks `matchMedia("(min-width: 521px)")`, defaulting cleanly on SSR without hydration mismatch).
     * Every section inside `<aside>` keeps `w-full max-w-full min-w-0 box-border px-5` so text and controls start strictly inside the `20px` inset on every viewport.

2. **Exact Are.na Right-Rail Hierarchy & Controls (`src/components/BlockLightbox.tsx`, `src/components/ConnectPopover.tsx`)**
   * **Rail Top Header (lines `939–953`):** Keep block type label (`Image`, `Text`, `Link`, etc.) on the left + `×` close button on the right, separated by `border-b border-arena-border`.
   * **Title & Description (lines `958–990`):**
     * Title: `text-[1.15rem] leading-[1.4] font-bold text-arena-fg arena-wrap-anywhere min-w-0 flex-1` with inline `Edit` button.
     * Description & alt text: `text-[0.9rem] leading-[1.45] arena-wrap-anywhere`.
   * **Structured `<dl>` Metadata Rows (replacing the middot `<div>` at lines `993–1045`):**
     * Render compact Are.na key-value `<dl>` rows (`flex items-baseline justify-between gap-4 border-b border-arena-surface py-1.5 text-[0.78125rem] text-arena-fg-muted`) for **Added**, **By**, **Source** (external link when safe), **Are.na** (when bridged), and **Status** (e.g., `Archived locally`, `Shielded`, `Saved`), with `<dd className="min-w-0 truncate text-right text-arena-fg-secondary">` so long URLs or names never widen the rail.
     * Preserve the `Restore to Are.na` action when `block.syncState === "archived_local_only"`.
   * **Are.na Fill `Connect →` Button (lines `1179–1187`):**
     * Update to match Are.na's exact fill button: `flex w-full cursor-pointer items-center justify-between rounded-[var(--arena-radius-1)] border border-transparent bg-arena-surface px-4 h-[34px] max-[520px]:h-[47px] text-[0.9rem] font-bold text-arena-fg transition-colors hover:border-arena-border-strong`.
   * **ConnectPopover Clamping (`src/components/ConnectPopover.tsx:328`):**
     * Replace `max-w-[calc(100vw-2rem)]` with `max-w-full box-border` so when rendered inline inside `BlockLightbox` (with `className="w-full shadow-none"`) or anchored on a card, it never exceeds its parent container.
   * **Bordered Are.na Channel Connection Rows (lines `1318–1358`):**
     * Replace the plain `divide-y` list with Are.na's bordered channel pills/rows (`space-y-2`), each `h-[40px] max-[520px]:h-[50px] px-2.5 rounded-[var(--arena-radius-1)] border flex items-center justify-between gap-2 min-w-0` styled with `arena-channel-open`, `arena-channel-closed`, or `arena-channel-private` from `src/app/globals.css`, keeping the visibility icon, truncated channel title, `arena-mono-axis` block count, and hover/focus disconnect `×` button.
   * **Comments Input (lines `1428–1448`):**
     * Style textarea with `w-full min-w-0 box-border resize-none rounded-[var(--arena-radius-1)] border border-transparent bg-arena-surface px-3 py-2 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none`.
   * **Footer Utility Row (lines `1493–1570`):**
     * Add bottom clearance `pb-[max(3.5rem,env(safe-area-inset-bottom))] min-[521px]:pb-5` so `Permalink`, `Shield`, `Push`, and `Delete` sit cleanly above mobile safe areas and dev corner badges without overlap.

## Verification & Handoff

* Verify in the live preview across **360px, 430px, 520px, 768px, and 1280px** widths:
  1. `document.documentElement.scrollWidth <= window.innerWidth` (zero horizontal overflow).
  2. Every text node, heading, button, and footer link inside `BlockLightbox` has `getBoundingClientRect().left >= 16` and `right <= window.innerWidth - 16`.
  3. Prev/next chevrons stay fully inside the viewport (`left >= 8`, `right <= window.innerWidth - 8`).
  4. Desktop (`>= 521px`) divider smoothly resizes the right rail (`280px`–`560px`), persists across reloads, and hides at `<= 520px`.
  5. `grep -rn "100dvw\|100vw\|w-screen" src/` returns **0 matches**.
* Run `./node_modules/.bin/tsc --noEmit`, `bun test src/lib/*.test.ts`, `eslint .`, and `node scripts/run-next-build.mjs`, recording exact outputs.
* Update `HANDOFF.md` with Pass 15 completion status.