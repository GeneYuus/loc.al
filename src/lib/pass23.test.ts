import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { POST as postLogin } from "@/app/api/auth/login/route";
import { POST as postRegister } from "@/app/api/auth/register/route";
import { POST as postSyncResolve } from "@/app/api/sync/resolve/route";
import { POST as postSyncTrigger } from "@/app/api/sync/trigger/route";
import { isAllowedCookieOrigin } from "@/lib/auth-policy";
import {
  AUTH_WINDOW_MS,
  checkLoginRateLimit,
  clearLoginRateLimit,
  LOGIN_MAX_FAILURES,
  recordLoginFailure,
  REGISTER_MAX_ATTEMPTS,
  resetAuthRateLimiterForTests,
  SlidingWindowAuthRateLimiter,
} from "@/lib/auth-ratelimit";
import { verifyLocalApiKey } from "@/lib/local-api-auth";
import {
  buildMediaResponseHeaders,
  evaluateMediaAccessPolicy,
} from "@/lib/media-access";

const REPO_ROOT = process.cwd();

function collectApiRouteFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectApiRouteFiles(full));
    } else if (entry.name === "route.ts") {
      results.push(full);
    }
  }
  return results;
}

describe("Pass 23 — CSRF Origin Enforcement & Strict Sync Route Ownership", () => {
  it("rejects cross-origin and headerless cookie requests on POST /api/sync/trigger and POST /api/sync/resolve with 403", async () => {
    const crossOriginTrigger = new NextRequest(
      "https://ais-dev.example.run.app/api/sync/trigger",
      {
        method: "POST",
        headers: {
          host: "ais-dev.example.run.app",
          origin: "https://attacker.example.com",
          cookie: "loc_al_session=fake-session-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ direction: "bidirectional" }),
      }
    );
    const triggerRes = await postSyncTrigger(crossOriginTrigger);
    assert.equal(triggerRes.status, 403);
    const triggerJson = (await triggerRes.json()) as { error?: string };
    assert.match(triggerJson.error ?? "", /Cross-origin cookie mutation blocked/i);

    const crossOriginResolve = new NextRequest(
      "https://ais-dev.example.run.app/api/sync/resolve",
      {
        method: "POST",
        headers: {
          host: "ais-dev.example.run.app",
          origin: "https://attacker.example.com",
          cookie: "loc_al_session=fake-session-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "accept_remote",
          blockId: "123e4567-e89b-12d3-a456-426614174000",
        }),
      }
    );
    const resolveRes = await postSyncResolve(crossOriginResolve);
    assert.equal(resolveRes.status, 403);
    const resolveJson = (await resolveRes.json()) as { error?: string };
    assert.match(resolveJson.error ?? "", /Cross-origin cookie mutation blocked/i);

    // Headerless cookie mutation (no Origin, Sec-Fetch-Site, or Referer) must also return 403
    const headerlessResolve = new NextRequest(
      "http://100.78.162.22:3080/api/sync/resolve",
      {
        method: "POST",
        headers: {
          host: "100.78.162.22:3080",
          cookie: "loc_al_session=fake-session-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "keep_local",
          blockId: "123e4567-e89b-12d3-a456-426614174000",
        }),
      }
    );
    const headerlessRes = await postSyncResolve(headerlessResolve);
    assert.equal(headerlessRes.status, 403);
  });

  it("ensures 100% of mutation API routes call requireWriteActor or isAllowedCookieOrigin and sync/resolve uses canMutateOwnedResource", () => {
    const apiDir = path.join(REPO_ROOT, "src/app/api");
    const routeFiles = collectApiRouteFiles(apiDir);
    const unprotected: string[] = [];

    for (const file of routeFiles) {
      const src = fs.readFileSync(file, "utf8");
      const hasMutation = /export\s+async\s+function\s+(POST|PATCH|PUT|DELETE)\b/.test(
        src
      );
      if (!hasMutation) continue;
      if (!src.includes("requireWriteActor") && !src.includes("isAllowedCookieOrigin")) {
        unprotected.push(path.relative(REPO_ROOT, file));
      }
    }

    assert.deepEqual(unprotected, []);

    const resolveSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/app/api/sync/resolve/route.ts"),
      "utf8"
    );
    assert.match(resolveSrc, /canMutateOwnedResource/);
    assert.doesNotMatch(resolveSrc, /canEditOwnedResource/);
  });

  it("fails closed in isAllowedCookieOrigin when Origin, Sec-Fetch-Site, and Referer are all absent and rejects spoofed X-Forwarded-Host", () => {
    const prevTrust = process.env.TRUST_PROXY_HEADERS;
    const prevBase = process.env.BASE_URL;
    const prevApp = process.env.APP_URL;

    try {
      delete process.env.TRUST_PROXY_HEADERS;
      process.env.BASE_URL = "http://100.78.162.22:3080";
      delete process.env.APP_URL;

      // All three headers omitted -> fail closed
      assert.equal(
        isAllowedCookieOrigin({
          url: "http://100.78.162.22:3080/api/channels",
          headers: new Headers({
            host: "100.78.162.22:3080",
          }),
        }),
        false
      );

      // Spoofed X-Forwarded-Host must NOT be trusted when TRUST_PROXY_HEADERS !== "true"
      assert.equal(
        isAllowedCookieOrigin({
          url: "http://100.78.162.22:3080/api/channels",
          headers: new Headers({
            host: "100.78.162.22:3080",
            "x-forwarded-host": "evil.attacker.test",
            origin: "https://evil.attacker.test",
          }),
        }),
        false
      );

      // Valid same-origin Origin header -> allowed
      assert.equal(
        isAllowedCookieOrigin({
          url: "http://100.78.162.22:3080/api/channels",
          headers: new Headers({
            host: "100.78.162.22:3080",
            origin: "http://100.78.162.22:3080",
          }),
        }),
        true
      );

      // Valid Sec-Fetch-Site: same-origin without Origin -> allowed
      assert.equal(
        isAllowedCookieOrigin({
          url: "http://100.78.162.22:3080/api/channels",
          headers: new Headers({
            host: "100.78.162.22:3080",
            "sec-fetch-site": "same-origin",
          }),
        }),
        true
      );

      // Valid same-host Referer without Origin -> allowed
      assert.equal(
        isAllowedCookieOrigin({
          url: "http://100.78.162.22:3080/api/channels",
          headers: new Headers({
            host: "100.78.162.22:3080",
            referer: "http://100.78.162.22:3080/settings",
          }),
        }),
        true
      );

      // When TRUST_PROXY_HEADERS=true, reverse proxy X-Forwarded-Host is honored
      process.env.TRUST_PROXY_HEADERS = "true";
      assert.equal(
        isAllowedCookieOrigin({
          url: "http://127.0.0.1:3080/api/channels",
          headers: new Headers({
            host: "127.0.0.1:3080",
            "x-forwarded-host": "vault.tailnet.ts.net",
            origin: "https://vault.tailnet.ts.net",
          }),
        }),
        true
      );
    } finally {
      if (prevTrust === undefined) delete process.env.TRUST_PROXY_HEADERS;
      else process.env.TRUST_PROXY_HEADERS = prevTrust;
      if (prevBase === undefined) delete process.env.BASE_URL;
      else process.env.BASE_URL = prevBase;
      if (prevApp === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevApp;
    }
  });
});

describe("Pass 23 — Fail-Closed API Key Verification & Secret Hygiene", () => {
  it("fails closed on empty configured keys and rejects change_me_ placeholders in production", () => {
    assert.equal(verifyLocalApiKey("", ""), false);
    assert.equal(verifyLocalApiKey("anything", ""), false);
    assert.equal(verifyLocalApiKey("anything", "   "), false);
    assert.equal(verifyLocalApiKey(null, undefined), false);
    assert.equal(verifyLocalApiKey("real-strong-secret-key", "real-strong-secret-key"), true);

    const envRecord = process.env as Record<string, string | undefined>;
    const prevNodeEnv = envRecord.NODE_ENV;
    try {
      envRecord.NODE_ENV = "production";
      assert.equal(
        verifyLocalApiKey("change_me_clipper_key", "change_me_clipper_key"),
        false
      );
      assert.equal(
        verifyLocalApiKey("change_me_other_secret", "change_me_other_secret"),
        false
      );
      assert.equal(
        verifyLocalApiKey("a9f4c1209b88e23f7a11c3", "a9f4c1209b88e23f7a11c3"),
        true
      );
    } finally {
      if (prevNodeEnv === undefined) delete envRecord.NODE_ENV;
      else envRecord.NODE_ENV = prevNodeEnv;
    }
  });

  it("includes non-fatal startup secret hygiene warnings in docker/entrypoint.sh and global headers in next.config.ts", () => {
    const entrypoint = fs.readFileSync(
      path.join(REPO_ROOT, "docker/entrypoint.sh"),
      "utf8"
    );
    assert.match(entrypoint, /SESSION_ENCRYPTION_KEY/);
    assert.match(entrypoint, /change_me_/);
    assert.match(entrypoint, /SECURITY WARNING/);

    const nextConfigSrc = fs.readFileSync(
      path.join(REPO_ROOT, "next.config.ts"),
      "utf8"
    );
    assert.match(nextConfigSrc, /async\s+headers\(\)/);
    assert.match(nextConfigSrc, /X-Content-Type-Options/);
    assert.match(nextConfigSrc, /strict-origin-when-cross-origin/);
    assert.match(nextConfigSrc, /Permissions-Policy/);
    assert.match(nextConfigSrc, /X-DNS-Prefetch-Control/);
    assert.match(nextConfigSrc, /frame-ancestors 'self'/);
    assert.match(nextConfigSrc, /ALLOW_IFRAME_EMBED/);
  });
});

describe("Pass 23 — Auth Rate Limiter (Sliding Window)", () => {
  it("enforces 429 + Retry-After after 10 login failures and resets cleanly on success", async () => {
    const limiter = new SlidingWindowAuthRateLimiter({ redisUrl: null });
    const startMs = 1_700_000_000_000;
    const key = "login:100.78.162.22:luke";

    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      const pre = await limiter.check(key, LOGIN_MAX_FAILURES, startMs + i * 1000);
      assert.equal(pre.allowed, true);
      await limiter.record(key, LOGIN_MAX_FAILURES, startMs + i * 1000);
    }

    // 11th attempt within 15 minutes must be blocked with positive Retry-After
    const blocked = await limiter.check(key, LOGIN_MAX_FAILURES, startMs + 20_000);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
    assert.ok(blocked.retryAfterSeconds > 0);

    // Different username is unaffected
    const otherUser = await limiter.check(
      "login:100.78.162.22:other",
      LOGIN_MAX_FAILURES,
      startMs + 20_000
    );
    assert.equal(otherUser.allowed, true);

    // Clearing on successful login resets the counter immediately
    await limiter.clear(key);
    const afterReset = await limiter.check(key, LOGIN_MAX_FAILURES, startMs + 25_000);
    assert.equal(afterReset.allowed, true);
    assert.equal(afterReset.remaining, LOGIN_MAX_FAILURES);

    // Window expiration allows attempts again after 15 minutes
    for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
      await limiter.record(key, LOGIN_MAX_FAILURES, startMs + i * 1000);
    }
    const afterExpiry = await limiter.check(
      key,
      LOGIN_MAX_FAILURES,
      startMs + AUTH_WINDOW_MS + 50_000
    );
    assert.equal(afterExpiry.allowed, true);
  });

  it("returns HTTP 429 with Retry-After from /api/auth/login and /api/auth/register when thresholds are exceeded", async () => {
    resetAuthRateLimiterForTests();
    try {
      const ip = "10.99.88.77";
      const username = "ratelimit_tester";

      for (let i = 0; i < LOGIN_MAX_FAILURES; i += 1) {
        await recordLoginFailure(ip, username);
      }

      const preCheck = await checkLoginRateLimit(ip, username);
      assert.equal(preCheck.allowed, false);

      const loginReq = new NextRequest("http://100.78.162.22:3080/api/auth/login", {
        method: "POST",
        headers: {
          host: "100.78.162.22:3080",
          origin: "http://100.78.162.22:3080",
          "x-real-ip": ip,
          "content-type": "application/json",
        },
        body: JSON.stringify({ username, password: "wrong-password" }),
      });
      const loginRes = await postLogin(loginReq);
      assert.equal(loginRes.status, 429);
      const loginRetryAfter = Number(loginRes.headers.get("retry-after"));
      assert.ok(Number.isFinite(loginRetryAfter) && loginRetryAfter > 0);

      await clearLoginRateLimit(ip, username);
      const clearedCheck = await checkLoginRateLimit(ip, username);
      assert.equal(clearedCheck.allowed, true);

      // Register rate limit: 5 attempts allowed, 6th returns 429 + Retry-After
      const regIp = "10.99.88.78";
      for (let i = 0; i < REGISTER_MAX_ATTEMPTS; i += 1) {
        const regReq = new NextRequest("http://100.78.162.22:3080/api/auth/register", {
          method: "POST",
          headers: {
            host: "100.78.162.22:3080",
            origin: "http://100.78.162.22:3080",
            "x-real-ip": regIp,
            "content-type": "application/json",
          },
          // Invalid username triggers fast 400 without requiring Postgres, while consuming rate limit slot
          body: JSON.stringify({ username: "api", password: "short" }),
        });
        const res = await postRegister(regReq);
        assert.equal(res.status, 400);
      }

      const sixthRegReq = new NextRequest(
        "http://100.78.162.22:3080/api/auth/register",
        {
          method: "POST",
          headers: {
            host: "100.78.162.22:3080",
            origin: "http://100.78.162.22:3080",
            "x-real-ip": regIp,
            "content-type": "application/json",
          },
          body: JSON.stringify({ username: "validuser", password: "strongpassword123" }),
        }
      );
      const sixthRes = await postRegister(sixthRegReq);
      assert.equal(sixthRes.status, 429);
      const regRetryAfter = Number(sixthRes.headers.get("retry-after"));
      assert.ok(Number.isFinite(regRetryAfter) && regRetryAfter > 0);
    } finally {
      resetAuthRateLimiterForTests();
    }
  });
});

describe("Pass 23 — Private-Channel Media Isolation & Sandbox Headers", () => {
  it("blocks unauthenticated and non-owner viewers on private-only media and emits Cache-Control: private for authorized owners", () => {
    const privateOnlyRefs = [
      {
        blockAuthorId: "user-alice",
        channelVisibility: "private" as const,
        channelOwnerId: "user-alice",
      },
    ];

    // Unauthenticated guest -> blocked (route returns 404)
    assert.deepEqual(evaluateMediaAccessPolicy(privateOnlyRefs, null), {
      allowed: false,
      isPrivateOnly: true,
    });

    // Different authenticated user -> blocked (route returns 404)
    assert.deepEqual(evaluateMediaAccessPolicy(privateOnlyRefs, "user-bob"), {
      allowed: false,
      isPrivateOnly: true,
    });

    // Private channel owner -> allowed with private cache control
    const ownerDecision = evaluateMediaAccessPolicy(privateOnlyRefs, "user-alice");
    assert.deepEqual(ownerDecision, {
      allowed: true,
      isPrivateOnly: true,
    });

    const privateHeaders = buildMediaResponseHeaders({
      contentType: "image/png",
      etag: '"sha256-abc-123"',
      ext: ".png",
      isPrivateOnly: ownerDecision.isPrivateOnly,
    });
    assert.equal(
      privateHeaders["Cache-Control"],
      "private, max-age=31536000, immutable"
    );
    assert.equal(privateHeaders["Content-Disposition"], "inline");
    assert.equal(privateHeaders["X-Content-Type-Options"], "nosniff");

    // Block author allowed even if connected only into another user's private channel
    const authorRefs = [
      {
        blockAuthorId: "user-author",
        channelVisibility: "private" as const,
        channelOwnerId: "user-collector",
      },
    ];
    assert.equal(evaluateMediaAccessPolicy(authorRefs, "user-author").allowed, true);
    assert.equal(evaluateMediaAccessPolicy(authorRefs, "user-collector").allowed, true);
    assert.equal(evaluateMediaAccessPolicy(authorRefs, "user-stranger").allowed, false);

    // Media also linked to an open or closed channel stays publicly streamable
    const mixedRefs = [
      {
        blockAuthorId: "user-alice",
        channelVisibility: "private" as const,
        channelOwnerId: "user-alice",
      },
      {
        blockAuthorId: "user-alice",
        channelVisibility: "closed" as const,
        channelOwnerId: "user-alice",
      },
    ];
    const mixedDecision = evaluateMediaAccessPolicy(mixedRefs, null);
    assert.deepEqual(mixedDecision, {
      allowed: true,
      isPrivateOnly: false,
    });
    const publicHeaders = buildMediaResponseHeaders({
      contentType: "image/png",
      etag: '"sha256-abc-123"',
      ext: ".png",
      isPrivateOnly: mixedDecision.isPrivateOnly,
    });
    assert.equal(
      publicHeaders["Cache-Control"],
      "public, max-age=31536000, immutable"
    );

    // HTML & SVG attachments receive strict sandbox CSP headers
    const htmlHeaders = buildMediaResponseHeaders({
      contentType: "text/html; charset=utf-8",
      etag: '"html-1"',
      ext: ".html",
      isPrivateOnly: false,
    });
    assert.equal(
      htmlHeaders["Content-Security-Policy"],
      "default-src 'none'; sandbox"
    );
    assert.equal(htmlHeaders["Content-Disposition"], "inline");

    const svgHeaders = buildMediaResponseHeaders({
      contentType: "image/svg+xml",
      etag: '"svg-1"',
      ext: ".svg",
      isPrivateOnly: true,
    });
    assert.equal(
      svgHeaders["Content-Security-Policy"],
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox"
    );
    assert.equal(
      svgHeaders["Cache-Control"],
      "private, max-age=31536000, immutable"
    );
  });
});
