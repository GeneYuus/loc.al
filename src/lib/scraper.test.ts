import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SsrfBlockedError,
  assertSafePublicUrl,
  isBlockedIp,
  sanitizeEmbedHtml,
  ssrfSafeFetch,
  type DnsLookupFn,
} from "./scraper";

describe("SSRF-safe URL scraper IP & DNS protections", () => {
  const blockedIps = [
    "127.0.0.1",
    "127.255.255.254",
    "169.254.169.254",
    "10.0.0.1",
    "10.255.255.255",
    "172.16.0.1",
    "172.31.255.254",
    "192.168.1.1",
    "192.168.0.1",
    "0.0.0.0",
    "::1",
    "::",
    "fc00::1",
    "fd12:3456:789a::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:10.0.0.1",
    "::ffff:192.168.1.1",
  ];

  for (const ip of blockedIps) {
    it(`blocks private/loopback/link-local IP literal: ${ip}`, async () => {
      assert.equal(isBlockedIp(ip), true);
      const formattedHost = ip.includes(":") ? `[${ip}]` : ip;
      await assert.rejects(
        () => assertSafePublicUrl(`http://${formattedHost}/secret`),
        SsrfBlockedError
      );
    });
  }

  it("blocks localhost and internal hostnames", async () => {
    for (const url of [
      "http://localhost:3080/api/health",
      "http://sub.localhost/test",
      "http://metadata.internal/latest",
      "file:///etc/passwd",
      "ftp://1.1.1.1/file",
      "http://user:pass@example.com/",
    ]) {
      await assert.rejects(() => assertSafePublicUrl(url), SsrfBlockedError);
    }
  });

  it("blocks public hostnames that resolve via DNS to private IPs", async () => {
    const maliciousLookup: DnsLookupFn = async () => [
      { address: "169.254.169.254", family: 4 },
    ];
    await assert.rejects(
      () => assertSafePublicUrl("https://evil.example.com/", maliciousLookup),
      SsrfBlockedError
    );

    const mixedLookup: DnsLookupFn = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ];
    await assert.rejects(
      () => assertSafePublicUrl("https://rebind.example.com/", mixedLookup),
      SsrfBlockedError
    );
  });

  it("allows genuinely public IPv4 and IPv6 addresses", async () => {
    assert.equal(isBlockedIp("93.184.216.34"), false);
    assert.equal(isBlockedIp("2606:2800:220:1:248:1893:25c8:1946"), false);

    const publicLookup: DnsLookupFn = async () => [
      { address: "93.184.216.34", family: 4 },
    ];
    const result = await assertSafePublicUrl(
      "https://example.com/article",
      publicLookup
    );
    assert.equal(result.url.hostname, "example.com");
    assert.deepEqual(result.addresses, ["93.184.216.34"]);
  });

  it("blocks HTTP redirects pointing to loopback or cloud metadata IPs", async () => {
    const publicLookup: DnsLookupFn = async () => [
      { address: "93.184.216.34", family: 4 },
    ];

    const redirectToLoopback: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { Location: "http://127.0.0.1:5432/" },
      });

    await assert.rejects(
      () =>
        ssrfSafeFetch("https://example.com/start", {
          lookupFn: publicLookup,
          fetchImpl: redirectToLoopback,
        }),
      SsrfBlockedError
    );

    const redirectToMetadata: typeof fetch = async () =>
      new Response(null, {
        status: 301,
        headers: {
          Location: "http://169.254.169.254/latest/meta-data/",
        },
      });

    await assert.rejects(
      () =>
        ssrfSafeFetch("https://example.com/meta", {
          lookupFn: publicLookup,
          fetchImpl: redirectToMetadata,
        }),
      SsrfBlockedError
    );
  });

  it("sanitizes oEmbed HTML strictly to allowlisted media hosts", () => {
    const ytHtml = sanitizeEmbedHtml(
      '<script>alert(1)</script><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" onclick="evil()" title="Demo"></iframe>'
    );
    assert.ok(ytHtml);
    assert.ok(ytHtml.includes('src="https://www.youtube.com/embed/dQw4w9WgXcQ"'));
    assert.equal(ytHtml.includes("<script"), false);
    assert.equal(ytHtml.includes("onclick"), false);

    const untrusted = sanitizeEmbedHtml(
      '<iframe src="https://evil.example.com/embed/123"></iframe>'
    );
    assert.equal(untrusted, null);
  });
});
