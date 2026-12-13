# Pass 8 — Optional Multi-User Accounts, Guest-First Browsing & Are.na OAuth/PAT Setup Flow

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking). Ensure `HANDOFF.md` from Pass 7 is in the project.

## Objective

Read `HANDOFF.md` first, then add an **optional multi-user account system** so every signed-in user gets their own personalized Local.na workspace and Are.na sync settings, while **unauthenticated guests can freely browse** public/open local boards and public Are.na channels without ever hitting a login wall.

## Deliverables

1. **Multi-User Auth & Encrypted Credentials Schema (`src/db/schema.ts` + migration)**
   - Extend `users` with `password_hash` (nullable for mirrored Are.na-only authors), `role` (`admin` | `member`), and `last_login_at`.
   - Add `user_sessions`: `id` (uuid pk), `user_id` (fk `users`), `token_hash` (unique text), `expires_at`, `created_at`.
   - Add `user_preferences`: `user_id` (pk fk `users`), `theme` (`light` | `dark` | `system`), `default_channel_view` (`grid` | `table`), `grid_density` (`compact` | `comfortable`), `auto_prune_enabled` (bool default `false`), `online_block_cap` (int default `200`), `prune_high_water` (int default `185`), `prune_low_water` (int default `160`).
   - Add `arena_credentials`: `user_id` (pk fk `users`), `auth_method` (`pat` | `oauth2`), `access_token_enc` (encrypted text using AES-256-GCM with `process.env.SESSION_ENCRYPTION_KEY`), `scope` (`read` | `write`), `arena_user_id` (bigint), `arena_username`, `arena_tier` (`free` | `premium` | `supporter`), `connected_at`, `last_verified_at`.

2. **Auth Helpers & Zero-Gate Guest Middleware (`src/lib/auth.ts`, `src/lib/crypto.ts`)**
   - Hash local passwords with Node's native `crypto.scrypt` + per-user random salt.
   - Store opaque session tokens in `HttpOnly`, `SameSite=Lax` cookies (never force `Secure` over plain HTTP Tailscale `http://100.78.162.22:3080`; auto-detect from `X-Forwarded-Proto` / `req.url`).
   - Implement `getOptionalSession()` (never throws/redirects for guests):
     - **Guest (unauthenticated):** Can browse `/`, `/search`, `/bridge`, public/open local channels (`visibility IN ('open', 'closed')`), and public Are.na resources freely. Write actions prompt gently to sign in or create an account.
     - **Authenticated User:** Sees their own private/closed channels, personal feed, notifications, saved preferences, and per-user Are.na bridge/sync controls.

3. **Optional Account Setup & Are.na Connection Flow (`/setup`, `/login`, `/api/auth/*`)**
   - `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`.
   - **Are.na OAuth 2.0 + PKCE (`S256`) routes** (per Are.na API v3.0.0 spec):
     - `GET /api/auth/arena/start`: Generates `code_verifier` + `S256` `code_challenge`, stores verifier in short-lived `HttpOnly` cookie, and redirects to `https://www.are.na/oauth/authorize?client_id=...&redirect_uri=...&response_type=code&scope=write&code_challenge=...&code_challenge_method=S256`.
     - `GET /api/auth/arena/callback`: Exchanges `code` + `code_verifier` at `POST https://api.are.na/v3/oauth/token`, calls `GET https://api.are.na/v3/me` to verify identity and tier, and saves the encrypted token in `arena_credentials`.
   - **Personal Access Token route (`POST /api/auth/arena/pat`):** Accepts a PAT from `https://www.are.na/settings/personal-access-tokens`, verifies it live via `GET /v3/me` + checks whether `write` scope is enabled (warning clearly if token is read-only), and saves encrypted.
   - **Guided `/setup` UI (skippable at every step):**
     - Step 1: Create local account (or click **"Continue browsing as guest"**).
     - Step 2: Optional Are.na connection (OAuth2 PKCE button when `ARENA_OAUTH_CLIENT_ID` is set, plus PAT paste box).
     - Step 3: Optional quick preferences (Light/Dark theme, online block cap & auto-prune opt-in).
   - Update `TopBar.tsx` so guests see a restrained **Sign in / Setup** link without blocking any browsing.

## Verification & Handoff

- Verify guest requests to `/`, `/search`, `/bridge`, and public channels return HTTP 200 with zero redirect to `/login`, while private channels return 404/403 to guests and 200 to their owner.
- Verify `access_token_enc` is encrypted at rest and never returned in any API response or client bundle.
- Run `npx tsc --noEmit` and `npm run build`, show exact command outputs, and update `HANDOFF.md` for Pass 9.
