import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ARENA_OAUTH_NONCE_COOKIE,
  consumeArenaOAuthState,
  createArenaOAuthStart,
  renderArenaOAuthCallbackHtml,
} from "./arena-oauth";
import {
  buildSessionCookieOptions,
  canConnectToChannel,
  canEditOwnedResource,
  canViewChannel,
  isAllowedCookieOrigin,
  isPublicRegistrationOpen,
  LEGACY_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "./auth-policy";
import {
  decryptSecret,
  encryptSecret,
  generatePkcePair,
  hashPassword,
  sha256Base64Url,
  verifyPassword,
} from "./crypto";

describe("Pass 8 — Password hashing (scrypt) & AES-256-GCM secret encryption", () => {
  it("hashes and verifies passwords with unique random salts and rejects invalid inputs", async () => {
    const hashA = await hashPassword("correct-horse-battery-staple");
    const hashB = await hashPassword("correct-horse-battery-staple");

    assert.ok(hashA.startsWith("scrypt$"));
    assert.notEqual(hashA, hashB, "identical passwords must have unique salts");

    assert.equal(await verifyPassword("correct-horse-battery-staple", hashA), true);
    assert.equal(await verifyPassword("wrong-password", hashA), false);
    assert.equal(await verifyPassword("correct-horse-battery-staple", "malformed"), false);
    assert.equal(await verifyPassword("correct-horse-battery-staple", null), false);
  });

  it("roundtrips AES-256-GCM secrets with random IVs and fails closed on tamper or wrong key", () => {
    const keyA = "test-session-encryption-key-alpha-32-bytes";
    const keyB = "test-session-encryption-key-beta-32-bytes";
    const token = "arena_pat_live_9876543210abcdef";

    const enc1 = encryptSecret(token, keyA);
    const enc2 = encryptSecret(token, keyA);

    assert.ok(enc1.startsWith("v1:"));
    assert.notEqual(enc1, enc2, "each encryption must use a fresh random IV");
    assert.equal(decryptSecret(enc1, keyA), token);
    assert.equal(decryptSecret(enc2, keyA), token);

    // Wrong key must throw
    assert.throws(() => decryptSecret(enc1, keyB));

    // Tampered ciphertext must throw (flip first char to avoid trailing base64url padding bits)
    const parts = enc1.split(":");
    const flippedPayload =
      (parts[3].startsWith("A") ? "Z" : "A") + parts[3].slice(1);
    assert.throws(() =>
      decryptSecret([parts[0], parts[1], parts[2], flippedPayload].join(":"), keyA)
    );
  });
});

describe("Pass 8 — Are.na OAuth 2.0 PKCE & single-use browser-bound state", () => {
  it("generates RFC 7636 S256 PKCE verifier/challenge pairs", () => {
    const pkce = generatePkcePair();
    assert.equal(pkce.codeChallengeMethod, "S256");
    assert.ok(pkce.codeVerifier.length >= 43 && pkce.codeVerifier.length <= 128);
    assert.match(pkce.codeVerifier, /^[A-Za-z0-9_-]+$/);
    assert.equal(pkce.codeChallenge, sha256Base64Url(pkce.codeVerifier));
  });

  it("consumes single-use state with valid nonce cookie and blocks replays or mismatched nonces", () => {
    const started = createArenaOAuthStart({
      userId: "user-123",
      mode: "popup",
      redirectUri: "http://100.78.162.22:3080/api/auth/arena/callback",
      clientId: "test-arena-client-id",
    });

    const parsedUrl = new URL(started.authorizeUrl);
    assert.equal(parsedUrl.origin, "https://www.are.na");
    assert.equal(parsedUrl.pathname, "/oauth/authorize");
    assert.equal(parsedUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(parsedUrl.searchParams.get("state"), started.state);
    assert.equal(
      parsedUrl.searchParams.get("redirect_uri"),
      "http://100.78.162.22:3080/api/auth/arena/callback"
    );

    // Wrong nonce must fail and consume state
    const badStart = createArenaOAuthStart({
      userId: "user-999",
      mode: "popup",
      redirectUri: "http://100.78.162.22:3080/api/auth/arena/callback",
      clientId: "test-arena-client-id",
    });
    assert.equal(consumeArenaOAuthState(badStart.state, "wrong-nonce"), null);
    assert.equal(consumeArenaOAuthState(badStart.state, badStart.nonce), null);

    // Valid consume works once, replay fails
    const consumed = consumeArenaOAuthState(started.state, started.nonce);
    assert.ok(consumed);
    assert.equal(consumed.userId, "user-123");
    assert.equal(consumed.codeVerifier, started.codeVerifier);
    assert.equal(consumeArenaOAuthState(started.state, started.nonce), null);
  });

  it("renders same-origin postMessage callback HTML with escaped script payloads", () => {
    const html = renderArenaOAuthCallbackHtml({
      ok: false,
      error: '</script><script>alert("xss")</script>',
      mode: "popup",
    });
    assert.ok(html.includes("window.opener.postMessage(payload, window.location.origin)"));
    assert.ok(!html.includes('</script><script>alert("xss")'));
  });
});

describe("Pass 8 — Guest-first channel visibility, ownership, registration & cookies", () => {
  it("enforces guest-first visibility (open/closed visible to guests, private owner-only)", () => {
    const openCh = { visibility: "open", ownerId: "owner-1" };
    const closedCh = { visibility: "closed", ownerId: "owner-1" };
    const privateCh = { visibility: "private", ownerId: "owner-1" };

    // Unauthenticated guest
    assert.equal(canViewChannel(openCh, null), true);
    assert.equal(canViewChannel(closedCh, null), true);
    assert.equal(canViewChannel(privateCh, null), false);

    // Another authenticated user
    assert.equal(canViewChannel(openCh, "user-2"), true);
    assert.equal(canViewChannel(closedCh, "user-2"), true);
    assert.equal(canViewChannel(privateCh, "user-2"), false);

    // Owner
    assert.equal(canViewChannel(privateCh, "owner-1"), true);

    // Ownership & channel connect permissions
    assert.equal(canEditOwnedResource("owner-1", { id: "owner-1", role: "member" }), true);
    assert.equal(canEditOwnedResource("owner-1", { id: "user-2", role: "member" }), false);
    assert.equal(canEditOwnedResource("owner-1", { id: "admin-1", role: "admin" }), true);

    assert.equal(canConnectToChannel(openCh, { id: "user-2", role: "member" }), true);
    assert.equal(canConnectToChannel(closedCh, { id: "user-2", role: "member" }), false);
    assert.equal(canConnectToChannel(closedCh, { id: "owner-1", role: "member" }), true);
  });

  it("supports open registration by default and first-admin bootstrap when disabled", () => {
    assert.equal(isPublicRegistrationOpen(false, "true"), true);
    assert.equal(isPublicRegistrationOpen(true, "true"), true);
    assert.equal(isPublicRegistrationOpen(true, ""), true);

    // When ALLOW_PUBLIC_REGISTRATION=false, first user can still bootstrap admin, second is blocked
    assert.equal(isPublicRegistrationOpen(false, "false"), true);
    assert.equal(isPublicRegistrationOpen(true, "false"), false);
  });

  it("issues protocol-aware cookies (HTTPS -> SameSite=None; Secure, HTTP Tailscale -> SameSite=Lax)", () => {
    assert.equal(SESSION_COOKIE_NAME, "loc_al_session");
    assert.equal(LEGACY_SESSION_COOKIE_NAME, "localna_session");
    assert.equal(ARENA_OAUTH_NONCE_COOKIE, "loc_al_arena_oauth_nonce");

    const httpsOpts = buildSessionCookieOptions({
      url: "https://ais-dev-example.run.app/api/auth/login",
      headers: new Headers({ "x-forwarded-proto": "https" }),
    });
    assert.equal(httpsOpts.httpOnly, true);
    assert.equal(httpsOpts.secure, true);
    assert.equal(httpsOpts.sameSite, "none");

    const httpTailscaleOpts = buildSessionCookieOptions({
      url: "http://100.78.162.22:3080/api/auth/login",
      headers: new Headers({ host: "100.78.162.22:3080" }),
    });
    assert.equal(httpTailscaleOpts.httpOnly, true);
    assert.equal(httpTailscaleOpts.secure, false);
    assert.equal(httpTailscaleOpts.sameSite, "lax");

    // Origin CSRF check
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
    assert.equal(
      isAllowedCookieOrigin({
        url: "https://ais-dev-example.run.app/api/channels",
        headers: new Headers({
          host: "ais-dev-example.run.app",
          origin: "https://evil.example.com",
        }),
      }),
      false
    );
  });
});
