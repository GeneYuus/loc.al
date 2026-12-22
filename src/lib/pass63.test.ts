import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  consumeArenaOAuthState,
  createArenaOAuthStart,
  getArenaOAuthRedirectUri,
  getOAuthBaseUrl,
  renderArenaOAuthCallbackHtml,
} from "@/lib/arena-oauth";

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

describe("Pass 63 — Token-Only Read/Write Are.na Login Flow & Self-Hosted OAuth 2.0", () => {
  it("implements POST /api/auth/arena/token-login with CSRF check, write-scope enforcement (READ_ONLY_TOKEN), owner bootstrap, Demo Mode parity, and session cookie", () => {
    const tokenLoginRoute = readSrc("src/app/api/auth/arena/token-login/route.ts");
    const bootstrapHelper = readSrc("src/lib/arena-auth-bootstrap.ts");

    assert.match(tokenLoginRoute, /isAllowedCookieOrigin\(request\)/);
    assert.match(tokenLoginRoute, /READ_ONLY_TOKEN/);
    assert.match(tokenLoginRoute, /allowReadOnly/);
    assert.match(tokenLoginRoute, /bootstrapOwnerFromArenaIdentity/);
    assert.match(tokenLoginRoute, /createSession\(user\.id\)/);
    assert.match(tokenLoginRoute, /SESSION_COOKIE_NAME/);
    assert.match(tokenLoginRoute, /buildSessionCookieOptions\(request\)/);
    assert.match(tokenLoginRoute, /saveDemoArenaPat/);
    assert.match(tokenLoginRoute, /syncDemoUserWithArenaIdentity/);

    // Owner bootstrap helper checks arenaUserId -> isLocalOwner -> create admin with hashed password, mirrors identity, encrypts token, and triggers social sync
    assert.match(bootstrapHelper, /eq\(users\.arenaUserId,\s*verified\.arenaUserId\)/);
    assert.match(bootstrapHelper, /eq\(users\.isLocalOwner,\s*true\)/);
    assert.match(bootstrapHelper, /hashPassword\(generateOpaqueToken\(32\)\)/);
    assert.match(bootstrapHelper, /syncLocalUserWithArenaIdentity/);
    assert.match(bootstrapHelper, /encryptSecret\(accessToken\)/);
    assert.match(bootstrapHelper, /upgradeOwnedPullMirrorChannelsToBidirectional/);
    assert.match(bootstrapHelper, /syncArenaSocialGraph/);
    assert.doesNotMatch(bootstrapHelper, /from\s+["'](?:next\/|server-only)/);
  });

  it("allows unauthenticated Are.na OAuth 2.0 sign-in (userId: null), bootstraps + sets session cookie on callback, honors PORT fallback, and exposes oauthRedirectUri on /api/auth/me", () => {
    // 1. Unit check: unauthenticated OAuth state roundtrip with userId: null
    const started = createArenaOAuthStart({
      userId: null,
      mode: "popup",
      redirectUri: "http://localhost:3080/api/auth/arena/callback",
      clientId: "test-self-hosted-client",
    });
    const consumed = consumeArenaOAuthState(started.state, started.nonce);
    assert.ok(consumed);
    assert.equal(consumed.userId, null);
    assert.equal(consumed.mode, "popup");

    // 2. Unit check: getOAuthBaseUrl respects PORT when APP_URL/BASE_URL are unset
    const prevAppUrl = process.env.APP_URL;
    const prevBaseUrl = process.env.BASE_URL;
    const prevPort = process.env.PORT;
    try {
      delete process.env.APP_URL;
      delete process.env.BASE_URL;
      process.env.PORT = "3080";
      assert.equal(getOAuthBaseUrl(), "http://localhost:3080");
      assert.equal(
        getArenaOAuthRedirectUri(),
        "http://localhost:3080/api/auth/arena/callback"
      );
    } finally {
      if (prevAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevAppUrl;
      if (prevBaseUrl === undefined) delete process.env.BASE_URL;
      else process.env.BASE_URL = prevBaseUrl;
      if (prevPort === undefined) delete process.env.PORT;
      else process.env.PORT = prevPort;
    }

    // 3. Unit check: callback HTML includes signedIn: true and "/" fallback on unauthenticated sign-in
    const html = renderArenaOAuthCallbackHtml({
      ok: true,
      mode: "popup",
      signedIn: true,
      connection: {
        connected: true,
        authMethod: "oauth2",
        scope: "write",
        arenaUserId: 42,
        arenaUsername: "archivist",
        arenaTier: "free",
        connectedAt: new Date().toISOString(),
        lastVerifiedAt: new Date().toISOString(),
      },
    });
    assert.match(html, /"signedIn":true/);
    assert.match(html, /href="\/"/);

    // 4. Route source checks
    const startRoute = readSrc("src/app/api/auth/arena/start/route.ts");
    const callbackRoute = readSrc("src/app/api/auth/arena/callback/route.ts");
    const meRoute = readSrc("src/app/api/auth/me/route.ts");

    assert.doesNotMatch(startRoute, /status:\s*401/);
    assert.match(startRoute, /session\?\.user\.id \?\? null/);

    assert.match(callbackRoute, /if\s*\(pending\.userId === null\)/);
    assert.match(callbackRoute, /bootstrapOwnerFromArenaIdentity/);
    assert.match(callbackRoute, /createSession\(user\.id\)/);
    assert.match(callbackRoute, /SESSION_COOKIE_NAME/);
    assert.match(callbackRoute, /signedIn:\s*true/);

    assert.match(meRoute, /getArenaOAuthRedirectUri\(request\.url\)/);
    assert.match(meRoute, /oauthRedirectUri/);
  });

  it("presents Read & Write Are.na token sign-in as primary UI on LoginWorkspace and tucks legacy local password form inside a disclosure", () => {
    const loginSrc = readSrc("src/components/LoginWorkspace.tsx");

    assert.match(loginSrc, /Sign in with Are\.na/);
    assert.match(loginSrc, /\/api\/auth\/arena\/token-login/);
    assert.match(loginSrc, /https:\/\/www\.are\.na\/settings\/personal-access-tokens/);
    assert.match(loginSrc, /Continue with token/);
    assert.match(loginSrc, /READ_ONLY_TOKEN/);
    assert.match(loginSrc, /Continue read-only anyway/);
    assert.match(loginSrc, /Sign in with Are\.na \(OAuth 2\.0\)/);
    assert.match(loginSrc, /Self-host with Are\.na OAuth 2\.0\?/);
    assert.match(loginSrc, /Local password sign-in/);

    // Verify local password username input appears ONLY inside the collapsed <details> disclosure
    const legacyDetailsIdx = loginSrc.indexOf("Local password sign-in");
    const usernameInputIdx = loginSrc.indexOf('id="login-username"');
    const tokenInputIdx = loginSrc.indexOf('id="login-arena-token"');
    assert.ok(tokenInputIdx > 0, "Expected primary token input");
    assert.ok(legacyDetailsIdx > tokenInputIdx, "Expected legacy disclosure after primary token form");
    assert.ok(
      usernameInputIdx > legacyDetailsIdx,
      "Legacy username field must be inside the collapsed Local password sign-in disclosure"
    );
  });

  it("defaults SetupWorkspace directly to Are.na token/OAuth connection without forcing a manual username/password step", () => {
    const setupSrc = readSrc("src/components/SetupWorkspace.tsx");

    assert.match(setupSrc, /type SetupStep = "arena" \| "preferences"/);
    assert.match(setupSrc, /\/api\/auth\/arena\/token-login/);
    assert.match(setupSrc, /\/api\/auth\/arena\/pat/);
    assert.match(setupSrc, /READ_ONLY_TOKEN/);
    assert.match(setupSrc, /Continue read-only anyway/);
    assert.doesNotMatch(setupSrc, /\/api\/auth\/register/);
    assert.doesNotMatch(setupSrc, /id="setup-username"/);
    assert.doesNotMatch(setupSrc, /id="setup-confirm-password"/);
  });

  it("provides a 100% pure-ASCII docs/ARENA_SELF_HOSTED_AUTH.md covering PAT and self-hosted OAuth 2.0", () => {
    const docPath = path.join(process.cwd(), "docs", "ARENA_SELF_HOSTED_AUTH.md");
    assert.ok(fs.existsSync(docPath), "docs/ARENA_SELF_HOSTED_AUTH.md must exist");

    const rawBytes = fs.readFileSync(docPath);
    // Reject UTF-8 BOM
    assert.ok(
      !(rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf),
      "docs/ARENA_SELF_HOSTED_AUTH.md must not contain a UTF-8 BOM"
    );
    // Reject any non-ASCII byte (> 0x7F)
    for (let i = 0; i < rawBytes.length; i++) {
      assert.ok(
        rawBytes[i] <= 0x7f,
        `Non-ASCII byte 0x${rawBytes[i].toString(16)} at offset ${i} in docs/ARENA_SELF_HOSTED_AUTH.md`
      );
    }

    const text = rawBytes.toString("utf8");
    assert.match(text, /personal-access-tokens/);
    assert.match(text, /Read & Write/);
    assert.match(text, /APP_URL/);
    assert.match(text, /ARENA_OAUTH_CLIENT_ID/);
    assert.match(text, /ARENA_OAUTH_CLIENT_SECRET/);
    assert.match(text, /\/api\/auth\/arena\/callback/);
    assert.match(text, /localhost:3080/);
  });
});
