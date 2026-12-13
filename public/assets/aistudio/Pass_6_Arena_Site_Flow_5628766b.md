# Pass 6 — Authentic Are.na Site Flow, Inline Add-Block Dropzone, Channel Nesting & Intercepting Lightbox

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking). Ensure `HANDOFF.md` from Pass 5 is in the project so Neon upgrades the existing app cleanly without regressing Passes 1–5.

## Objective

Read `HANDOFF.md` first, then audit and upgrade the existing **Local.na** UI and routing so the site matches **Are.na's exact day-to-day navigation and interaction flow**: Feed, Profile Index, inline first-tile **Add Block** dropzone, channels-inside-channels, inline **"+ New channel & connect"**, and an intercepting **Block Lightbox** with keyboard stepping over the channel grid.

## Deliverables

1. **Global `TopBar.tsx` & Core Navigation Flow**
   - Pin Are.na's minimal Swiss hairline top bar across all views:
     - Left: Are.na mark (links to Feed `/`) + live search input (instant dropdown previewing matching Channels & Blocks; `Enter` navigates to `/search`).
     - Right: `+ New Channel` quick modal trigger, `Bridge` link (`/bridge`), Activity bell (recent local connections & Are.na sync jobs), and Profile menu (`/[username]`, Settings, Light/Dark toggle).
   - Keep zero likes, zero algorithmic ranking, and zero folder trees.

2. **Feed (`/`) & Profile Index (`/[username]`)**
   - Add `GET /api/feed` returning reverse-chronological activity grouped by channel ("Connected N blocks to [Channel]" with horizontal 1:1 preview rows).
   - Upgrade `/` to render this chronological Feed (with quick toggle to All Channels if desired).
   - Build `/[username]` with user header, **Channels (Index)** and **Blocks** tabs, sorting (`Recently Updated`, `Alphabetical`, `Most Connected`), and filters for Visibility (`All`, `Open`, `Closed`, `Private`) and Origin (`All`, `Local`, `Are.na Bridged`).

3. **Channel Page Flow (`/[username]/[slug]`)**
   - Upgrade `ChannelHeader.tsx` to include:
     - `Username / Channel Title` breadcrumb rendered in the channel's semantic visibility color (`open` / `closed` / `private`) via `@aredotna/tokens`.
     - **Connect Channel →** button to nest this entire channel inside another channel (`type = 'Channel'` block connection).
     - Sort control (`Manual Position`, `Newest`, `Oldest`), View switcher (`Grid` / `Table` / `Present`), Export menu (`JSON` / `HTML` / `ZIP`), and Channel Settings drawer.
   - Add **Inline First-Tile `AddBlockCard.tsx`**: always renders as the very first `1:1` square tile inside an editable channel grid (just like real Are.na). Supports dropping files, pasting a URL, typing raw Markdown text, or clicking to upload directly into the active channel without leaving the grid.
   - Ensure nested `Channel` tiles in `BlockCard.tsx` render with their semantic visibility border color, title, block count, and click-through navigation.

4. **Intercepting Block Lightbox (`@modal/(.)block/[id]` + `/block/[id]`)**
   - Upgrade block clicks inside a channel grid to open an intercepting Next.js parallel-route modal over the grid (preserving grid scroll position and updating the URL cleanly; direct navigation/refresh to `/block/[id]` renders the full-page view).
   - Support `←` / `→` keyboard stepping (and touch swipe) between sibling blocks in the active channel, and `Esc` to close.
   - Split layout: left pane (70%) shows full-res image, playable media/oEmbed, rendered Markdown, PDF, or webpage card; right pane (30%) shows inline-editable Title, Description, Alt-Text, Source URL, **Connect →** button, **All Connections** backlinks (local boards + "Also on Are.na" for bridged blocks), and **Comments**.

5. **Upgraded `ConnectPopover.tsx`**
   - Keyboard-navigable (`↑` / `↓` / `Enter` / `Esc`) channel filter with multi-select checkboxes and an inline **"+ Create '[query]' & connect"** row so users can create a new channel and connect a block (or nested channel) in one step.

## Verification & Handoff

- Verify zero regressions to existing `/api/*`, `/bridge`, `/search`, and `/api/export/[slug]` routes from Passes 1–5.
- Confirm zero hardcoded hex colors outside `@aredotna/tokens` and zero hardcoded `localhost` URLs in client fetches.
- Run `npx tsc --noEmit` and `npm run build`, show exact command outputs, and update `HANDOFF.md` for Pass 7.
