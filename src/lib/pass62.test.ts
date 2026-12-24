import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  extractArenaAvatarUrl,
  extractArenaBio,
  verifyArenaTokenLive,
} from "@/lib/arena-oauth";
import { validateHttpsAvatarUrl } from "@/lib/arena-identity";
import {
  getDemoProfile,
  replaceDemoSocialConnections,
  resetDemoStoreCacheForTests,
  syncDemoUserWithArenaIdentity,
} from "@/lib/demo-store";

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

function extractCssBlock(css: string, selectorHeader: string): string {
  const start = css.indexOf(selectorHeader);
  assert.notEqual(start, -1, `Expected CSS selector "${selectorHeader}"`);
  const openBrace = css.indexOf("{", start);
  let depth = 0;
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) {
        return css.slice(openBrace + 1, i);
      }
    }
  }
  assert.fail(`Unclosed CSS block for ${selectorHeader}`);
}

describe("Pass 62 — TopBar Logo/Avatar Spacing, Are.na Avatar Sync & Profile Following/Followers Lists", () => {
  it("uses symmetric px-[var(--arena-topbar-px)] outer padding and explicit gap-5 breathing room between ArenaLogo and TopBarSearchBox", () => {
    const topBar = readSrc("src/components/TopBar.tsx");
    const headerStart = topBar.indexOf("<header");
    const headerEnd = topBar.indexOf("</header>");
    assert.notEqual(headerStart, -1);
    assert.notEqual(headerEnd, -1);

    const headerBody = topBar.slice(headerStart, headerEnd);

    // Symmetric outer margins & explicit 20px (gap-5) breathing room
    assert.match(headerBody, /px-\[var\(--arena-topbar-px\)\]/);
    assert.doesNotMatch(headerBody, /pl-4 pr-\[var\(--arena-page-px\)\]/);
    assert.match(headerBody, /flex min-w-0 flex-1 items-center gap-5/);
    assert.doesNotMatch(headerBody, /w-\[max\(28px,calc\(var\(--arena-page-px\)-16px\)\)\]/);

    // Avatar supports both local media keys and https:// fallback URLs
    assert.match(
      topBar,
      /authUser\.avatarPath\.startsWith\("http"\)\s*\?\s*authUser\.avatarPath\s*:\s*toMediaUrl\(authUser\.avatarPath\)/
    );
  });

  it("defines distinct fluid --arena-page-px values per density tier while preserving 16px on mobile (<= 520px)", () => {
    const css = readSrc("src/app/globals.css");
    const rootBlock = extractCssBlock(css, ':root,\n[data-theme="light"] {');
    const compactBlock = extractCssBlock(css, '[data-density="compact"] {');
    const spaciousBlock = extractCssBlock(css, '[data-density="spacious"] {');
    const mobileBlock = extractCssBlock(css, "@media (max-width: 520px) {");

    assert.match(rootBlock, /--arena-page-px:\s*clamp\(20px,\s*3vw,\s*48px\);/);
    assert.match(compactBlock, /--arena-page-px:\s*clamp\(16px,\s*2\.2vw,\s*32px\);/);
    assert.match(spaciousBlock, /--arena-page-px:\s*clamp\(24px,\s*4\.2vw,\s*68px\);/);

    // Mobile <= 520px keeps 16px outer margins across all three densities
    const mobileMatches = mobileBlock.match(/--arena-page-px:\s*16px;/g) ?? [];
    assert.equal(mobileMatches.length, 3);
  });

  it("extracts arenaAvatarUrl and arenaBio defensively (string and object shapes) in verifyArenaTokenLive", async () => {
    // Direct unit checks on extractors
    assert.equal(
      extractArenaAvatarUrl("https://d2w9rnfcy7mm78.cloudfront.net/avatar.jpg"),
      "https://d2w9rnfcy7mm78.cloudfront.net/avatar.jpg"
    );
    assert.equal(
      extractArenaAvatarUrl({
        display: "https://images.are.na/display.png",
        thumb: "https://images.are.na/thumb.png",
      }),
      "https://images.are.na/display.png"
    );
    assert.equal(
      extractArenaAvatarUrl({
        thumb: "https://images.are.na/thumb.png",
        original: "https://images.are.na/original.png",
      }),
      "https://images.are.na/thumb.png"
    );
    assert.equal(extractArenaAvatarUrl("http://insecure.example/a.png"), null);

    assert.equal(extractArenaBio("Archivist & researcher"), "Archivist & researcher");
    assert.equal(
      extractArenaBio({ plain: "Plain bio", markdown: "**Markdown bio**" }),
      "Plain bio"
    );
    assert.equal(
      extractArenaBio({ plain: "  ", markdown: "Markdown fallback" }),
      "Markdown fallback"
    );

    // SSRF guard on validateHttpsAvatarUrl
    assert.equal(validateHttpsAvatarUrl("https://127.0.0.1/a.png"), null);
    assert.equal(validateHttpsAvatarUrl("https://localhost/a.png"), null);
    assert.equal(validateHttpsAvatarUrl("https://169.254.169.254/latest"), null);
    assert.equal(validateHttpsAvatarUrl("http://images.are.na/a.png"), null);
    assert.equal(
      validateHttpsAvatarUrl("https://images.are.na/avatar.webp"),
      "https://images.are.na/avatar.webp"
    );

    // Live verifyArenaTokenLive fetch mock
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/me")) {
          return new Response(
            JSON.stringify({
              id: 90125,
              slug: "gene-yuus",
              name: "Gene Yuus",
              tier: "premium",
              avatar: { display: "https://images.are.na/gene-display.jpg" },
              bio: { plain: "Collecting references locally." },
            }),
            {
              status: 200,
              headers: {
                "content-type": "application/json",
                "x-oauth-scopes": "write",
              },
            }
          );
        }
        return new Response("{}", { status: 404 });
      }) as typeof fetch;

      const verified = await verifyArenaTokenLive("pat_valid_test_token_123456");
      assert.equal(verified.arenaUserId, 90125);
      assert.equal(verified.arenaUsername, "gene-yuus");
      assert.equal(verified.arenaFullName, "Gene Yuus");
      assert.equal(
        verified.arenaAvatarUrl,
        "https://images.are.na/gene-display.jpg"
      );
      assert.equal(verified.arenaBio, "Collecting references locally.");
      assert.equal(verified.scope, "write");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("supports arenaAvatarUrl and arenaBio in syncLocalUserWithArenaIdentity while staying free of next/* and server-only imports", () => {
    const identitySrc = readSrc("src/lib/arena-identity.ts");
    const schemaSrc = readSrc("src/db/schema.ts");
    const migrateSrc = readSrc("src/db/migrate.ts");

    assert.doesNotMatch(identitySrc, /from\s+["']next\//);
    assert.doesNotMatch(identitySrc, /from\s+["']server-only["']/);
    assert.match(identitySrc, /arenaAvatarUrl\?:\s*string \| null;/);
    assert.match(identitySrc, /arenaBio\?:\s*string \| null;/);
    assert.match(identitySrc, /export async function mirrorArenaAvatarToLocal/);
    assert.match(identitySrc, /storeMediaBuffer/);
    assert.match(identitySrc, /invalidateMediaAuthCache/);

    assert.match(schemaSrc, /bio:\s*text\("bio"\)/);
    assert.match(migrateSrc, /ALTER TABLE users ADD COLUMN IF NOT EXISTS bio text;/);
  });

  it("enriches user.isLocalOwner in GET /api/users/[username] and auto-hydrates empty snapshots in GET /api/arena/following", () => {
    const userRoute = readSrc("src/app/api/users/[username]/route.ts");
    const followingRoute = readSrc("src/app/api/arena/following/route.ts");
    const patRoute = readSrc("src/app/api/auth/arena/pat/route.ts");
    const callbackRoute = readSrc("src/app/api/auth/arena/callback/route.ts");
    const syncEngine = readSrc("src/lib/sync-engine.ts");

    // Owner enrichment block exists in GET /api/users/[username]
    assert.match(userRoute, /if\s*\(user\.isLocalOwner\)\s*\{/);
    assert.match(userRoute, /listLocalArenaSocialGraph/);
    assert.match(userRoute, /syncLocalUserWithArenaIdentity/);
    assert.match(userRoute, /syncArenaSocialGraph/);
    assert.match(userRoute, /avatarPath:\s*ownerAvatarPath/);

    // Auto-hydration on empty snapshot in GET /api/arena/following
    assert.match(followingRoute, /inflightSocialHydration/);
    assert.match(followingRoute, /if\s*\(!localGraph\.hasSnapshot && client\.isAuthenticated\)/);

    // Connect & sync routes wire avatar/bio + social graph
    assert.match(patRoute, /arenaAvatarUrl:\s*verified\.arenaAvatarUrl/);
    assert.match(patRoute, /arenaBio:\s*verified\.arenaBio/);
    assert.match(patRoute, /syncArenaSocialGraph/);
    assert.match(callbackRoute, /arenaAvatarUrl:\s*verified\.arenaAvatarUrl/);
    assert.match(callbackRoute, /arenaBio:\s*verified\.arenaBio/);
    assert.match(callbackRoute, /syncArenaSocialGraph/);
    assert.match(syncEngine, /arenaAvatarUrl,/);
    assert.match(syncEngine, /arenaBio,/);
    assert.match(syncEngine, /syncArenaSocialGraph/);
  });

  it("renders synced avatar and clickable Following/Followers links in ProfileWorkspace and honors ?tab=followers in FollowingWorkspace", () => {
    const profileSrc = readSrc("src/components/ProfileWorkspace.tsx");
    const followingSrc = readSrc("src/components/FollowingWorkspace.tsx");

    // Circular 48px avatar next to profile header (lifted from 44px in Pass 67)
    assert.match(profileSrc, /h-12 w-12 shrink-0 rounded-full border border-arena-border/);
    assert.match(profileSrc, /ProfileHeaderAvatar/);

    // Clickable Following & Followers links in Info & View rail
    assert.match(
      profileSrc,
      /href=\{`\/\$\{encodeURIComponent\(data\.user\.username\)\}\/following`\}/
    );
    assert.match(
      profileSrc,
      /href=\{`\/\$\{encodeURIComponent\(data\.user\.username\)\}\/following\?tab=followers`\}/
    );
    assert.match(profileSrc, /id:\s*"followers" as const/);
    assert.match(profileSrc, /count:\s*resolveSocialCount\([\s\S]*?data\.user\.followingCount/);
    assert.match(profileSrc, /count:\s*resolveSocialCount\([\s\S]*?data\.user\.followerCount/);

    // FollowingWorkspace honors ?tab=followers and syncs tab changes via router.replace
    assert.match(followingSrc, /searchParams\.get\("tab"\)/);
    assert.match(followingSrc, /rawTab === "followers"/);
    assert.match(followingSrc, /router\.replace\(/);
  });

  it("mirrors arenaAvatarUrl, arenaBio, and owner Following/Followers counts in Demo Mode", async () => {
    const originalDemoEnv = process.env.LOC_AL_DEMO_DIR;
    const tmpDir = path.join(
      process.cwd(),
      ".loc-al-demo",
      `pass62-test-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    );
    process.env.LOC_AL_DEMO_DIR = tmpDir;
    resetDemoStoreCacheForTests();

    try {
      await syncDemoUserWithArenaIdentity({
        arenaUsername: "pass62-owner",
        arenaFullName: "Pass 62 Owner",
        arenaAvatarUrl: "https://images.are.na/pass62-avatar.jpg",
        arenaBio: "Demo mode synced bio",
      });

      const nowIso = new Date().toISOString();
      await replaceDemoSocialConnections(
        "following",
        [
          {
            relation: "following",
            targetType: "User",
            arenaEntityId: 101,
            slug: "alice",
            name: "Alice",
            avatarUrl: null,
            bioPlain: null,
            channelCount: 4,
            followerCount: 10,
            followingCount: 12,
            blockCount: 0,
            memberCount: 0,
            visibility: null,
            ownerSlug: null,
            ownerName: null,
            arenaUrl: "https://www.are.na/alice",
            syncedAt: nowIso,
          },
          {
            relation: "following",
            targetType: "Channel",
            arenaEntityId: 202,
            slug: "architecture-archive",
            name: "Architecture Archive",
            avatarUrl: null,
            bioPlain: null,
            channelCount: 0,
            followerCount: 0,
            followingCount: 0,
            blockCount: 42,
            memberCount: 0,
            visibility: "open",
            ownerSlug: "alice",
            ownerName: "Alice",
            arenaUrl: "https://www.are.na/alice/architecture-archive",
            syncedAt: nowIso,
          },
        ],
        nowIso
      );
      await replaceDemoSocialConnections(
        "followers",
        [
          {
            relation: "followers",
            targetType: "User",
            arenaEntityId: 303,
            slug: "bob",
            name: "Bob",
            avatarUrl: null,
            bioPlain: null,
            channelCount: 2,
            followerCount: 5,
            followingCount: 8,
            blockCount: 0,
            memberCount: 0,
            visibility: null,
            ownerSlug: null,
            ownerName: null,
            arenaUrl: "https://www.are.na/bob",
            syncedAt: nowIso,
          },
        ],
        nowIso
      );

      const profile = await getDemoProfile("pass62-owner", "updated");
      assert.ok(profile);
      assert.equal(profile.user.avatarPath, "https://images.are.na/pass62-avatar.jpg");
      assert.equal(profile.user.bio, "Demo mode synced bio");
      assert.equal(profile.user.followingCount, 2);
      assert.equal(profile.user.followerCount, 1);
    } finally {
      resetDemoStoreCacheForTests();
      if (originalDemoEnv === undefined) {
        delete process.env.LOC_AL_DEMO_DIR;
      } else {
        process.env.LOC_AL_DEMO_DIR = originalDemoEnv;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
