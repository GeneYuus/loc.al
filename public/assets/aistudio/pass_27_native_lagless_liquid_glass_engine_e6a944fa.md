# Pass 27 — Native Lagless iOS Liquid Frosted Glass Engine (Compositor-Only + Scroll-Yield Physics)

## Priority & Scope
**Optical & frame-pacing craft pass.** Upgrades `loc.al`'s Pass 24 Liquid Frosted Glass into a native, zero-lag iOS glass subsystem with a single shared display-refresh-rate-adaptive compositor ticker, calm-sleep hibernation, touch-scroll yield gating, and Are.na `@aredotna/tokens` optical blend calibration — with zero WebGL/DOM-capture bloat and zero stacked full-viewport blurs.

---

## Architectural Constraints
- **Canvas vs. Chrome Boundary:** Archival content grids, cards, tables, and feeds stay 100% pure `@aredotna/tokens` (`1px` hairlines, `3px` radii, zero `backdrop-filter`). Liquid Frosted Glass applies **strictly** to elevated chrome (`bar`, `popover`, `modal`, `lightbox`, `splash`, `pill`).
- **Zero Lag Guarantees:**
  - Never use DOM-capture (`html2canvas`) or per-card WebGL glass wrappers.
  - Never stack two full-viewport `backdrop-filter` layers (keep tint-only `.arena-scrim` behind glass modals/lightboxes).
  - Animate only GPU compositor properties (`transform`, `opacity`, and CSS custom properties on a pseudo-element sheen layer).
  - Automatically pause dynamic pointer/specular updates during scroll (`yieldOnTouchScroll`) and hibernate the RAF loop (`cancelAnimationFrame`) when velocity `< 0.001`.

---

## Required Changes

### 1. Shared Lagless Optical Ticker (`src/lib/liquid-glass-engine.ts`)
Create a zero-dependency, SSR-safe client controller `src/lib/liquid-glass-engine.ts`:
- **Single Prioritized RAF Loop (`LiquidGlassTicker`):**
  - Uses frame-rate-independent exponential damping: `alpha = 1 - Math.exp(-lambda * dt)` (clamping `dt <= 0.05` so background tab resumes never jump), adapting smoothly from 60Hz to 120Hz/144Hz ProMotion displays.
  - **Calm-Sleep Hibernation:** Unregisters `requestAnimationFrame` automatically the instant all subscribed surfaces settle (`|target - current| < 0.001`), keeping idle CPU/GPU at `0%`.
  - **Touch-Scroll Yield Gate (`yieldOnTouchScroll`):** Listens passively to `scroll`, `wheel`, and `touchmove` (`{ passive: true }`), pausing specular updates for `120ms` during active scrolling so frame pacing stays locked to native refresh rate.
  - **Capability Gate:** Returns a no-op controller when `prefers-reduced-motion: reduce`, `prefers-reduced-transparency: reduce`, or coarse touch pointer (`(hover: none)`) is active.

### 2. Reusable Native `<LiquidGlassSurface>` Component (`src/components/LiquidGlassSurface.tsx`)
Create `src/components/LiquidGlassSurface.tsx`:
- Props: `variant: "bar" | "popover" | "modal" | "pill"`, `interactiveSheen?: boolean` (default `true` on `modal`/`popover` on fine-pointer desktop, `false` on `bar`), `as?: "div" | "aside" | "nav" | "header"`, `className`, `children`.
- Maps cleanly to the verified Pass 24 CSS classes (`.arena-liquid-glass-bar`, `.arena-liquid-glass-subtle`, `.arena-liquid-glass`) so all Pass 24 optical tokens and `pass24.test.ts` checks stay 100% green.
- When `interactiveSheen` is active on fine-pointer desktop, subscribes to `LiquidGlassTicker` to smoothly damp `--glass-spot-x` and `--glass-spot-y` (percentage coordinates) on a pointer-events-none `::before` specular catchlight layer — creating subtle, physically authentic iOS glass edge refraction as the pointer glides across a modal or popover without triggering React re-renders (`element.style.setProperty` directly on the ref).

### 3. 4-Theme Optical Blend & Specular Calibration (`src/app/globals.css`)
- Wire Are.na's exact `@aredotna/tokens` `blend` tokens into all 4 themes (`light`/`dawn`: `--arena-blend: multiply`, `dark`/`dusk`: `--arena-blend: screen`).
- Add `.arena-glass-sheen-reactive` pseudo-element styling using `--glass-spot-x` / `--glass-spot-y` with low-opacity radial specular catchlight (`opacity: 0` by default, fading smoothly to `1` only on `:hover` with `pointer: fine`, and `display: none` under `@media (prefers-reduced-transparency: reduce)` and `@media (prefers-reduced-motion: reduce)`).
- Calibrate `backdrop-filter` brightness per theme for crisp optical legibility:
  - Light / Dawn: `blur(24px) saturate(190%) brightness(1.03)` on modals; `blur(20px) saturate(180%)` on bars.
  - Dark / Dusk: `blur(24px) saturate(185%) brightness(0.94)` on modals; `blur(20px) saturate(175%)` on bars.

### 4. Adopt `<LiquidGlassSurface>` Across Elevated Chrome
- Wire `<LiquidGlassSurface>` into `AppChrome` / `TopBar` (desktop bar + mobile dock + upward/downward menus), `VaultOverlayProvider` splash card, `BlockLightbox` modal frame, `AddBlockModal`, `NewChannelModal`, `ArenaConnectModal`, `ProfileSettingsModal`, and `GuestAuthPromptModal`.
- Preserve all Pass 24 `useModalAccessibility` bindings, z-index layers (`z-[30]` through `z-[80]`), and directional springs (`glassPopoverVariants`, `glassPopoverUpVariants`, `sheetBottomVariants`, `glassModalVariants`).

---

## Verification Checklist
1. Add `src/lib/pass27.test.ts` (`node:test`) verifying:
   - Exponential damping helper `dampStep(current, target, lambda, dt)` is frame-rate-independent (60Hz vs 120Hz converges within `< 1e-4` over the same elapsed time) and clamps large `dt`.
   - `LiquidGlassTicker` enters calm-sleep hibernation when settled and yields during active scroll windows.
   - `globals.css` defines `--arena-blend` across all 4 themes, `.arena-glass-sheen-reactive`, and disables sheen under `prefers-reduced-transparency` / `prefers-reduced-motion`.
   - Zero `backdrop-filter` rules appear on `.arena-block-cell` or grid tiles.
2. Run `./node_modules/.bin/tsc --noEmit`, `bun test --conditions=react-server src/lib/*.test.ts`, `npm run lint`, and `npm run build` — all green.
3. Update `HANDOFF.md` with Pass 27 summary and exact verification outputs.
