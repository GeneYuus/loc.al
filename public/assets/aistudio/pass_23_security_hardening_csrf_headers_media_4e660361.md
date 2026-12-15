# Pass 23 — Security Hardening: CSRF Origin Enforcement, Global HTTP Headers, Private Media Isolation & Auth Rate Limiting

## Priority & Scope
**High-priority security engineering pass.** Closes concrete CSRF, access-control, header, secret-fallback, and media-isolation gaps found during the post-Pass 21 audit, without breaking AI Studio iframe preview mode or LAN/Tailscale HTTP (`http://100.78.162.22:3080`) access.

---

## Audit Findings to Remediate

| Finding | Location | Risk |
| :--- | :--- | :--- |
| **1. Missing CSRF origin check on authenticated `POST` routes** | `src/app/api/sync/trigger/route.ts`, `src/app/api/sync/resolve/route.ts` | When served over HTTPS, session cookies use `SameSite=None; Secure`. Any cross-site page can trigger bidirectional Are.na syncs, overwrite local blocks (`accept_remote`), or restore pruned connections (`restore_archived`). |
| **2. Admin override on external Are.na blocks** | `src/app/api/sync/resolve/route.ts` (lines 69, 184) | Still calls `canEditOwnedResource` instead of Pass 18's strict `canMutateOwnedResource`, allowing admins to mutate external mirrored items. |
| **3. Permissive CSRF fallback & untrusted `X-Forwarded-Host`** | `src/lib/auth-policy.ts` (`isAllowedCookieOrigin`) | Returns `true` when `Origin`, `Sec-Fetch-Site`, and `Referer` are all omitted, and unconditionally trusts any client-spoofed `X-Forwarded-Host` header. |
| **4. Empty API key bypasses `verifyLocalApiKey`** | `src/lib/local-api-auth.ts` (line 101) | `verifyLocalApiKey` returns `true` if `configuredKey` is empty (`if (!expected) return true;`). Empty/unconfigured keys should always fail closed (`false`). |
| **5. Zero global HTTP security headers** | `next.config.ts` | Pages and APIs lack `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and `Content-Security-Policy` (`frame-ancestors`). |
| **6. Unauthenticated private-channel media + `Cache-Control: public`** | `src/app/api/media/[...key]/route.ts` | Any caller with a media path can fetch files attached exclusively to `private` channels, and responses emit `Cache-Control: public, max-age=31536000, immutable`. |
| **7. No brute-force rate limiting on auth endpoints** | `src/app/api/auth/login/route.ts`, `src/app/api/auth/register/route.ts` | Unlimited password guessing and account enumeration attempts on LAN/Tailnet. |
| **8. Silent placeholder secrets in production** | `docker/entrypoint.sh`, `src/lib/crypto.ts` | Default `change_me_strong_password` / `change_me_clipper_key` or missing `SESSION_ENCRYPTION_KEY` can run silently in Docker. |

---

## Required Changes

### 1. Close All Cookie-Mutation CSRF Gaps & Harden `isAllowedCookieOrigin`
- In `src/app/api/sync/trigger/route.ts` and `src/app/api/sync/resolve/route.ts`, enforce `isAllowedCookieOrigin(request)` immediately after verifying `session` (returning `403 { error: "Cross-origin cookie mutation blocked." }`).
- In `src/app/api/sync/resolve/route.ts`, replace `canEditOwnedResource` with `canMutateOwnedResource` so only the actual block author / channel owner can resolve conflicts or restore archived items.
- Audit every `POST`, `PATCH`, `PUT`, and `DELETE` handler under `src/app/api/**/route.ts` to confirm **100%** call either `requireWriteActor(request)` or explicit `isAllowedCookieOrigin(request)`.
- In `src/lib/auth-policy.ts`:
  - Only trust `x-forwarded-host` when `process.env.TRUST_PROXY_HEADERS === "true"` or when it matches `APP_URL` / `BASE_URL` host.
  - When `Origin`, `Sec-Fetch-Site`, and `Referer` are **all** absent on a cookie-authenticated mutation, fail closed (`return false`) instead of `return true` (automated/CLI/Web Clipper callers authenticate via `X-Local-Api-Key`, not browser cookies). Keep existing unit tests updated to supply a valid `Origin` or `Sec-Fetch-Site: same-origin` header for browser cookie requests.

### 2. Fail-Closed `verifyLocalApiKey` & Production Secret Hygiene
- In `src/lib/local-api-auth.ts`, change `verifyLocalApiKey` so an empty or whitespace-only `configuredKey` ALWAYS returns `false` (never `true`).
- Reject known placeholder values (`change_me_clipper_key`) inside `verifyLocalApiKey` when `NODE_ENV === "production"`.
- In `docker/entrypoint.sh`, emit a prominent startup security warning if `SESSION_ENCRYPTION_KEY` is unset or if `LOC_AL_DB_PASSWORD` / `LOCAL_API_KEY` still contain `change_me_` placeholders (without crashing existing installs).

### 3. Add Global HTTP Security Headers in `next.config.ts`
Add `async headers()` in `next.config.ts` applying to `/(.*)`:
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()`
- `X-DNS-Prefetch-Control: off`
- `Content-Security-Policy`:
  - When `LOCAL_DOCKER_BUILD === 'true'` (Jellyserve production) and `ALLOW_IFRAME_EMBED !== 'true'`, include `frame-ancestors 'self'`.
  - In AI Studio preview (`LOCAL_DOCKER_BUILD !== 'true'`), omit restrictive `frame-ancestors` so the preview iframe continues to render cleanly.
  - Never break inline `THEME_INIT_SCRIPT`, `data:` / `blob:` previews, or Are.na CDN images.

### 4. Private-Channel Media Isolation (`src/app/api/media/[...key]/route.ts`)
- Before streaming a file in production (non-demo) mode, query whether any `blocks` row matching `local_file_path` or `thumb_file_path` is exclusively linked to `private` channel(s):
  - If the file is referenced **only** by `private` channel(s), resolve `getOptionalSession(request)` and return `404` (avoiding existence oracle) unless the viewer owns at least one of those channels (or is the block author).
  - For private-only media, emit `Cache-Control: private, max-age=31536000, immutable` instead of `public`.
  - For public/open/closed media (and demo mode), keep zero-overhead streaming and existing ETag/Range/SVG sandbox CSP headers intact.
  - Also harden `Content-Disposition: inline` and add `Content-Security-Policy: default-src 'none'; sandbox` for `.html`/`.htm` if ever stored as attachments.

### 5. Lightweight Auth Rate Limiter (`src/lib/auth-ratelimit.ts`)
- Create `src/lib/auth-ratelimit.ts` using a bounded in-memory sliding window (with optional Redis backing when `REDIS_URL` is configured, gracefully falling back to memory):
  - `/api/auth/login`: max `10` failed attempts per `(ip, username)` per `15` minutes -> HTTP `429` with `Retry-After` header.
  - `/api/auth/register`: max `5` registrations per `ip` per `15` minutes -> HTTP `429` with `Retry-After` header.
  - Clear the `(ip, username)` counter on successful login.

---

## Verification Checklist
1. Add `src/lib/pass23.test.ts` testing:
   - `POST /api/sync/trigger` and `POST /api/sync/resolve` reject cross-origin cookie requests with `403`.
   - `isAllowedCookieOrigin` fails closed when `Origin`, `Sec-Fetch-Site`, and `Referer` are all missing, and rejects spoofed `X-Forwarded-Host`.
   - `verifyLocalApiKey("", "")` and `verifyLocalApiKey("anything", "")` return `false`.
   - Auth rate limiter enforces `429` + `Retry-After` after 10 failures and resets on success.
   - Private-channel media isolation blocks unauthenticated / non-owner requests and emits `Cache-Control: private`.
2. Run `./node_modules/.bin/tsc --noEmit`, `bun test --conditions=react-server src/lib/*.test.ts`, `npm run lint`, and `npm run build` — all green.
3. Update `HANDOFF.md` with Pass 23 summary and exact verification outputs.
