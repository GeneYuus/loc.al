# Pass 24 — Apple iOS Liquid Frosted Glass Refinement, Motion Physics & Modal Ergonomics

## Priority & Scope
**Design-system & interaction craft pass.** Elevates `loc.al`'s Liquid Frosted Glass from a partial first draft into a cohesive, optically authentic, 60fps iOS glass system that harmonizes with Are.na's `@aredotna/tokens` archival minimalism across all 4 themes (`Light`, `Dark`, `Dawn`, `Dusk`), eliminates GPU backdrop-filter thrash, unifies every modal/popover on one glass + motion language, and fixes focus-trap, scroll-lock, z-index, and splash-screen ergonomics.

---

## UI/UX & Liquid Glass Findings Diagnosed (Commit `dcd7d2f`)

| Area | Current Defect | Target Standard |
| :--- | :--- | :--- |
| **1. Optical material depth (`globals.css`)** | `.arena-liquid-glass` uses a flat single-color fill + a 1px top inset shadow. No directional internal luminance gradient, no bottom bounce edge, no inner well token, and **zero `@media (prefers-reduced-transparency: reduce)` fallback**. | Multi-layer optical glass: subtle top-to-bottom specular sheen gradient, dual-edge specular rim (crisp top catchlight + soft bottom refraction), dedicated `--arena-glass-well` / `--arena-glass-divider` tokens for nested groups, and accessible opaque fallback for `prefers-reduced-transparency: reduce`. |
| **2. Half-migrated modal surfaces** | `ArenaConnectModal`, `ProfileSettingsModal`, `GuestAuthPromptModal`, `ArenaHubWorkspace` Dry-Run modal, and `PresentationMode` still use flat opaque boxes with zero spring transitions, while `TopBar` desktop uses ad-hoc `bg-arena-bg/85 backdrop-blur-xl`. | 100% of modals, popovers, and chrome bars share unified `.arena-liquid-glass`, `.arena-liquid-glass-subtle`, and `.arena-liquid-glass-bar` tokens with consistent radii (`rounded-2xl` sheets/modals, `rounded-xl` popovers) and iOS springs. |
| **3. Double `backdrop-filter` GPU thrash** | `BlockLightbox.tsx` stacks `.arena-liquid-glass-veil` (`blur(22px)`) directly underneath `.arena-liquid-glass` (`blur(28px)`), forcing two full-viewport blur passes per frame during spring entrance and `←`/`→` slides. | Use a clean tinted scrim (`--arena-scrim`, zero blur) behind full-viewport `BlockLightbox` when the lightbox card itself carries `.arena-liquid-glass`, or a single frosted veil with a high-clarity elevated surface — never double-stacked full-screen `backdrop-filter`. |
| **4. Mismatched directional springs (`motion.ts`)** | `AddBlockModal` renders as a bottom sheet on mobile (`<= 520px`) but animates with centered `glassModalVariants`. `TopBar` mobile upward menus (`mobile-create-sheet`, `mobile-profile-sheet`) animate with `glassPopoverVariants` (`y: -6`, sliding *down* instead of *up*). `VaultOverlayProvider` switch thumb uses `layout` (`ml-auto`/`mr-auto`) instead of GPU `x` transform. | Add `glassPopoverUpVariants` (`y: 8` -> `0`) for bottom-dock menus, use `sheetBottomVariants` on mobile `AddBlockModal`, animate switch thumbs strictly via GPU `transform: translateX(...)`, and wrap `MotionShell` in `<LazyMotion features={domAnimation} strict>` for minimal JS overhead. |
| **5. Z-index collisions & missing modal scroll-lock / focus-trap** | `TopBar` dropdowns, `BlockCard` popovers, `AddBlockModal`, `BlockLightbox`, and `VaultOverlayProvider` all fight at `z-50`. Four modals (`VaultOverlayProvider`, `AddBlockModal`, `NewChannelModal`, `ProfileSettingsModal`, `GuestAuthPromptModal`) lack body scroll lock and keyboard focus trapping. | Introduce a single semantic z-index ladder (`--z-chrome: 30`, `--z-dock: 40`, `--z-popover: 50`, `--z-modal: 60`, `--z-lightbox: 70`, `--z-splash: 80`) and a reusable `useModalAccessibility(open, containerRef, onClose)` hook providing body scroll lock (with scrollbar-width compensation), focus trap, initial focus, and focus restoration. |
| **6. Repetitive splash screen on `/` navigation** | `VaultOverlayProvider.tsx` resets `evaluatedHomeVisitRef` whenever leaving `/`, so clicking the Home logo from a channel or profile re-opens the full-screen splash modal every single time. | Keep the per-account `showLandingSplash` toggle (default `true`), but auto-open at most **once per browser session** (tracked in `sessionStorage["loc-al-splash-seen"]`), while always remaining 1-click reachable from the Profile menu (`Splash Screen`). |

---

## Required Changes

### 1. Upgrade Apple Liquid Glass Tokens in `src/app/globals.css`
Across all 4 themes (`light`, `dark`, `dawn`, `dusk`), add and calibrate:
- `--arena-glass-sheen`: directional vertical `linear-gradient` (subtle top highlight fading to transparent) layered over `--arena-glass-bg-elevated`.
- `--arena-glass-rim-bottom`: soft bottom inner edge (`inset 0 -1px 0 0 ...`) completing the top specular rim.
- `--arena-glass-well` & `--arena-glass-well-hover` & `--arena-glass-divider`: crisp inner grouped-list surfaces inside glass cards (replacing washed-out `bg-arena-bg/40` in `VaultOverlayProvider.tsx`).
- `--arena-scrim`: non-blurred translucent backdrop tint for surfaces that carry their own heavy `backdrop-filter`, preventing double-blur GPU stalls.
- `.arena-liquid-glass-bar`: dedicated desktop top bar & mobile dock material (`blur(20px) saturate(180%)`, subtle bottom/top specular hairline).
- Semantic z-index variables (`--z-chrome: 30` through `--z-splash: 80`).
- Accessibility fallback block:
  ```css
  @media (prefers-reduced-transparency: reduce) {
    .arena-liquid-glass,
    .arena-liquid-glass-subtle,
    .arena-liquid-glass-bar,
    .arena-modal-backdrop,
    .arena-liquid-glass-veil {
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      background-image: none !important;
      background-color: var(--arena-bg) !important;
    }
  }
  ```

### 2. Refine Motion Primitives & Bundle Efficiency (`src/lib/motion.ts`, `src/components/MotionShell.tsx`)
- Switch `MotionShell.tsx` to `<LazyMotion features={domAnimation}><MotionConfig reducedMotion="user" transition={IOS_SPRING_SNAPPY}>{children}</MotionConfig></LazyMotion>`.
- Add `glassPopoverUpVariants` (`hidden: { opacity: 0, scale: 0.96, y: 8 }`, `visible: { opacity: 1, scale: 1, y: 0 }`, `exit: { opacity: 0, scale: 0.97, y: 6 }`) for upward-opening bottom-dock sheets.
- In `VaultOverlayProvider.tsx` and `SettingsWorkspace.tsx`, animate iOS switch thumbs with `animate={{ x: checked ? 16 : 0 }}` (pure compositor transform, zero `layout` reflow).

### 3. Shared Modal Accessibility Hook (`src/hooks/use-modal-accessibility.ts`)
Create a lightweight reusable hook `useModalAccessibility({ open, containerRef, onClose })` that:
- Locks `document.documentElement` / `document.body` scroll without layout shift (compensating `paddingRight` for desktop scrollbars, reference-counted so stacked modals never unlock prematurely).
- Saves `document.activeElement` on open and restores focus on close.
- Traps `Tab` / `Shift+Tab` inside `containerRef` and handles `Escape` cleanly.

### 4. Unify All Modals, Lightbox & Chrome on the Refined Glass System
- **`VaultOverlayProvider.tsx`**:
  - Use `z-[80]`, `useModalAccessibility`, and `--arena-glass-well` for the 3-row vault destination list.
  - Gate auto-open on `sessionStorage.getItem("loc-al-splash-seen") !== "1"` (marking `"1"` when auto-opened or dismissed) so returning to `/` mid-session never interrupts browsing, while `openSplash()` from the Profile menu always opens on demand.
- **`BlockLightbox.tsx`**:
  - Use `z-[70]` and replace nested `.arena-liquid-glass-veil` + `.arena-liquid-glass` double blur with a single tinted `.arena-scrim` backdrop behind the `.arena-liquid-glass` lightbox frame (zero double `backdrop-filter`).
  - Keep the `520px` split breakpoint, draggable `350px` divider, and directional `←`/`→` slide transitions.
- **`AddBlockModal.tsx`**:
  - Use `z-[60]`, `useModalAccessibility`, and responsive variants (`sheetBottomVariants` when `<= 520px`, `glassModalVariants` on desktop `> 520px`).
- **`NewChannelModal.tsx`, `ArenaConnectModal.tsx`, `ProfileSettingsModal.tsx`, `GuestAuthPromptModal.tsx`, `ArenaHubWorkspace.tsx` (Dry-Run modal)**:
  - Unify all on `AnimatePresence` + `glassModalVariants` + `.arena-liquid-glass` + `z-[60]` + `useModalAccessibility`.
- **`TopBar.tsx`**:
  - Apply `.arena-liquid-glass-bar` to both the desktop 55px header (`z-[30]`) and mobile 5-slot dock (`z-[40]`).
  - Switch `mobile-create-sheet` and `mobile-profile-sheet` to `glassPopoverUpVariants` with `origin-bottom`.

---

## Verification Checklist
1. Add `src/lib/pass24.test.ts` verifying:
   - `shouldAutoOpenLandingSplash` respects `alreadySeenInSession: true` (returns `false`) while `openSplash` remains unaffected.
   - `globals.css` defines `@media (prefers-reduced-transparency: reduce)`, `--arena-glass-sheen`, `--arena-glass-well`, and `.arena-liquid-glass-bar`.
   - `motion.ts` exports `glassPopoverUpVariants` with positive initial `y` (`> 0`).
   - All modal components (`VaultOverlayProvider`, `AddBlockModal`, `NewChannelModal`, `ArenaConnectModal`, `ProfileSettingsModal`, `GuestAuthPromptModal`) use `.arena-liquid-glass` and `useModalAccessibility`.
2. Run `./node_modules/.bin/tsc --noEmit`, `bun test --conditions=react-server src/lib/*.test.ts`, `npm run lint`, and `npm run build` — all green.
3. Update `HANDOFF.md` with Pass 24 summary and exact verification outputs.
