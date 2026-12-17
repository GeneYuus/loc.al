import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { parseArenaInput } from "@/lib/arena-bridge-parser";
import {
  RESERVED_LOCAL_USERNAMES,
  sanitizeExactArenaUsername,
} from "@/lib/arena-identity";
import {
  getDemoAuthMe,
  getDemoProfile,
  syncDemoUserWithArenaIdentity,
} from "@/lib/demo-store";
import {
  glassPopoverUpVariants,
  glassPopoverVariants,
} from "@/lib/motion";

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function extractCssBlock(css: string, selector: string): string {
  const start = css.indexOf(selector);
  assert.notEqual(start, -1, `CSS selector "${selector}" not found`);
  const braceOpen = css.indexOf("{", start);
  let depth = 0;
  for (let i = braceOpen; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) return css.slice(braceOpen + 1, i);
    }
  }
  throw new Error(`Unclosed CSS block for "${selector}"`);
}

describe("Pass 36 — Exact Are.na Identity Mirroring & Zero-Snap Popovers/Profiles", () => {
  it("sanitizeExactArenaUsername preserves em-dashes, en-dashes, dots, and Unicode verbatim while blocking unsafe handles", () => {
    assert.equal(sanitizeExactArenaUsername("gene—yuus"), "gene—yuus");
    assert.equal(sanitizeExactArenaUsername("@gene—yuus"), "gene—yuus");
    assert.equal(sanitizeExactArenaUsername("first–last.v2"), "first–last.v2");
    assert.equal(sanitizeExactArenaUsername("  @@café—studio  "), "café—studio");

    // Reject reserved routes, whitespace, slashes, query/hash, and empty strings
    for (const reserved of ["settings", "Bridge", "API", "login", "offline", "groups"]) {
      assert.ok(RESERVED_LOCAL_USERNAMES.has(reserved.toLowerCase()));
      assert.equal(sanitizeExactArenaUsername(reserved), null);
    }
    assert.equal(sanitizeExactArenaUsername(""), null);
    assert.equal(sanitizeExactArenaUsername("   "), null);
    assert.equal(sanitizeExactArenaUsername("user name"), null);
    assert.equal(sanitizeExactArenaUsername("user/channel"), null);
    assert.equal(sanitizeExactArenaUsername("user?foo=bar"), null);
    assert.equal(sanitizeExactArenaUsername("user#hash"), null);
  });

  it("parseArenaInput parses @handle and owner/slug inputs containing em-dashes and Unicode dashes", () => {
    const userTarget = parseArenaInput("@gene—yuus");
    assert.equal(userTarget.kind, "user");
    assert.equal(userTarget.slug, "gene—yuus");

    const channelTarget = parseArenaInput("gene—yuus/visual-notes");
    assert.equal(channelTarget.kind, "channel");
    assert.equal(channelTarget.ownerSlug, "gene—yuus");
    assert.equal(channelTarget.slug, "visual-notes");

    const enDashChannel = parseArenaInput("studio–01/field_archive");
    assert.equal(enDashChannel.kind, "channel");
    assert.equal(enDashChannel.ownerSlug, "studio–01");
    assert.equal(enDashChannel.slug, "field_archive");
  });

  it("syncDemoUserWithArenaIdentity mirrors exact em-dash handle & display name and resolves profile without drift", async () => {
    const before = await getDemoAuthMe();
    const originalUsername = before.user.username;
    const originalFullName = before.user.fullName;

    try {
      await syncDemoUserWithArenaIdentity({
        arenaUsername: "gene—yuus",
        arenaFullName: "Gene — Yuus",
      });

      const after = await getDemoAuthMe();
      assert.equal(after.user.username, "gene—yuus");
      assert.equal(after.user.fullName, "Gene — Yuus");

      const profile = await getDemoProfile("gene—yuus");
      assert.ok(profile);
      assert.equal(profile.user.username, "gene—yuus");
      assert.equal(profile.user.fullName, "Gene — Yuus");
    } finally {
      await syncDemoUserWithArenaIdentity({
        arenaUsername: originalUsername,
        arenaFullName: originalFullName,
      });
    }
  });

  it("wires syncLocalUserWithArenaIdentity across PAT connect, OAuth callback, session self-heal, sync engine, login, and profile lookup", () => {
    const identityHelper = readSource("src/lib/arena-identity.ts");
    // Must stay worker-safe with zero next/* or server-only imports
    assert.doesNotMatch(identityHelper, /from\s+["'](?:next\/|server-only)/);

    const patRoute = readSource("src/app/api/auth/arena/pat/route.ts");
    assert.match(patRoute, /syncLocalUserWithArenaIdentity/);
    assert.match(patRoute, /syncDemoUserWithArenaIdentity/);

    const callbackRoute = readSource("src/app/api/auth/arena/callback/route.ts");
    assert.match(callbackRoute, /syncLocalUserWithArenaIdentity/);

    const authLib = readSource("src/lib/auth.ts");
    assert.match(authLib, /syncLocalUserWithArenaIdentity/);

    const syncEngine = readSource("src/lib/sync-engine.ts");
    assert.match(syncEngine, /syncLocalUserWithArenaIdentity/);

    const loginRoute = readSource("src/app/api/auth/login/route.ts");
    assert.match(loginRoute, /arenaCredentials/);
    assert.match(loginRoute, /arenaUsername/);

    const userProfileRoute = readSource("src/app/api/users/[username]/route.ts");
    assert.match(userProfileRoute, /arenaCredentials/);
    assert.match(userProfileRoute, /arenaUsername/);
  });

  it("eliminates scale jitter on glass popover variants and keeps .arena-liquid-glass-subtle GPU-promoted", () => {
    for (const [name, variants] of [
      ["glassPopoverVariants", glassPopoverVariants],
      ["glassPopoverUpVariants", glassPopoverUpVariants],
    ] as const) {
      for (const stateKey of ["hidden", "visible", "exit"] as const) {
        const state = variants[stateKey] as Record<string, unknown>;
        assert.equal(
          "scale" in state,
          false,
          `${name}.${stateKey} must not animate scale (causes backdrop-filter settle snap)`
        );
      }
    }

    const css = readSource("src/app/globals.css");
    const subtleBlock = extractCssBlock(css, ".arena-liquid-glass-subtle {");
    assert.match(subtleBlock, /isolation:\s*isolate;/);
    assert.match(subtleBlock, /contain:\s*paint style;/);
    assert.match(subtleBlock, /will-change:\s*transform,\s*opacity;/);
    assert.match(subtleBlock, /backface-visibility:\s*hidden;/);
    assert.match(subtleBlock, /transform:\s*translateZ\(0\);/);
  });

  it("anchors TopBar popovers, resets menus on pathname change, deduplicates mirrored Are.na handle, prefetches Profile Index, and renders a geometry-matched ProfileWorkspace skeleton", () => {
    const topBar = readSource("src/components/TopBar.tsx");
    assert.match(topBar, /createRoutePrefetchHandlers/);
    assert.match(topBar, /profileRouteKey/);
    assert.match(topBar, /origin-top-right/);
    assert.match(topBar, /prevPathname\s*!==\s*pathname/);
    assert.match(topBar, /Are\.na connected \(/);

    const profileWorkspace = readSource("src/components/ProfileWorkspace.tsx");
    assert.match(profileWorkspace, /aria-label="Loading profile"/);
    assert.doesNotMatch(profileWorkspace, /Loading profile\.\.\./);
    assert.doesNotMatch(profileWorkspace, /page:\s*null/);
  });
});
