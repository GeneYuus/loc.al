import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

export interface LocalApiAuthResult {
  authorized: boolean;
  reason?: string;
  corsHeaders: Record<string, string>;
}

const EXTENSION_ORIGIN_PREFIXES = [
  "chrome-extension://",
  "moz-extension://",
  "safari-web-extension://",
  "edge-extension://",
];

function isExtensionOrigin(origin: string | null): boolean {
  if (!origin) return false;
  const lower = origin.trim().toLowerCase();
  return EXTENSION_ORIGIN_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const first = raw.split(",")[0]?.trim().toLowerCase();
  return first || null;
}

function extractUrlHost(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return null;
  }
}

function collectAllowedHosts(headers: Headers, requestUrl?: string): Set<string> {
  const hosts = new Set<string>();
  const forwardedHost = normalizeHost(headers.get("x-forwarded-host"));
  const host = normalizeHost(headers.get("host"));
  const urlHost = requestUrl ? extractUrlHost(requestUrl) : null;
  const appHost = extractUrlHost(process.env.APP_URL ?? null);
  const baseHost = extractUrlHost(process.env.BASE_URL ?? null);
  const trustProxyHeaders = process.env.TRUST_PROXY_HEADERS === "true";

  if (
    forwardedHost &&
    (trustProxyHeaders ||
      forwardedHost === appHost ||
      forwardedHost === baseHost)
  ) {
    hosts.add(forwardedHost);
  }
  if (host) hosts.add(host);
  if (urlHost) hosts.add(urlHost);
  if (appHost) hosts.add(appHost);
  if (baseHost) hosts.add(baseHost);

  return hosts;
}

/**
 * Determines whether a request originates from the same-origin loc.al browser UI.
 * Browser extensions (`chrome-extension://`, `moz-extension://`, etc.), cross-origin
 * callers, and non-browser HTTP clients return `false`.
 */
export function isSameOriginBrowserRequest(
  headers: Headers,
  requestUrl?: string
): boolean {
  const origin = headers.get("origin")?.trim() || null;
  const secFetchSite = headers.get("sec-fetch-site")?.trim().toLowerCase() || null;
  const referer = headers.get("referer")?.trim() || null;
  const allowedHosts = collectAllowedHosts(headers, requestUrl);

  if (origin) {
    if (isExtensionOrigin(origin)) {
      return false;
    }
    const originHost = extractUrlHost(origin);
    if (!originHost || !allowedHosts.has(originHost)) {
      return false;
    }
    if (secFetchSite && secFetchSite !== "same-origin") {
      return false;
    }
    return true;
  }

  if (secFetchSite === "same-origin") {
    return true;
  }

  if (referer) {
    const refererHost = extractUrlHost(referer);
    if (refererHost && allowedHosts.has(refererHost)) {
      return true;
    }
  }

  return false;
}

function isPlaceholderLocalApiKey(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized === "change_me_clipper_key" ||
    normalized.startsWith("change_me_")
  );
}

/**
 * Constant-time API key comparison using SHA-256 digests to avoid leaking key length.
 * Always fails closed (`false`) when `configuredKey` is empty or a `change_me_`
 * placeholder in production.
 */
export function verifyLocalApiKey(
  providedKey: string | null | undefined,
  configuredKey: string | null | undefined
): boolean {
  const expected = configuredKey?.trim() ?? "";
  if (!expected) {
    return false;
  }

  if (
    process.env.NODE_ENV === "production" &&
    isPlaceholderLocalApiKey(expected)
  ) {
    return false;
  }

  const candidate = providedKey?.trim() ?? "";
  if (!candidate) {
    return false;
  }

  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  const candidateDigest = createHash("sha256").update(candidate, "utf8").digest();
  return timingSafeEqual(expectedDigest, candidateDigest);
}

/**
 * Computes safe CORS response headers for browser extension and same-origin requests.
 * Arbitrary third-party web origins are never echoed in Access-Control-Allow-Origin.
 */
export function buildLocalApiCorsHeaders(
  headers: Headers,
  requestUrl?: string
): Record<string, string> {
  const origin = headers.get("origin")?.trim() || null;
  const corsHeaders: Record<string, string> = {
    Vary: "Origin",
  };

  if (!origin) {
    return corsHeaders;
  }

  const originHost = extractUrlHost(origin);
  const allowedHosts = collectAllowedHosts(headers, requestUrl);
  const isSameHost = Boolean(originHost && allowedHosts.has(originHost));

  if (isExtensionOrigin(origin) || isSameHost) {
    corsHeaders["Access-Control-Allow-Origin"] = origin;
    corsHeaders["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    corsHeaders["Access-Control-Allow-Headers"] =
      "Content-Type, X-Local-Api-Key";
    corsHeaders["Access-Control-Max-Age"] = "600";
  }

  return corsHeaders;
}

/**
 * Enforces `X-Local-Api-Key` against `process.env.LOCAL_API_KEY` (or an explicit override
 * in tests). When configured:
 * - Same-origin browser UI requests without an explicit key are allowed seamlessly.
 * - Any request supplying `X-Local-Api-Key` must match the configured key.
 * - Cross-origin, browser extension, and external HTTP client requests MUST supply a
 *   valid `X-Local-Api-Key`.
 */
export function authorizeLocalApiRequest(
  request: { headers: Headers; url?: string },
  configuredKeyOverride?: string | null
): LocalApiAuthResult {
  const configuredKey =
    configuredKeyOverride !== undefined
      ? configuredKeyOverride
      : process.env.LOCAL_API_KEY?.trim() || process.env.LOCAL_NA_API_KEY;
  const expected = configuredKey?.trim() ?? "";
  const corsHeaders = buildLocalApiCorsHeaders(request.headers, request.url);

  if (!expected) {
    return { authorized: true, corsHeaders };
  }

  const providedKey = request.headers.get("x-local-api-key");

  if (providedKey !== null) {
    if (verifyLocalApiKey(providedKey, expected)) {
      return { authorized: true, corsHeaders };
    }
    return {
      authorized: false,
      reason: "Invalid X-Local-Api-Key header.",
      corsHeaders,
    };
  }

  if (isSameOriginBrowserRequest(request.headers, request.url)) {
    return { authorized: true, corsHeaders };
  }

  return {
    authorized: false,
    reason: "Missing X-Local-Api-Key header.",
    corsHeaders,
  };
}

export function applyCorsHeaders(
  response: NextResponse,
  corsHeaders: Record<string, string>
): NextResponse {
  for (const [key, value] of Object.entries(corsHeaders)) {
    response.headers.set(key, value);
  }
  return response;
}

export function unauthorizedLocalApiResponse(
  auth: LocalApiAuthResult
): NextResponse {
  const res = NextResponse.json(
    { error: auth.reason ?? "Unauthorized." },
    { status: 401 }
  );
  return applyCorsHeaders(res, auth.corsHeaders);
}

export function localApiOptionsResponse(request: {
  headers: Headers;
  url?: string;
}): NextResponse {
  const corsHeaders = buildLocalApiCorsHeaders(request.headers, request.url);
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}
