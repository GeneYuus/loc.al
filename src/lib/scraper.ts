import dns from "node:dns/promises";
import net from "node:net";
import * as cheerio from "cheerio";
import { storeMediaBuffer } from "@/lib/storage";

export class SsrfBlockedError extends Error {
  readonly code = "SSRF_BLOCKED";
  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

export interface DnsAddressRecord {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsAddressRecord[]>;

export interface ScrapedUrlResult {
  blockType: "Link" | "Media";
  finalUrl: string;
  title: string | null;
  description: string | null;
  excerptMd: string | null;
  embedHtml: string | null;
  providerName: string | null;
  thumbnailSourceUrl: string | null;
  localFilePath: string | null;
  thumbFilePath: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  width: number | null;
  height: number | null;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 4 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 12 * 1024 * 1024;
const USER_AGENT = "loc.al/1.0 (+http://100.78.162.22:3080)";

const ALLOWED_EMBED_HOSTS = new Set([
  "www.youtube.com",
  "youtube.com",
  "www.youtube-nocookie.com",
  "player.vimeo.com",
  "w.soundcloud.com",
]);

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function isBlockedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;
  const [a, b] = octets;

  // 0.0.0.0/8 — "This" network / unspecified
  if (a === 0) return true;
  // 10.0.0.0/8 — RFC1918 private
  if (a === 10) return true;
  // 127.0.0.0/8 — Loopback
  if (a === 127) return true;
  // 169.254.0.0/16 — Link-local & cloud metadata (169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 — RFC1918 private
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 — RFC1918 private
  if (a === 192 && b === 168) return true;
  // 100.64.0.0/10 — Shared Address Space (CGNAT / Tailscale)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 192.0.0.0/24 — IETF Protocol Assignments
  if (a === 192 && b === 0 && octets[2] === 0) return true;
  // 198.18.0.0/15 — Benchmarking
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 — Multicast & 240.0.0.0/4 — Reserved / Broadcast
  if (a >= 224) return true;

  return false;
}

function expandIpv6(ip: string): number[] | null {
  // Strip zone index (e.g., fe80::1%eth0)
  const zoneIndex = ip.indexOf("%");
  const clean = (zoneIndex >= 0 ? ip.slice(0, zoneIndex) : ip).toLowerCase();

  // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1 or ::127.0.0.1)
  let normalized = clean;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const ipv4Tail = normalized.slice(lastColon + 1);
    const octets = parseIpv4Octets(ipv4Tail);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) return null;

  const left = doubleColonParts[0]
    ? doubleColonParts[0].split(":").filter(Boolean)
    : [];
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1]
      ? doubleColonParts[1].split(":").filter(Boolean)
      : [];

  let groups: string[];
  if (doubleColonParts.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return null;
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }

  const parsed: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    parsed.push(parseInt(g, 16));
  }
  return parsed.length === 8 ? parsed : null;
}

function isBlockedIpv6(ip: string): boolean {
  const groups = expandIpv6(ip);
  if (!groups) return true;

  // :: (unspecified)
  if (groups.every((g) => g === 0)) return true;

  // ::1 (loopback)
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    groups[6] === 0 &&
    groups[7] === 1
  ) {
    return true;
  }

  // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96 or NAT64 64:ff9b::/96
  const isIpv4Mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  const isIpv4Compatible =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0;
  const isNat64 =
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0;

  if (isIpv4Mapped || isIpv4Compatible || isNat64) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    const d = groups[7] & 0xff;
    return isBlockedIpv4(`${a}.${b}.${c}.${d}`);
  }

  // fc00::/7 — Unique Local Address (ULA)
  if ((groups[0] & 0xfe00) === 0xfc00) return true;

  // fe80::/10 — Link-local unicast
  if ((groups[0] & 0xffc0) === 0xfe80) return true;

  // fec0::/10 — Deprecated site-local
  if ((groups[0] & 0xffc0) === 0xfec0) return true;

  // ff00::/8 — Multicast
  if ((groups[0] & 0xff00) === 0xff00) return true;

  return false;
}

/**
 * Returns true if the given IPv4 or IPv6 address belongs to loopback,
 * RFC1918 private networks, link-local / cloud metadata, ULA, or reserved space.
 */
export function isBlockedIp(ip: string): boolean {
  const bare = ip.trim().replace(/^\[|\]$/g, "");
  const zoneIdx = bare.indexOf("%");
  const withoutZone = zoneIdx >= 0 ? bare.slice(0, zoneIdx) : bare;

  const ipVersion = net.isIP(withoutZone);
  if (ipVersion === 4) {
    return isBlockedIpv4(withoutZone);
  }
  if (ipVersion === 6) {
    return isBlockedIpv6(withoutZone);
  }
  return true;
}

const defaultDnsLookup: DnsLookupFn = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

/**
 * Validates that a URL uses http/https, has no embedded credentials,
 * is not a local hostname, and resolves strictly to public IP addresses.
 */
export async function assertSafePublicUrl(
  rawUrl: string,
  lookupFn: DnsLookupFn = defaultDnsLookup
): Promise<{ url: URL; addresses: string[] }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError("Invalid URL format.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfBlockedError(
      `Unsupported URL protocol "${parsed.protocol}". Only http: and https: are allowed.`
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError("URLs containing embedded credentials are not allowed.");
  }

  const rawHost = parsed.hostname.toLowerCase();
  const bareHost = rawHost.replace(/^\[|\]$/g, "");

  if (!bareHost) {
    throw new SsrfBlockedError("URL must include a hostname.");
  }

  if (
    bareHost === "localhost" ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost.endsWith(".internal") ||
    bareHost.endsWith(".home.arpa")
  ) {
    throw new SsrfBlockedError(`Blocked local hostname "${bareHost}".`);
  }

  // Direct IP literal (Node URL parser already normalizes decimal/hex IPv4 forms)
  if (net.isIP(bareHost) !== 0) {
    if (isBlockedIp(bareHost)) {
      throw new SsrfBlockedError(`Blocked private or non-routable IP "${bareHost}".`);
    }
    return { url: parsed, addresses: [bareHost] };
  }

  let resolved: DnsAddressRecord[];
  try {
    resolved = await lookupFn(bareHost);
  } catch {
    throw new SsrfBlockedError(`Unable to resolve hostname "${bareHost}".`);
  }

  if (!resolved || resolved.length === 0) {
    throw new SsrfBlockedError(`Hostname "${bareHost}" resolved to no IP addresses.`);
  }

  const addresses: string[] = [];
  for (const record of resolved) {
    if (isBlockedIp(record.address)) {
      throw new SsrfBlockedError(
        `Blocked hostname "${bareHost}" resolving to private or non-routable IP "${record.address}".`
      );
    }
    addresses.push(record.address);
  }

  return { url: parsed, addresses };
}

async function readResponseBufferWithLimit(
  response: Response,
  maxBytes: number
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Remote payload exceeds maximum allowed size (${maxBytes} bytes).`);
    }
  }

  if (!response.body) {
    return Buffer.alloc(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Remote payload exceeded maximum allowed size (${maxBytes} bytes).`);
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

export interface SsrfSafeFetchOptions {
  accept?: string;
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
  lookupFn?: DnsLookupFn;
  fetchImpl?: typeof fetch;
}

/**
 * Fetches an external HTTP/HTTPS URL while validating every redirect hop
 * against SSRF IP and hostname blocklists before issuing the request.
 */
export async function ssrfSafeFetch(
  rawUrl: string,
  options: SsrfSafeFetchOptions = {}
): Promise<{
  finalUrl: string;
  status: number;
  contentType: string;
  body: Buffer;
}> {
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const maxBytes = options.maxBytes ?? MAX_HTML_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const lookupFn = options.lookupFn ?? defaultDnsLookup;
  const fetchImpl = options.fetchImpl ?? fetch;

  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { url } = await assertSafePublicUrl(currentUrl, lookupFn);

    const response = await fetchImpl(url.toString(), {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: options.accept ?? "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`Redirect response (${response.status}) missing Location header.`);
      }
      if (hop === maxRedirects) {
        throw new SsrfBlockedError(`Exceeded maximum redirects (${maxRedirects}).`);
      }
      // Resolve relative redirects against the validated URL; next loop re-validates via assertSafePublicUrl
      currentUrl = new URL(location, url).toString();
      continue;
    }

    if (!response.ok) {
      throw new Error(`Remote server responded with HTTP ${response.status}.`);
    }

    const body = await readResponseBufferWithLimit(response, maxBytes);
    const contentType = response.headers.get("content-type") ?? "";

    return {
      finalUrl: url.toString(),
      status: response.status,
      contentType,
      body,
    };
  }

  throw new SsrfBlockedError("Exceeded maximum redirects.");
}

function isAllowedEmbedSrc(rawSrc: string): URL | null {
  try {
    const parsed = new URL(rawSrc);
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_EMBED_HOSTS.has(host)) return null;

    if (
      (host === "www.youtube.com" ||
        host === "youtube.com" ||
        host === "www.youtube-nocookie.com") &&
      !parsed.pathname.startsWith("/embed/")
    ) {
      return null;
    }

    if (host === "player.vimeo.com" && !parsed.pathname.startsWith("/video/")) {
      return null;
    }

    if (host === "w.soundcloud.com" && !parsed.pathname.startsWith("/player")) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Extracts only a strictly allowlisted iframe embed URL from oEmbed HTML
 * and returns a clean, minimal sandboxed iframe string (or null).
 */
export function sanitizeEmbedHtml(
  rawHtml: string | null | undefined,
  fallbackTitle = "Embedded media"
): string | null {
  if (!rawHtml) return null;
  const $ = cheerio.load(rawHtml);
  const iframe = $("iframe").first();
  if (!iframe.length) return null;

  const rawSrc = iframe.attr("src")?.trim();
  if (!rawSrc) return null;

  const safeSrc = isAllowedEmbedSrc(rawSrc);
  if (!safeSrc) return null;

  const title = (iframe.attr("title") || fallbackTitle).slice(0, 140);

  return `<iframe src="${escapeHtmlAttr(
    safeSrc.toString()
  )}" title="${escapeHtmlAttr(
    title
  )}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen referrerpolicy="no-referrer" loading="lazy"></iframe>`;
}

function extractYouTubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === "youtu.be") {
    const seg = url.pathname.split("/").filter(Boolean)[0];
    return seg && /^[a-zA-Z0-9_-]{11}$/.test(seg) ? seg : null;
  }
  if (
    host === "www.youtube.com" ||
    host === "youtube.com" ||
    host === "m.youtube.com"
  ) {
    if (url.pathname === "/watch") {
      const v = url.searchParams.get("v");
      return v && /^[a-zA-Z0-9_-]{11}$/.test(v) ? v : null;
    }
    const shortsOrEmbed = url.pathname.match(/^\/(?:embed|shorts)\/([a-zA-Z0-9_-]{11})/);
    if (shortsOrEmbed) return shortsOrEmbed[1];
  }
  return null;
}

function extractVimeoVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === "vimeo.com" || host === "www.vimeo.com") {
    const match = url.pathname.match(/^\/(\d{4,15})(?:\/|$)/);
    return match ? match[1] : null;
  }
  if (host === "player.vimeo.com") {
    const match = url.pathname.match(/^\/video\/(\d{4,15})(?:\/|$)/);
    return match ? match[1] : null;
  }
  return null;
}

function isSoundCloudUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return (
    (host === "soundcloud.com" ||
      host === "www.soundcloud.com" ||
      host === "m.soundcloud.com") &&
    url.pathname.split("/").filter(Boolean).length >= 2
  );
}

interface OEmbedDetection {
  providerName: "YouTube" | "Vimeo" | "SoundCloud";
  oembedEndpoint: string;
  fallbackEmbedUrl: string | null;
}

function detectMediaProvider(url: URL): OEmbedDetection | null {
  const ytId = extractYouTubeVideoId(url);
  if (ytId) {
    return {
      providerName: "YouTube",
      oembedEndpoint: `https://www.youtube.com/oembed?url=${encodeURIComponent(
        url.toString()
      )}&format=json`,
      fallbackEmbedUrl: `https://www.youtube-nocookie.com/embed/${ytId}`,
    };
  }

  const vimeoId = extractVimeoVideoId(url);
  if (vimeoId) {
    return {
      providerName: "Vimeo",
      oembedEndpoint: `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(
        url.toString()
      )}`,
      fallbackEmbedUrl: `https://player.vimeo.com/video/${vimeoId}`,
    };
  }

  if (isSoundCloudUrl(url)) {
    return {
      providerName: "SoundCloud",
      oembedEndpoint: `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(
        url.toString()
      )}`,
      fallbackEmbedUrl: `https://w.soundcloud.com/player/?url=${encodeURIComponent(
        url.toString()
      )}&visual=true`,
    };
  }

  return null;
}

function cleanText(text: string | null | undefined): string | null {
  if (!text) return null;
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length > 0 ? normalized : null;
}

/**
 * Extracts a clean readable article excerpt modeled on Are.na's
 * metascraper-readerable / metascraper-fulltext strategy.
 */
export function extractReadableExcerpt($: cheerio.CheerioAPI): string | null {
  const clone = cheerio.load($.html());
  clone(
    "script, style, noscript, iframe, svg, nav, footer, header, aside, form, button, [aria-hidden='true']"
  ).remove();

  const root =
    clone("article").first().length > 0
      ? clone("article").first()
      : clone("main").first().length > 0
        ? clone("main").first()
        : clone("body");

  const paragraphs: string[] = [];
  root.find("p, blockquote").each((_, el) => {
    const text = cleanText(clone(el).text());
    if (text && text.length >= 40) {
      paragraphs.push(text);
    }
  });

  if (paragraphs.length === 0) {
    const fallbackText = cleanText(root.text());
    if (!fallbackText || fallbackText.length < 40) return null;
    return fallbackText.slice(0, 1000);
  }

  const joined = paragraphs.slice(0, 6).join("\n\n");
  return joined.length > 1400 ? `${joined.slice(0, 1397).trimEnd()}…` : joined;
}

async function mirrorThumbnailUrl(
  thumbnailUrl: string | null,
  options: SsrfSafeFetchOptions
): Promise<{
  localFilePath: string | null;
  thumbFilePath: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  width: number | null;
  height: number | null;
}> {
  const empty = {
    localFilePath: null,
    thumbFilePath: null,
    mimeType: null,
    fileSizeBytes: null,
    width: null,
    height: null,
  };

  if (!thumbnailUrl) return empty;

  try {
    const fetched = await ssrfSafeFetch(thumbnailUrl, {
      ...options,
      accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5",
      maxBytes: MAX_THUMBNAIL_BYTES,
    });

    if (fetched.body.length === 0) return empty;

    const stored = await storeMediaBuffer(fetched.body, {
      originalFilename: new URL(fetched.finalUrl).pathname.split("/").pop(),
    });

    return {
      localFilePath: stored.localFilePath,
      thumbFilePath: stored.thumbFilePath,
      mimeType: stored.mimeType,
      fileSizeBytes: stored.fileSizeBytes,
      width: stored.width,
      height: stored.height,
    };
  } catch {
    return empty;
  }
}

/**
 * Scrapes an external URL safely:
 * - Enforces DNS + IP SSRF checks on initial request, redirects, oEmbed, and thumbnails
 * - Detects YouTube / Vimeo / SoundCloud oEmbed Media blocks with sanitized iframe HTML
 * - Extracts OpenGraph metadata and a readable article excerpt
 * - Mirrors preview thumbnails into MEDIA_ROOT via src/lib/storage.ts
 */
export async function scrapeUrl(
  rawUrl: string,
  options: SsrfSafeFetchOptions = {}
): Promise<ScrapedUrlResult> {
  const { url: validatedUrl } = await assertSafePublicUrl(
    rawUrl,
    options.lookupFn
  );

  // 1. Check supported oEmbed Media providers (YouTube, Vimeo, SoundCloud)
  const provider = detectMediaProvider(validatedUrl);
  if (provider) {
    let title: string | null = null;
    let description: string | null = null;
    let embedHtml: string | null = null;
    let thumbnailSourceUrl: string | null = null;

    try {
      const oembedRes = await ssrfSafeFetch(provider.oembedEndpoint, {
        ...options,
        accept: "application/json",
        maxBytes: 512 * 1024,
      });
      const data = JSON.parse(oembedRes.body.toString("utf8")) as {
        title?: string;
        author_name?: string;
        html?: string;
        thumbnail_url?: string;
      };
      title = cleanText(data.title);
      description = data.author_name
        ? `${provider.providerName} · ${data.author_name}`
        : provider.providerName;
      embedHtml = sanitizeEmbedHtml(data.html, title ?? provider.providerName);
      thumbnailSourceUrl = data.thumbnail_url ?? null;
    } catch {
      // Fall back to canonical allowlisted embed URL if oEmbed endpoint fails
    }

    if (!embedHtml && provider.fallbackEmbedUrl) {
      embedHtml = sanitizeEmbedHtml(
        `<iframe src="${escapeHtmlAttr(provider.fallbackEmbedUrl)}"></iframe>`,
        title ?? provider.providerName
      );
    }

    const mirrored = await mirrorThumbnailUrl(thumbnailSourceUrl, options);

    return {
      blockType: "Media",
      finalUrl: validatedUrl.toString(),
      title: title ?? `${provider.providerName} Media`,
      description,
      excerptMd: null,
      embedHtml,
      providerName: provider.providerName,
      thumbnailSourceUrl,
      ...mirrored,
    };
  }

  // 2. General URL fetch & OpenGraph + readable article extraction
  const fetched = await ssrfSafeFetch(validatedUrl.toString(), options);

  // Direct image URLs can be stored cleanly as mirrored Link previews
  if (fetched.contentType.toLowerCase().startsWith("image/")) {
    const mirrored = await mirrorThumbnailUrl(fetched.finalUrl, options);
    const filename =
      new URL(fetched.finalUrl).pathname.split("/").filter(Boolean).pop() ??
      new URL(fetched.finalUrl).hostname;

    return {
      blockType: "Link",
      finalUrl: fetched.finalUrl,
      title: decodeURIComponent(filename),
      description: new URL(fetched.finalUrl).hostname,
      excerptMd: null,
      embedHtml: null,
      providerName: null,
      thumbnailSourceUrl: fetched.finalUrl,
      ...mirrored,
    };
  }

  const html = fetched.body.toString("utf8");
  const $ = cheerio.load(html);

  const title =
    cleanText($('meta[property="og:title"]').attr("content")) ??
    cleanText($('meta[name="twitter:title"]').attr("content")) ??
    cleanText($("title").first().text()) ??
    new URL(fetched.finalUrl).hostname;

  const description =
    cleanText($('meta[property="og:description"]').attr("content")) ??
    cleanText($('meta[name="twitter:description"]').attr("content")) ??
    cleanText($('meta[name="description"]').attr("content"));

  const rawOgImage =
    $('meta[property="og:image:secure_url"]').attr("content")?.trim() ??
    $('meta[property="og:image"]').attr("content")?.trim() ??
    $('meta[name="twitter:image"]').attr("content")?.trim() ??
    null;

  let thumbnailSourceUrl: string | null = null;
  if (rawOgImage) {
    try {
      thumbnailSourceUrl = new URL(rawOgImage, fetched.finalUrl).toString();
    } catch {
      thumbnailSourceUrl = null;
    }
  }

  const excerptMd = extractReadableExcerpt($);
  const mirrored = await mirrorThumbnailUrl(thumbnailSourceUrl, options);

  return {
    blockType: "Link",
    finalUrl: fetched.finalUrl,
    title,
    description,
    excerptMd,
    embedHtml: null,
    providerName: cleanText($('meta[property="og:site_name"]').attr("content")),
    thumbnailSourceUrl,
    ...mirrored,
  };
}
