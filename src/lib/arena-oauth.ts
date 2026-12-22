import { timingSafeEqual } from "node:crypto";
import {
  generateOpaqueToken,
  generatePkcePair,
  sha256Hex,
} from "./crypto";
import type {
  ArenaConnectionSummary,
  ArenaTokenScope,
  ArenaUserTier,
} from "./types";

export const ARENA_OAUTH_NONCE_COOKIE = "loc_al_arena_oauth_nonce";
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 256;

const ARENA_API_V3_BASE = "https://api.are.na/v3";
const ARENA_OAUTH_AUTHORIZE_URL = "https://www.are.na/oauth/authorize";
const ARENA_OAUTH_TOKEN_URL = `${ARENA_API_V3_BASE}/oauth/token`;

export interface PendingArenaOAuthState {
  nonceHash: string;
  codeVerifier: string;
  userId: string | null;
  mode: "popup" | "redirect";
  expiresAt: number;
}

export interface ArenaTokenVerificationResult {
  arenaUserId: number;
  arenaUsername: string;
  arenaFullName: string | null;
  arenaAvatarUrl: string | null;
  arenaBio: string | null;
  arenaTier: ArenaUserTier;
  scope: ArenaTokenScope;
}

function parseHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Defensively extracts an HTTPS avatar URL from Are.na `/v3/me` or user payloads
 * (handles both direct HTTPS strings and `{ display, thumb, original }` objects).
 */
export function extractArenaAvatarUrl(raw: unknown): string | null {
  const direct = parseHttpsUrl(raw);
  if (direct) return direct;
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    for (const key of ["display", "thumb", "original", "url", "src"]) {
      const candidate = rec[key];
      const parsed = parseHttpsUrl(candidate);
      if (parsed) return parsed;
      if (candidate && typeof candidate === "object") {
        const nested = parseHttpsUrl(
          (candidate as Record<string, unknown>).url ??
            (candidate as Record<string, unknown>).src
        );
        if (nested) return nested;
      }
    }
  }
  return null;
}

/**
 * Defensively extracts a plain-text bio from Are.na `/v3/me` or user payloads
 * (handles both plain strings and `{ plain?, markdown? }` objects).
 */
export function extractArenaBio(raw: unknown): string | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
  }
  if (raw && typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.plain === "string" && rec.plain.trim()) {
      return rec.plain.trim();
    }
    if (typeof rec.markdown === "string" && rec.markdown.trim()) {
      return rec.markdown.trim();
    }
  }
  return null;
}

declare global {
  var __locAlArenaOAuthStates:
    | Map<string, PendingArenaOAuthState>
    | undefined;
}

function getStateStore(): Map<string, PendingArenaOAuthState> {
  if (!globalThis.__locAlArenaOAuthStates) {
    globalThis.__locAlArenaOAuthStates = new Map();
  }
  return globalThis.__locAlArenaOAuthStates;
}

function pruneExpiredStates(now = Date.now()): void {
  const store = getStateStore();
  for (const [key, entry] of store.entries()) {
    if (entry.expiresAt <= now) {
      store.delete(key);
    }
  }
  while (store.size > MAX_PENDING_STATES) {
    const oldestKey = store.keys().next().value;
    if (oldestKey) {
      store.delete(oldestKey);
    } else {
      break;
    }
  }
}

export function isArenaOAuthConfigured(): boolean {
  return Boolean(process.env.ARENA_OAUTH_CLIENT_ID?.trim());
}

/**
 * Resolves the canonical public base URL for OAuth redirect URIs from server env vars
 * (`APP_URL` or `BASE_URL`). Never trusts the incoming `Host` header.
 */
export function getOAuthBaseUrl(fallbackUrl?: string): string {
  const configured =
    process.env.APP_URL?.trim() || process.env.BASE_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  if (fallbackUrl) {
    try {
      const parsed = new URL(fallbackUrl);
      return `${parsed.protocol}//${parsed.host}`;
    } catch {
      // fall through
    }
  }
  const port = process.env.PORT?.trim() || "3000";
  return `http://localhost:${port}`;
}

export function getArenaOAuthRedirectUri(fallbackUrl?: string): string {
  return `${getOAuthBaseUrl(fallbackUrl)}/api/auth/arena/callback`;
}

/**
 * Creates a single-use, browser-bound PKCE OAuth state entry and Are.na authorize URL.
 */
export function createArenaOAuthStart(params: {
  userId: string | null;
  mode: "popup" | "redirect";
  redirectUri: string;
  clientId?: string;
}): {
  state: string;
  nonce: string;
  authorizeUrl: string;
  codeVerifier: string;
} {
  const clientId =
    params.clientId?.trim() || process.env.ARENA_OAUTH_CLIENT_ID?.trim() || "";
  if (!clientId) {
    throw new Error("ARENA_OAUTH_CLIENT_ID is not configured.");
  }

  pruneExpiredStates();

  const state = generateOpaqueToken(24);
  const nonce = generateOpaqueToken(24);
  const { codeVerifier, codeChallenge, codeChallengeMethod } =
    generatePkcePair();

  getStateStore().set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    userId: params.userId,
    mode: params.mode,
    expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
  });

  const url = new URL(ARENA_OAUTH_AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "write");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", codeChallengeMethod);

  return {
    state,
    nonce,
    authorizeUrl: url.toString(),
    codeVerifier,
  };
}

/**
 * Consumes a single-use OAuth state after verifying TTL and the browser-bound nonce cookie.
 */
export function consumeArenaOAuthState(
  state: string | null | undefined,
  nonceCookieValue: string | null | undefined
): PendingArenaOAuthState | null {
  if (!state || !nonceCookieValue) {
    return null;
  }

  pruneExpiredStates();
  const store = getStateStore();
  const entry = store.get(state);
  if (!entry) {
    return null;
  }

  // Single-use: always delete immediately to prevent replay attacks
  store.delete(state);

  if (entry.expiresAt <= Date.now()) {
    return null;
  }

  const providedHash = Buffer.from(sha256Hex(nonceCookieValue), "utf8");
  const expectedHash = Buffer.from(entry.nonceHash, "utf8");
  if (
    providedHash.length !== expectedHash.length ||
    !timingSafeEqual(providedHash, expectedHash)
  ) {
    return null;
  }

  return entry;
}

/**
 * Exchanges an Are.na OAuth 2.0 authorization code + PKCE `code_verifier` at
 * `POST https://api.are.na/v3/oauth/token`.
 */
export async function exchangeArenaOAuthCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<{
  accessToken: string;
  scope: ArenaTokenScope;
}> {
  const clientId = process.env.ARENA_OAUTH_CLIENT_ID?.trim() || "";
  const clientSecret = process.env.ARENA_OAUTH_CLIENT_SECRET?.trim() || "";

  if (!clientId) {
    throw new Error("ARENA_OAUTH_CLIENT_ID is not configured.");
  }

  const body: Record<string, string> = {
    grant_type: "authorization_code",
    client_id: clientId,
    code: params.code,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
  };
  if (clientSecret) {
    body.client_secret = clientSecret;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(ARENA_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const data = (await response.json().catch(() => null)) as {
      access_token?: string;
      scope?: string;
      error?: string;
      error_description?: string;
      message?: string;
    } | null;

    if (!response.ok || !data?.access_token) {
      const detail =
        data?.error_description ||
        data?.message ||
        data?.error ||
        `Are.na token exchange failed (HTTP ${response.status}).`;
      throw new Error(detail);
    }

    const scopeStr = (data.scope ?? "").toLowerCase();
    const scope: ArenaTokenScope = scopeStr.includes("write")
      ? "write"
      : "read";

    return {
      accessToken: data.access_token.trim(),
      scope,
    };
  } finally {
    clearTimeout(timer);
  }
}

function normalizeArenaTier(raw: unknown): ArenaUserTier {
  if (raw === "premium" || raw === "supporter") {
    return raw;
  }
  return "free";
}

function parseScopeFromHeaders(headers: Headers): ArenaTokenScope | null {
  const headerVal =
    headers.get("x-oauth-scopes") ||
    headers.get("x-accepted-oauth-scopes") ||
    headers.get("x-scope");
  if (!headerVal) return null;
  const lower = headerVal.toLowerCase();
  if (lower.includes("write")) return "write";
  if (lower.includes("read")) return "read";
  return null;
}

/**
 * Verifies an Are.na Bearer token live against `GET https://api.are.na/v3/me`.
 * When `knownScope` is not provided (e.g. a pasted PAT), checks response scope headers
 * and falls back to a zero-side-effect `POST /v3/uploads/presign` (`{ files: [] }`) probe:
 * HTTP 403 confirms read-only (`read`), while 400/422/200 confirms write authorization (`write`).
 */
export async function verifyArenaTokenLive(
  accessToken: string,
  knownScope?: ArenaTokenScope
): Promise<ArenaTokenVerificationResult> {
  const token = accessToken.trim();
  if (!token) {
    throw new Error("Are.na token is required.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let meRes: Response;
  try {
    meRes = await fetch(`${ARENA_API_V3_BASE}/me`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (meRes.status === 401 || meRes.status === 403) {
    throw new Error(
      "Are.na rejected this token. Check that it was copied completely and has not been revoked."
    );
  }

  if (!meRes.ok) {
    throw new Error(`Are.na verification failed (HTTP ${meRes.status}).`);
  }

  const payload = (await meRes.json().catch(() => null)) as {
    id?: number;
    slug?: string;
    name?: string;
    tier?: string;
    avatar?: unknown;
    bio?: unknown;
  } | null;

  if (!payload || typeof payload.id !== "number" || !payload.slug) {
    throw new Error("Unexpected response from Are.na /v3/me.");
  }

  let scope: ArenaTokenScope =
    knownScope ?? parseScopeFromHeaders(meRes.headers) ?? "read";

  if (!knownScope && !parseScopeFromHeaders(meRes.headers)) {
    const probeController = new AbortController();
    const probeTimer = setTimeout(() => probeController.abort(), 8_000);
    try {
      const probeRes = await fetch(`${ARENA_API_V3_BASE}/uploads/presign`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ files: [] }),
        signal: probeController.signal,
      });

      if (probeRes.status === 403 || probeRes.status === 401) {
        scope = "read";
      } else if (
        probeRes.status === 200 ||
        probeRes.status === 400 ||
        probeRes.status === 422
      ) {
        scope = "write";
      }
    } catch {
      // Conservative fallback to read-only if probe cannot complete
      scope = "read";
    } finally {
      clearTimeout(probeTimer);
    }
  }

  return {
    arenaUserId: payload.id,
    arenaUsername: payload.slug,
    arenaFullName: typeof payload.name === "string" ? payload.name : null,
    arenaAvatarUrl: extractArenaAvatarUrl(payload.avatar),
    arenaBio: extractArenaBio(payload.bio),
    arenaTier: normalizeArenaTier(payload.tier),
    scope,
  };
}

function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Renders the minimal OAuth popup callback HTML page that notifies the parent
 * loc.al window strictly at `window.location.origin` and closes the popup, or
 * redirects cleanly to `/setup` when opened in full-page redirect mode.
 */
export function renderArenaOAuthCallbackHtml(
  result:
    | {
        ok: true;
        connection: ArenaConnectionSummary;
        mode: "popup" | "redirect";
        signedIn?: boolean;
      }
    | { ok: false; error: string; mode: "popup" | "redirect" }
): string {
  const messagePayload = result.ok
    ? {
        type: "ARENA_OAUTH_SUCCESS",
        connection: result.connection,
        ...(result.signedIn ? { signedIn: true } : {}),
      }
    : { type: "ARENA_OAUTH_ERROR", error: result.error };

  const fallbackHref = result.ok
    ? result.signedIn
      ? "/"
      : "/setup?step=2&arena=connected"
    : `/setup?step=2&arena_error=${encodeURIComponent(result.error)}`;

  const returnLabel =
    result.ok && result.signedIn
      ? "Open loc.al"
      : "Return to loc.al Setup";

  const titleText = result.ok
    ? "Are.na Connected"
    : "Are.na Authorization Failed";
  const bodyText = result.ok
    ? "Your Are.na account is connected. You can close this window."
    : result.error;

  const safeBody = bodyText
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${titleText} · loc.al</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #ffffff;
      color: #111111;
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
    }
    .card {
      max-width: 420px;
      border: 1px solid #d4d4d4;
      padding: 24px;
    }
    h1 {
      font-size: 16px;
      font-weight: 600;
      margin: 0 0 8px 0;
    }
    p {
      font-size: 13px;
      line-height: 1.5;
      color: #555555;
      margin: 0 0 16px 0;
    }
    a {
      font-size: 13px;
      color: #111111;
      text-decoration: underline;
    }
  </style>
</head>
<body>
  <div class="card">
    <h1>${titleText}</h1>
    <p>${safeBody}</p>
    <a href="${fallbackHref}">${returnLabel}</a>
  </div>
  <script>
    (function() {
      var payload = ${escapeJsonForScript(messagePayload)};
      var fallbackHref = ${escapeJsonForScript(fallbackHref)};
      if (window.opener && !window.opener.closed) {
        try {
          window.opener.postMessage(payload, window.location.origin);
          window.close();
          return;
        } catch (e) {}
      }
      window.location.replace(fallbackHref);
    })();
  </script>
</body>
</html>`;
}
