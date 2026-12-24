import type { UserPreferencesSummary } from "@/lib/types";

export const SESSION_COOKIE_NAME = "loc_al_session";
export const LEGACY_SESSION_COOKIE_NAME = "localna_session";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

export const DEFAULT_USER_PREFERENCES: UserPreferencesSummary = {
  theme: "system",
  defaultChannelView: "grid",
  gridDensity: "comfortable",
  showLandingSplash: true,
  autoPruneEnabled: false,
  onlineBlockCap: 200,
  pruneHighWater: 185,
  pruneLowWater: 160,
  syncIntervalMinutes: 15,
  pruneIntervalMinutes: 15,
  autoSyncNewChannels: false,
  discoveryHalfLifeDays: 14,
  discoveryCacheMaxGb: 10,
  minifluxEnabled: false,
};

export interface SessionCookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: "none" | "lax";
  path: string;
  maxAge: number;
}

function normalizeProto(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const first = raw.split(",")[0]?.trim().toLowerCase();
  return first || null;
}

function extractHost(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Determines whether the incoming request is served over HTTPS (directly or behind an
 * HTTPS reverse proxy such as AI Studio Cloud Run or Tailscale HTTPS Serve).
 */
export function isHttpsRequest(request: {
  headers: Headers;
  url?: string;
}): boolean {
  const forwardedProto = normalizeProto(
    request.headers.get("x-forwarded-proto")
  );
  if (forwardedProto) {
    return forwardedProto === "https";
  }

  if (request.url) {
    try {
      return new URL(request.url).protocol === "https:";
    } catch {
      // fall through
    }
  }

  const configuredBase =
    process.env.APP_URL?.trim() || process.env.BASE_URL?.trim();
  if (configuredBase) {
    try {
      return new URL(configuredBase).protocol === "https:";
    } catch {
      // fall through
    }
  }

  return false;
}

/**
 * Protocol-aware cookie options:
 * - HTTPS (AI Studio cross-origin preview iframe, HTTPS reverse proxies):
 *   `HttpOnly; Secure; SameSite=None` (NO `Partitioned` attribute so OAuth popups
 *   share the cookie jar with the iframe).
 * - Plain HTTP LAN / Tailscale (`http://100.78.162.22:3080`):
 *   `HttpOnly; SameSite=Lax` (omits `Secure` so browsers accept the cookie over HTTP).
 */
export function buildSessionCookieOptions(
  request: { headers: Headers; url?: string },
  maxAge = SESSION_TTL_SECONDS
): SessionCookieOptions {
  const https = isHttpsRequest(request);
  return {
    httpOnly: true,
    secure: https,
    sameSite: https ? "none" : "lax",
    path: "/",
    maxAge,
  };
}

/**
 * Validates that cookie-authenticated state-changing requests originate from the same
 * host as loc.al (defends against CSRF when `SameSite=None` is used over HTTPS).
 * Fails closed when `Origin`, `Sec-Fetch-Site`, and `Referer` are all omitted, and
 * ignores client-supplied `X-Forwarded-Host` unless `TRUST_PROXY_HEADERS=true` or
 * it matches the configured `APP_URL`/`BASE_URL` host.
 */
export function isAllowedCookieOrigin(request: {
  headers: Headers;
  url?: string;
}): boolean {
  const allowedHosts = new Set<string>();
  const forwardedHost = normalizeProto(
    request.headers.get("x-forwarded-host")
  );
  const host = normalizeProto(request.headers.get("host"));
  const urlHost = extractHost(request.url);
  const appHost = extractHost(process.env.APP_URL);
  const baseHost = extractHost(process.env.BASE_URL);
  const trustProxyHeaders = process.env.TRUST_PROXY_HEADERS === "true";

  if (
    forwardedHost &&
    (trustProxyHeaders ||
      forwardedHost === appHost ||
      forwardedHost === baseHost)
  ) {
    allowedHosts.add(forwardedHost);
  }
  if (host) allowedHosts.add(host);
  if (urlHost) allowedHosts.add(urlHost);
  if (appHost) allowedHosts.add(appHost);
  if (baseHost) allowedHosts.add(baseHost);

  const origin = request.headers.get("origin")?.trim() || null;
  if (origin) {
    const originHost = extractHost(origin);
    return Boolean(originHost && allowedHosts.has(originHost));
  }

  const secFetchSite =
    request.headers.get("sec-fetch-site")?.trim().toLowerCase() || null;
  if (secFetchSite === "cross-site") {
    return false;
  }

  const referer = request.headers.get("referer")?.trim() || null;
  if (referer) {
    const refererHost = extractHost(referer);
    return Boolean(refererHost && allowedHosts.has(refererHost));
  }

  if (secFetchSite === "same-origin") {
    return true;
  }

  return false;
}

export function isPublicRegistrationOpen(
  hasRegisteredUsers: boolean,
  envOverride?: string
): boolean {
  const raw =
    envOverride !== undefined
      ? envOverride
      : process.env.ALLOW_PUBLIC_REGISTRATION;

  if (!raw || raw.trim() === "") {
    return true;
  }

  const normalized = raw.trim().toLowerCase();
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return !hasRegisteredUsers;
  }

  return true;
}

/**
 * Channel visibility policy:
 * - `open` and `closed` channels are readable by guests and all users.
 * - `private` channels are readable ONLY by their owner or a verified collaborator.
 */
export function canViewChannel(
  channel: { visibility: string; ownerId: string; isCollaborator?: boolean },
  viewerId: string | null
): boolean {
  if (channel.visibility !== "private") {
    return true;
  }
  if (viewerId === null) {
    return false;
  }
  return channel.ownerId === viewerId || channel.isCollaborator === true;
}

export function canEditOwnedResource(
  ownerId: string,
  actor: { id: string; role: string }
): boolean {
  return actor.id === ownerId || actor.role === "admin";
}

/**
 * Strict ownership check used for Pass 18 block and channel mutation endpoints:
 * ONLY the actual owner/author may edit or delete a block or channel (external
 * Are.na users' blocks and mirrored channels are strictly read-only even for admins).
 */
export function canMutateOwnedResource(
  ownerId: string,
  actor: { id: string }
): boolean {
  return actor.id === ownerId;
}

export function canConnectToChannel(
  channel: {
    visibility: string;
    ownerId: string;
    arenaChannelId?: number | null;
    isCollaborator?: boolean;
    canAddBlocks?: boolean;
  },
  actor: { id: string; role: string }
): boolean {
  if (actor.id === channel.ownerId) {
    return true;
  }
  if (channel.canAddBlocks === true) {
    return true;
  }
  // External mirrored Are.na channels owned by remote users are read-only locally
  // unless the actor is a verified collaborator with block-addition rights.
  if (channel.arenaChannelId) {
    return false;
  }
  if (actor.role === "admin") {
    return true;
  }
  return channel.visibility === "open";
}

export interface BlockCapabilityFlags {
  ownership: "mine" | "external_arena" | "other_local_user";
  canEdit: boolean;
  canDelete: boolean;
  canShield: boolean;
  canPushToArena: boolean;
}

export function computeBlockOwnershipAndCapabilities(params: {
  authorId: string;
  origin: "local" | "arena_bridged";
  arenaBlockId?: number | null;
  blockType: string;
  viewerId: string | null;
}): BlockCapabilityFlags {
  const isMine = Boolean(params.viewerId && params.authorId === params.viewerId);
  const ownership: BlockCapabilityFlags["ownership"] = isMine
    ? "mine"
    : params.origin === "arena_bridged" || Boolean(params.arenaBlockId)
      ? "external_arena"
      : "other_local_user";

  const isMutableBlock = isMine && params.blockType !== "Channel";

  return {
    ownership,
    canEdit: isMine,
    canDelete: isMine,
    canShield: isMutableBlock,
    canPushToArena: isMutableBlock,
  };
}

