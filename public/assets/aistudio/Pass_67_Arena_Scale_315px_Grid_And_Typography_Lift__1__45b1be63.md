# Pass 67 — True Are.na Scale: 315px Grid Rhythm, Confident TopBar & Typography Floor Lift

> **Target Model**: Google AI Studio (Gemini 4 Neon)  
> **Baseline**: Post-Pass 66  
> **Scope**: Single-pass execution. Fix the "feels small compared to real Are.na" scale deficit across the entire app: raise the default desktop grid tile floor from `260px` to Are.na's confident `315px` square rhythm, scale up TopBar controls (logo, search input, `+`, avatar orb, dropdown text), and lift the micro-typography floor (`10px–12px` -> `13px–15px`) across filter rails, headers, buttons, and Markdown prose.

---

## 0. Pass Contract (Read First)

- **Do not** redesign Channel card internal markup, BlockCard captions, or Lightbox metadata ordering — those belong to **Pass 68**.
- **Do not** break Pass 62's symmetric TopBar padding (`px-[var(--arena-page-px)]` + `gap-5` logo-to-search gap) or fluid per-density `--arena-page-px`.
- **Must** preserve mobile (`<= 520px`) 2-column grid usability (`155px` comfortable floor) and safe-area dock padding.
- **Must** keep 100% native Areal typography (`--font-areal`) and pure matte Tier-0 TopBar (`0px` blur).

---

## 1. Root Cause & Verified File Anchors

1. **Undersized Default Grid Tiles (`src/app/globals.css:91-93, 378-395, 852-857`)**:
   - `--arena-grid-min-col` defaults to `260px` (`comfortable`), shrinking tiles to `~280px` at 1280px and 1920px (~21% less area than real Are.na's `315px` square tiles), while `HomeWorkspace.tsx:248, 597` hardcodes `w-[315px]` — causing an obvious scale drop from Home -> Channel/Profile.
2. **Pinched TopBar Controls (`src/components/TopBar.tsx:296, 306, 939, 948, 972, 978, 1072, 1089`)**:
   - `ArenaLogo` is only `size={16}` (`line 948`), `+` button and avatar orb are `h-7 w-7` (`28px`), search input is `max-w-md py-1 text-sm`, and dropdown menu items sit at `text-xs` / `text-[11px]` / `text-[10px]`.
3. **87.2% Micro-Typography Across UI Chrome**:
   - `src/components/ArenaFilterRail.tsx:42, 53, 64, 89` uses `text-[11px]` headers/counts and `text-xs leading-5` options.
   - `src/components/ChannelHeader.tsx:523, 597-668`, `src/components/ProfileWorkspace.tsx:1053, 1116`, and `src/components/FollowingWorkspace.tsx:426-457` drop sharply from `36px` H1 straight down to `12px` metadata and buttons.
   - `src/components/MarkdownProse.tsx:36` forces `compact` to `text-xs` (`12px`), and `src/components/BlockLightbox.tsx:1953-1954` passes `<MarkdownProse compact />` inside `text-[0.9rem]`, shrinking Lightbox descriptions to `12px` fine print.

---

## 2. CSS & Grid Scale Changes (`src/app/globals.css`)

- Update desktop density grid sizing in `src/app/globals.css`:
  - `:root` / `[data-density="comfortable"]`:
    - `--arena-grid-min-col: 315px;` (matches Are.na's signature `315px` square tile rhythm and `HomeWorkspace` feed cards!)
    - `--arena-grid-gap-x: 24px;`
    - `--arena-grid-gap-y: 44px;`
  - `[data-density="compact"]`:
    - `--arena-grid-min-col: 225px;`
    - `--arena-grid-gap-x: 18px;`
    - `--arena-grid-gap-y: 30px;`
  - `[data-density="spacious"]`:
    - `--arena-grid-min-col: 355px;`
    - `--arena-grid-gap-x: 34px;`
    - `--arena-grid-gap-y: 60px;`
  - Update `.arena-block-cell` (`line 856`): `contain-intrinsic-size: auto var(--arena-grid-min-col, 315px);`
  - Keep `@media (max-width: 520px)` floors untouched (`155px` / `145px` / `165px`) so mobile always fits 2 clean columns.

---

## 3. UI & Typography Floor Lift

### 3.1 Confident TopBar Presence (`src/components/TopBar.tsx`)
- Keep symmetric `px-[var(--arena-page-px)]` and `gap-5` logo-to-search spacing from Pass 62.
- Lift desktop header height from `h-[55px]` to `h-[58px]` (update the matching spacer `h-[58px]` and desktop lightbox `calc(100dvh-58px)` offset if referenced).
- `ArenaLogo`: bump from `size={16}` to `size={22}`.
- `TopBarSearchBox`: widen from `max-w-md` to `max-w-xl`, bump input typography from `text-sm` to `text-[15px]` (`h-9 px-2.5 rounded-[var(--arena-radius-1)] hover:bg-arena-surface/70 focus:bg-arena-surface transition-colors`) so the search zone feels grounded and substantial like Are.na.
- Right-side controls:
  - `+` create button: `h-8 w-8` (`32px`) with `Plus` `h-4 w-4` (`16px`).
  - Avatar orb: `h-8 w-8` (`32px`) with `text-xs` initials.
  - `Sign in` link (when guest): `text-[13px]`.
- TopBar popovers (Create menu, Profile menu, Search dropdown):
  - Primary menu items: `text-[13px]`–`text-sm` (`13–14px`) instead of `text-xs`.
  - Secondary sub-labels: `text-xs` (`12px`) instead of `text-[11px]`.
  - Section headers: `text-[11px]` instead of `text-[10px]`.

### 3.2 Editorial Filter Rails & Page Headers
- **`src/components/ArenaFilterRail.tsx`**:
  - Desktop column header: `text-xs` (`12px`, up from `11px`).
  - Desktop options: `text-[13px] leading-6` (up from `text-xs leading-5`) with `text-xs` counts.
  - Mobile pills: `h-9 text-[13px]` with `text-xs` counts.
- **`src/components/ChannelHeader.tsx`**:
  - Metadata line (visibility, count, author, timestamp): `text-[13px]` (up from `text-xs`).
  - Action buttons (`Add block`, `Sync`, `Share`, etc.): `h-9 px-3.5 text-[13px]`.
- **`src/components/ProfileWorkspace.tsx`**:
  - Profile avatar: `h-12 w-12` (`48px`, up from `44px`).
  - `@username` handle: `text-sm` (up from `text-xs`).
  - Info column (`Bio`, `Joined`, `Following`, `Followers`): `text-[13px] leading-6` (up from `text-xs`).
  - Action links/buttons: `text-[13px]`.
- **`src/components/FollowingWorkspace.tsx`**:
  - Match Profile/Channel H1 scale (`text-2xl md:text-4xl`), back link and action buttons `text-[13px]`.
- **`src/components/HomeWorkspace.tsx`**:
  - Header breadcrumb (`Feed` / `Explore` / `Channels`): `text-[1.75rem] md:text-[2rem]` (28–32px), source filter `text-sm`.

### 3.3 Markdown Prose & Lightbox Description Fix
- **`src/components/MarkdownProse.tsx:36`**:
  - Lift `compact` prose from `text-xs leading-relaxed` (`12px`) to `text-sm leading-relaxed` (`14px`) so Text blocks inside `315px` squares read like real editorial cards instead of fine print.
- **`src/components/BlockLightbox.tsx:1953-1954`**:
  - Remove `compact` from `<MarkdownProse content={displayDescription} />` so Lightbox descriptions render at full readable `14–15px` size rather than being overridden to `12px`.

---

## 4. Demo-Mode Parity

- CSS variables and typography tokens apply identically in Demo Mode and Production; verify Home, Channel, Profile, Following, and Lightbox render cleanly in Demo Mode at 1280px, 1440px, and 390px viewports.

---

## 5. Superseded Legacy Test Updates (Explicit Allowlist)

Because Pass 67 intentionally raises `--arena-grid-min-col` to `315px` and TopBar height/icon scale (`58px`, `size={22}`, `h-8 w-8`), update **only** assertions in older `src/lib/pass*.test.ts` files (e.g. `pass37.test.ts`, `pass50.test.ts`, `pass57.test.ts`, `pass58.test.ts`) that strictly match the old `260px` grid floor or `h-[55px]` / `size={16}` TopBar values. Do NOT delete any test files.

---

## 6. New Regression Tests (`src/lib/pass67.test.ts`)

Write `src/lib/pass67.test.ts` using `node:test` + `node:assert/strict` covering:
1. `src/app/globals.css` sets `--arena-grid-min-col: 315px` for comfortable default, `225px` for compact, `355px` for spacious, and `contain-intrinsic-size: auto var(--arena-grid-min-col, 315px)`.
2. `src/components/TopBar.tsx` uses `ArenaLogo` `size={22}`, `text-[15px]` search input, `h-8 w-8` create & avatar controls, while preserving Pass 62's `px-[var(--arena-page-px)]` and `gap-5`.
3. `src/components/ArenaFilterRail.tsx` uses `text-[13px]` options and `text-xs` headers/counts (zero `text-[11px]` desktop rail labels).
4. `src/components/MarkdownProse.tsx` uses `text-sm` for `compact` mode (zero `text-xs` fine-print override), and `BlockLightbox.tsx` renders descriptions without `compact`.

---

## 7. Verification Gate & `HANDOFF.md`

Run all 4 commands in order and log exact outputs under a new **Pass 67** section in `HANDOFF.md`:
1. `./node_modules/.bin/tsc --noEmit` (exit 0)
2. `bun test --conditions=react-server src/lib/*.test.ts` (all pass)
3. `npm run lint` (0 errors, 0 warnings)
4. `npm run build` (clean compile)
