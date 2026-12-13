# Pass 17 — Exact Are.na `/feed` Visual Parity (`Are.na feed.htm` Layout, Centered 315px Flex Grid & Mobile Bottom Bar)

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking) after Pass 16 is complete. Attach `HANDOFF.md` and `Are.na feed.htm` (never commit raw `.htm` exports).

## Why the Current Feed Looks Wrong

Comparing `src/components/HomeWorkspace.tsx` against live Are.na (`Are.na feed.htm`):
1. **Top Navigation / Header:** `HomeWorkspace.tsx` currently renders a left-aligned SaaS underline tab bar (`Feed | Discovery | Channels (N)` with `border-b-2`) instead of Are.na's bold `1.75rem` breadcrumb-switcher header (`loc.al / Feed • Explore • Profile`) with the `2px` `22.5deg` slash and `5px` dot separators.
2. **Activity Group Header:** Local & Are.na activity headers are currently left-aligned with right-aligned timestamps instead of Are.na's **centered** `1.5rem` (`leading-[1.25]`) sentence (`[Actor] connected [N] blocks to [Channel Title]`) with the muted `0.78125rem` timestamp centered directly beneath it and a `35px` vertical spacer before the cards.
3. **Feed Card Grid:**
   * Local groups currently use a horizontal-scroll carousel (`flex gap-4 overflow-x-auto`) with `196px–232px` cards.
   * Live Are.na activities are currently rendered ungrouped as tiny `h-28 w-28` horizontal list cards (`max-w-2xl flex-row`).
   * Real Are.na `/feed` renders **every** activity group (1 card, 2 cards, or 12 cards) in a **centered flex-wrap grid** (`display: flex; flex-wrap: wrap; justify-content: center; column-gap: 15px; row-gap: 45px`) of **`315px` square (`1:1`) cells** (`w-[315px] max-w-full max-[520px]:w-full`), with a `1px solid var(--arena-surface-subtle)` square frame and a centered `35px`-tall caption footer (`mt-2.5 px-2.5 text-center`).
4. **Mobile Chrome (`<= 520px`):** Desktop top nav stays visible on small screens instead of switching to Are.na's fixed 5-slot mobile bottom bar (Home, Search, `+` Add, Notifications count pill, Account avatar) with a bottom gradient fade mask.

## Objective

Read `HANDOFF.md` first, then rebuild the Feed header, grouped activity sections, and mobile navigation in `src/components/HomeWorkspace.tsx`, `src/lib/unified-feed.ts`, `src/components/TopBar.tsx`, and `src/components/DiscoveryFeedPanel.tsx` to match `Are.na feed.htm` pixel-for-pixel using the existing `--arena-*` tokens in `src/app/globals.css`, while cleanly distinguishing other Are.na users' profiles and channels from your own.

## Deliverables

1. **Exact Are.na Breadcrumb-Switcher Page Header (`src/components/HomeWorkspace.tsx`)**
   * Replace the underline tab bar (`lines 317–464`) with Are.na's exact header block:
     * Outer section padding: `px-[65px] py-[35px] max-[520px]:p-[15px]` followed by a full-bleed `1px` separator (`h-px w-full bg-arena-surface`).
     * Left breadcrumb-switcher (`flex flex-wrap items-center gap-x-[0.535em] text-[1.75rem] leading-[1.25] font-bold max-[520px]:text-[1.2rem] max-[520px]:leading-[1.45]`):
       * `loc.al` link -> `/` separator (`w-[2px] h-[1em] bg-arena-border-strong rotate-[22.5deg] shrink-0`) -> **`Feed`** (active `text-arena-fg-secondary`) -> `•` dot (`w-[5px] h-[5px] rounded-full bg-arena-border-strong shrink-0`) -> **`Explore`** (Discovery mode) -> `•` dot -> **`Channels`** -> `•` dot -> **`Profile`** (`/${owner.username}` when signed in).
       * Inactive items use `text-arena-fg-subtle hover:text-arena-fg transition-colors`.
     * Right quiet inline utility controls (kept subtle and aligned on desktop, wrapping cleanly below on `<= 520px`): source filter (`All · Network · My Activity`) and `Connect Are.na` / `@handle · Sync`.

2. **Group Live Are.na Activities & Unify Feed Rendering (`src/lib/unified-feed.ts`, `src/components/HomeWorkspace.tsx`)**
   * In `src/lib/unified-feed.ts`, add `groupArenaActivities(activities)` so consecutive live Are.na activities by the same `actor.slug` targeting the same `targetChannel.slug` (or ungrouped single-block actions) within a 30-minute window collapse into a single `ArenaActivityGroup` with `blocks[]`, `connectedCount`, `actor`, `targetChannel`, and `latestCreatedAt`.
   * Render **both** local groups and grouped Are.na network activities with the exact same Are.na `/feed` section layout:
     * Section container: `px-[65px] py-[35px] max-[520px]:p-[15px]` separated by full-bleed `1px` `bg-arena-surface` hairlines (`divide-y divide-arena-surface`).
     * **Centered Header (`mx-auto flex flex-col items-center gap-[5px] text-center max-w-3xl`):**
       * Primary line (`text-[1.5rem] leading-[1.25] max-[520px]:text-[1.15rem] text-arena-fg-secondary arena-wrap-anywhere`): bold actor name (linking to that user's own profile `/[actorSlug]` when locally mirrored, or `/bridge?q=@[actorSlug]` for unmirrored Are.na users) + `"connected N blocks to"` + bold visibility-tinted channel title (linking to `/[channelOwnerSlug]/[channelSlug]` for local/mirrored channels or `/bridge?q=[arenaUrl]` for remote-only channels — never under your own username).
       * Secondary line (`text-[0.78125rem] leading-[1.35] text-arena-fg-muted`): relative timestamp (`10 minutes ago`, `2h ago`) + quiet source tag (`Are.na` for external network groups) when applicable.
     * **Spacer:** `h-[35px] max-[520px]:h-[20px]`.
     * **Centered 315px Flex-Wrap Square Card Grid (`flex flex-wrap justify-center gap-x-[15px] gap-y-[45px] max-[520px]:gap-y-[25px]`):**
       * Each card wrapper: `w-[315px] max-w-full max-[520px]:w-full min-w-0`.
       * Square media/content stage: `aspect-square w-full border border-arena-surface-subtle bg-arena-bg overflow-hidden relative` (clicking opens `BlockLightbox` in modal mode — including for Are.na network blocks!).
       * Centered caption footer: `mt-[10px] px-[10px] min-h-[35px] text-center` with truncated title (`text-xs font-medium text-arena-fg`) and quiet subtitle (`author · type`).
       * Remove the old `h-28 w-28` horizontal Are.na list card and the old `overflow-x-auto` horizontal strip completely.
   * Align `DiscoveryFeedPanel.tsx` ("Explore") grid spacing and centered caption footer with Are.na's `c-ilWcXl` / `c-iwZiIB` proportions (`minmax(260px, 1fr)` desktop, `2-up` `minmax(150px, 1fr)` on `<= 520px`).

3. **Are.na Mobile Bottom Navigation Bar (`src/components/TopBar.tsx`)**
   * At `> 520px`: keep the fixed `55px` top bar (`bg-arena-bg`, logo left, `Search loc.al` with `/` hint center-left, quick actions right) with a `55px` spacer.
   * At `<= 520px`: hide the desktop top bar and render Are.na's fixed bottom navigation bar (`fixed inset-x-0 bottom-0 z-40 pb-[env(safe-area-inset-bottom)]`) with a subtle bottom fade mask (`linear-gradient(to bottom, transparent, var(--arena-bg))`) and 5 evenly distributed icon targets:
     1. Home (`/`)
     2. Search (`/search`)
     3. `+` Add block/channel (opens `NewChannelModal`)
     4. Notifications count pill (`/notifications`)
     5. Account / Settings avatar (`/settings` or `/login`)
   * Add a `78px` bottom spacer inside `<main>` at `<= 520px` so the last feed row is never covered by the bottom bar.

## Verification & Handoff

* Verify in the live preview at **375px, 520px, 900px, and 1440px**:
  1. Breadcrumb header reads `loc.al / Feed • Explore • Channels • Profile` with zero horizontal overflow.
  2. Feed groups display centered headers, `35px` gap, and centered flex-wrap `315px` square cards (1-card, 2-card, and multi-card groups all align symmetrically with zero horizontal scrollbars).
  3. Clicking any Are.na network card in Feed opens `BlockLightbox` cleanly.
  4. At `<= 520px`, desktop top nav hides and the 5-item bottom bar renders cleanly without overlapping content.
* Add unit tests in `src/lib/pass17.test.ts` verifying `groupArenaActivities` grouping and ordering.
* Run `./node_modules/.bin/tsc --noEmit`, `bun test src/lib/*.test.ts`, `eslint .`, and `node scripts/run-next-build.mjs`, showing exact outputs.
* Update `HANDOFF.md` with Pass 17 completion status.
