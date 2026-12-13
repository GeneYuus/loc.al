# Pass 4 — Table View, Presentation Mode, Full-Text Search, Exports & Web Clipper

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking). Ensure `HANDOFF.md` from Pass 3 is in the project.

## Objective

Read `HANDOFF.md` first, then complete full Are.na feature parity: structured Table view, fullscreen Presentation Mode, instant PostgreSQL full-text search, multi-format channel exports, and a lightweight Manifest V3 browser clipper.

## Deliverables

1. **Channel View Modes (`ChannelTableView.tsx`, `PresentationMode.tsx`)**
   - Wire both views into `ChannelHeader.tsx`'s view switcher alongside the 1:1 Grid view (persisting preference in URL query `?view=grid|table|present`).
   - `ChannelTableView.tsx`: Clean hairline table displaying thumbnail, Title, Type, Origin (`Local` vs. `↗ Are.na`), Connected Date, Connections Count, and Source URL, with client/server sorting and quick inline Connect/Remove actions.
   - `PresentationMode.tsx`: Distraction-free fullscreen slideshow (`←` / `→` to step, `I` to toggle caption/description overlay, `Esc` to exit) showing high-res local/mirrored assets cleanly centered.

2. **Unified Local + Bridged Search (`src/app/search/page.tsx`, `src/app/api/search/route.ts`)**
   - Query PostgreSQL using the `search_tsv` GIN index plus `pg_trgm` fuzzy matching across `blocks`, `channels`, and `comments`.
   - Provide filter controls for Block Type (`All`, `Image`, `Text`, `Link`, `Attachment`, `Media`, `Channel`) and Origin (`All`, `Local`, `Are.na Bridged`).

3. **Channel Exports (`src/app/api/export/[slug]/route.ts`)**
   - Support `?format=json`, `?format=html` (self-contained printable HTML archive), and `?format=zip` (streaming ZIP archive bundling `index.json`, `index.html`, and every local/mirrored media file from `/data/media`, modeled on Are.na's `download-arena-channel`).
   - Add an Export dropdown to `ChannelHeader.tsx`.

4. **Manifest V3 Browser Web Clipper (`extension/`)**
   - Create a minimal Chrome/Edge/Waterfox Manifest V3 extension (`manifest.json`, `background.js`, `popup.html`, `popup.js`) with context-menu **"Save to Local.na"** for links, images, and highlighted text.
   - Allow configuring the server base URL (default `http://100.78.162.22:3080`) and `X-Local-Api-Key` (validated against `process.env.LOCAL_API_KEY` on `/api/blocks` and `/api/channels`).

## Verification & Handoff

- Run `npx tsc --noEmit` and `npm run build`, showing exact output.
- Verify `/api/search` handles empty and special-character queries safely via parameterized Drizzle queries, and `/api/blocks` enforces `X-Local-Api-Key` when called from the extension.
- Update `HANDOFF.md` with all new routes, export formats, and extension files.
