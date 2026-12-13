# Pass 16 — Complete `loc.al` Internal, Docker & Extension Naming Sweep + Jellyserve Readiness

> **AI Studio Setup:** Start a **fresh Gemini 4 Neon chat** (`high` thinking) after Pass 15 is merged and green. Attach the updated `HANDOFF.md`.

## Why This Pass Exists

A repository audit of `GeneYuus/loc.al` after Pass 14 confirmed the user-facing UI is already branded `loc.al`, while a handful of internal identifiers, cookies, cache headers, package metadata, and Jellyserve Docker paths still carry legacy `localna` / `ArenaLocal` / `arena-local` / `ai-studio-applet` names. This pass finishes the `loc.al` naming sweep cleanly **without breaking existing user sessions, saved themes, or `.env` files**.

## Objective

Read `HANDOFF.md` first, then normalize all remaining legacy identifiers to `loc.al` / `loc-al` / `local_` while preserving backwards-compatible read fallbacks for existing cookies, `localStorage` keys, and environment variables.

## Deliverables

1. **Package & Manifest Naming (`package.json`, `metadata.json`, `extension/`)**
   * Update `package.json` `"name"` from `"ai-studio-applet"` to `"loc.al"`.
   * Audit `metadata.json` and `extension/` (manifest name, popup copy, default base URL placeholder `http://100.78.162.22:3080`, and `X-Local-Api-Key` header) so every user-facing and manifest string uses `loc.al`.

2. **Backwards-Compatible Runtime Keys & Headers (`src/`)**
   * **Theme storage (`src/app/layout.tsx`, `src/hooks/use-theme.ts`):** Write to `loc-al-theme` and dispatch `loc-al-theme-change`, with a one-time read fallback to legacy `localna-theme` so existing browsers keep their chosen theme.
   * **Session & OAuth cookies (`src/lib/auth-policy.ts`, `src/lib/auth.ts`, `src/lib/arena-oauth.ts`, `src/components/SetupWorkspace.tsx`):**
     * Primary session cookie: `loc_al_session` (accept legacy `localna_session` on read and migrate on next login).
     * OAuth nonce cookie: `loc_al_arena_oauth_nonce`; popup window name: `loc-al-arena-oauth`.
   * **Cache, Rate-Limiter & Export identifiers (`src/lib/arena-http-cache.ts`, `src/lib/arena-ratelimit.ts`, `src/lib/channel-export.ts`, `src/db/index.ts`, `src/lib/crypto.ts`):**
     * Rename cache header `X-Localna-Cache` -> `X-Loc-Al-Cache`.
     * Rename Redis key prefix `localna:arena:rl:` -> `loc-al:arena:rl:`.
     * Rename default export fallback slug `"localna-channel"` -> `"loc-al-channel"`.
     * Rename `globalThis` singleton handles (`__localnaPool`, `__localnaDb`, `__localnaArenaHttpCacheStore`, `__localnaArenaOAuthStates`, `__localnaArenaRateLimiter`, `__localnaEphemeralEncryptionKey`) to `__locAl*`.
   * **API Key env compatibility (`src/lib/auth.ts`, `src/lib/local-api-auth.ts`):** Prefer `LOCAL_API_KEY` while keeping `LOCAL_NA_API_KEY` as a silent fallback so existing `.env` setups never break.

3. **Jellyserve Docker Compose & Windows Installer Alignment (`docker/`, `DEPLOY_JELLYSERVE.md`)**
   * Update `docker/docker-compose.snippet.yml`, `docker/install-jellyserve.ps1`, `docker/.env.example`, and `DEPLOY_JELLYSERVE.md` so service/container names, host paths, and DB names match `loc.al` conventions:
     * Services & containers: `loc-al`, `loc-al-db`, `loc-al-redis` (image `loc.al:latest`, port `0.0.0.0:3080:3080`).
     * Forward-slash Windows bind mounts (mandatory for Tugtainer port `9412`): `D:/Jellyserve/loc.al/src`, `D:/Jellyserve/loc.al/postgres`, `D:/Jellyserve/loc.al/redis`, `D:/Jellyserve/loc.al/media`.
     * Preserve `dev.quenary.tugtainer.protected: "true"` on all 3 services, `4G` memory limit, `NODE_BUILD_HEAP_MB=4096`, `TZ: America/New_York`, `BASE_URL: "http://100.78.162.22:3080"`, and `MINIFLUX_URL: "http://miniflux:8080"`.
     * Keep `install-jellyserve.ps1` compliant with Jellyserve PowerShell rules (timestamped backup of `D:\Jellyserve\docker-compose.yml`, UTF-8 no-BOM write, `docker compose config --quiet` validation with rollback, `$isAdmin` guard before `New-NetFirewallRule`, and `(docker inspect ... | ConvertFrom-Json)[0]` without Go-template quotes).

## Verification & Handoff

* Run `grep -rn -i "local\.na\|localna\|ArenaLocal\|arena-local" src/ docker/ extension/ package.json` and confirm the only remaining hits (if any) are explicit backwards-compatibility fallback constants (`localna-theme`, `localna_session`, `LOCAL_NA_API_KEY`).
* Update affected unit tests (`src/lib/pass*.test.ts`) to assert the new `loc.al` headers/keys/fallbacks.
* Run `./node_modules/.bin/tsc --noEmit`, `bun test src/lib/*.test.ts`, `eslint .`, and `node scripts/run-next-build.mjs`, showing exact outputs.
* Update `HANDOFF.md` with Pass 16 completion status.
