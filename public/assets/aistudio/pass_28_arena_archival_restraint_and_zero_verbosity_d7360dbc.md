# Pass 28 — Are.na Archival Restraint: Zero UI Verbosity, Exact Token Rhythm & Quiet Keyboard Craft

## Priority & Scope
**Design-language elevation pass.** Strips away every remaining verbose subtitle, explanatory paragraph, and redundant badge across `loc.al`, aligns spacing and typography strictly to Are.na's `@aredotna/tokens` (`SPACE`, `FONT_SIZES`, `RADII`), and adds quiet keyboard navigation polish so `loc.al` executes Are.na's minimalist visual research language even more cleanly than Are.na itself.

---

## Core Design Principles
1. **Brutal Brevity (`COPY:ARENA`):**
   - Control labels: `1–3` words.
   - Secondary metadata / helper text: `<= 6` words or **omit completely**.
   - Zero multi-sentence explanatory paragraphs above tables, settings cards, or modals.
   - Replace prose explanations with compact tabular metrics (`185/200 online · Prune @ 185`, `42 channels · 310 blocks`).
   - Where a technical setting (e.g., Auto-Prune safety gate or Twilight solar schedule) needs context, place it inside a quiet inline `?` disclosure popover rather than permanent paragraph clutter.
   - Keep Pass 26's secondary `Mirrored` (`localAddedAt`) timestamp quiet and confined to the `BlockLightbox` metadata drawer — never duplicate it onto grid cards or feed rows.
2. **Exact `@aredotna/tokens` Spatial & Type Scale:**
   - Metadata/timestamps/counts: `0.78125rem` (`text-[0.78125rem]`) with `arena-mono-axis` (`tabular-nums`).
   - Controls/buttons/tabs: `0.9rem` (`text-[0.9rem]`) or `text-xs` in dense popovers.
   - Section heads: `1.5rem`; breadcrumb headers: `1.75rem` (`1.2rem` on `<= 520px`).
   - Clear geometry contract: **sharp `3px` corners + `1px` hairlines = archival canvas; curved `12px`/`16px` Liquid Glass = elevated controls**.

---

## Required Changes

### 1. Eliminate Verbosity Across Every Workspace
Refactor UI copy across these verified hotspots:
- **`VaultOverlayProvider.tsx`:**
  - Remove the subtitle *"Local Are.na archive, sync bridge, and zero-API offline vault"* under the `loc.al` mark.
  - Compress the 3 destination row subtitles to crisp archival labels:
    - `Pruned Files` -> `Archived locally · SHA-256`
    - `Sync Bridge` -> live status metric only (e.g., `Idle · 15m` or `Syncing…`)
    - `Offline View` -> `Local disk mirror`
  - Keep the footer switch label concise (`Show on visit`) and CTA (`Enter Feed`).
- **`OfflineVaultWorkspace.tsx`:**
  - Replace multi-line descriptions (*"Freed from Are.na online storage after local SHA-256 verification"*, *"When Autopilot or archive-first pruning frees oldest blocks..."*) with single-line archival headers (`Offline` + `N channels · N blocks · N pruned`) and concise empty states (`No pruned files yet.`).
- **`SettingsWorkspace.tsx`:**
  - Remove paragraph descriptions under Appearance, Theme, Default Channel View, Grid Density, Home Splash, and Account sections. Let the section title + segmented controls + 2–4 word captions (`Dawn · Light · Dusk · Dark`) self-explain.
- **`ArenaHubWorkspace.tsx`:**
  - Remove multi-sentence intro blocks above Sync & Accounts, My Synced Channels, Followed Network Channels, and Quota & Cache.
  - Replace with single-line status headers (`185/200 online · Prune @ 185 · Reset to 160`) and an optional `?` info popover for the 4-check SHA-256 safety gate.
- **`ProfileWorkspace.tsx`, `HomeWorkspace.tsx`, `DiscoveryFeedPanel.tsx`, `SetupWorkspace.tsx`:**
  - Trim verbose empty states and helper sentences (*"Blocks created by other Are.na users that you connect into..."*, *"Create a channel and add files, URLs, or Markdown notes — or..."*) to `<= 8` words with one direct action link/button.

### 2. Archival Grid & Typography Alignment
- Ensure every count, quota figure, and date across `HomeWorkspace`, `ChannelHeader`, `ProfileWorkspace`, `OfflineVaultWorkspace`, and `ArenaHubWorkspace` uses `arena-mono-axis` (`tabular-nums`) so numbers never shift horizontally during SWR revalidation.
- Standardize page header padding (`px-[65px] py-[35px] max-[520px]:p-[15px]`) and hairline dividers (`border-arena-surface` / `border-arena-border`) across `/`, `/offline`, `/bridge`, `/settings`, `/groups`, and `/[username]` for seamless visual continuity during instant navigation.

### 3. Quiet Keyboard Navigation (`src/hooks/use-global-shortcuts.ts`)
Add a zero-clutter global shortcut hook mounted in `AppChrome.tsx` (strictly ignored when an `<input>`, `<textarea>`, `<select>`, `[contenteditable]`, or modal is focused):
- `/` -> Focus TopBar search (preserve existing behavior).
- `g` then `h` -> `/` (Feed)
- `g` then `e` -> `/?mode=explore` (Explore)
- `g` then `o` -> `/offline` (Offline View)
- `g` then `b` -> `/bridge?tab=sync` (Sync Bridge)
- `g` then `s` -> `/settings` (Settings)
- `n` -> Open `AddBlockModal` (if signed in)

---

## Verification Checklist
1. Add `src/lib/pass28.test.ts` (`node:test`) verifying:
   - Removed verbose boilerplate strings no longer exist in `VaultOverlayProvider.tsx`, `OfflineVaultWorkspace.tsx`, `SettingsWorkspace.tsx`, and `ArenaHubWorkspace.tsx`.
   - `use-global-shortcuts.ts` ignores editable elements and resolves `g+h`, `g+e`, `g+o`, `g+b`, `g+s` targets cleanly.
   - `arena-mono-axis` is applied on quota/vault count indicators.
2. Run `./node_modules/.bin/tsc --noEmit`, `bun test --conditions=react-server src/lib/*.test.ts`, `npm run lint`, and `npm run build` — all green.
3. Update `HANDOFF.md` with Pass 28 summary and exact verification outputs.
