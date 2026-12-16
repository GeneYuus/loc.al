import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { parseArenaInput } from "@/lib/arena-bridge-parser";
import {
  getDemoProfile,
  resetDemoStoreCacheForTests,
} from "@/lib/demo-store";
import { computeIsViewingOwnProfile } from "@/lib/profile-access";
import {
  configureRouteCache,
  defaultShouldCache,
  fetchJsonRoute,
  fetchRouteSWR,
  getCachedRoute,
  getRouteCacheEpoch,
  invalidateRouteCache,
  normalizeUsernameParam,
  prefetchRoute,
  profileRouteKey,
  ROUTE_CACHE_MAX_ENTRIES,
  RouteFetchError,
  safeDecodeParam,
  safeReadJson,
  setCachedRoute,
} from "@/lib/route-cache";
import type { ProfileResponse } from "@/lib/types";

const REPO_ROOT = process.cwd();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function makeSampleProfile(username: string): ProfileResponse {
  return {
    source: "local",
    user: {
      id: `user-${username}`,
      username,
      fullName: `User ${username}`,
      avatarPath: null,
      isLocalOwner: username === "local",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    counts: {
      channels: 1,
      blocks: 2,
      collectedBlocks: 2,
    },
    channels: [],
    blocks: [],
    collectedBlocks: [],
  };
}

describe("Pass 30: Route-Cache Integrity, Profile/User Inspection & Error Resilience", () => {
  it("hover-prefetching a profile populates routeCache with raw ProfileResponse (zero wrapper mismatch)", async () => {
    invalidateRouteCache();
    configureRouteCache({ maxEntries: ROUTE_CACHE_MAX_ENTRIES });

    const key = profileRouteKey("alice", "sort=updated");
    const sample = makeSampleProfile("alice");
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async () =>
      new Response(JSON.stringify(sample), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    try {
      const prefetched = await prefetchRoute<ProfileResponse>(key, () =>
        fetchJsonRoute<ProfileResponse>(key)
      );
      assert.ok(prefetched);
      assert.equal(prefetched.user.username, "alice");

      const cached = getCachedRoute<ProfileResponse>(key);
      assert.ok(cached);
      assert.equal(cached.data.user.username, "alice");
      assert.equal(cached.data.counts.channels, 1);
      assert.equal(
        "profile" in (cached.data as unknown as Record<string, unknown>),
        false
      );
    } finally {
      globalThis.fetch = originalFetch;
      invalidateRouteCache();
    }

    const profileSource = readRepoFile("src/components/ProfileWorkspace.tsx");
    assert.equal(
      profileSource.includes("ProfileFetchResult"),
      false,
      "ProfileWorkspace must not wrap ProfileResponse in ProfileFetchResult"
    );
    assert.ok(
      profileSource.includes("getCachedRoute<ProfileResponse>"),
      "ProfileWorkspace must read raw ProfileResponse from routeCache"
    );
    assert.ok(
      profileSource.includes("fetchJsonRoute<ProfileResponse>"),
      "ProfileWorkspace must fetch raw ProfileResponse via fetchJsonRoute"
    );
  });

  it("fetchRouteSWR never caches rejected RouteFetchError responses or sentinel error payloads", async () => {
    invalidateRouteCache();
    const originalFetch = globalThis.fetch;

    // 1. Non-2xx JSON response throws typed RouteFetchError and is NOT cached
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: "Rate limited by Are.na",
          canInspectOnBridge: true,
        }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": "45",
          },
        }
      )) as typeof fetch;

    try {
      await assert.rejects(
        () =>
          fetchRouteSWR("/api/users/rate-limited", () =>
            fetchJsonRoute<ProfileResponse>("/api/users/rate-limited")
          ),
        (err: unknown) => {
          assert.ok(err instanceof RouteFetchError);
          assert.equal(err.status, 429);
          assert.equal(err.retryAfterSeconds, 45);
          assert.equal(err.canInspectOnBridge, true);
          assert.equal(err.dbUnavailable, false);
          return true;
        }
      );
      assert.equal(getCachedRoute("/api/users/rate-limited"), null);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 2. 503 dbUnavailable throws RouteFetchError with dbUnavailable=true and is NOT cached
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: "PostgreSQL offline",
          dbUnavailable: true,
        }),
        {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }
      )) as typeof fetch;

    try {
      await assert.rejects(
        () =>
          fetchRouteSWR("/api/users/db-down", () =>
            fetchJsonRoute<ProfileResponse>("/api/users/db-down")
          ),
        (err: unknown) => {
          assert.ok(err instanceof RouteFetchError);
          assert.equal(err.status, 503);
          assert.equal(err.dbUnavailable, true);
          return true;
        }
      );
      assert.equal(getCachedRoute("/api/users/db-down"), null);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 3. Resolved sentinel objects (null, undefined, { error }, { dbUnavailable }) are not cached
    assert.equal(defaultShouldCache(null), false);
    assert.equal(defaultShouldCache(undefined), false);
    assert.equal(defaultShouldCache({ error: "nope" }), false);
    assert.equal(defaultShouldCache({ dbUnavailable: true }), false);
    assert.equal(defaultShouldCache({ ok: true }), true);

    await fetchRouteSWR("/api/sentinel-null", async () => null);
    assert.equal(getCachedRoute("/api/sentinel-null"), null);

    await fetchRouteSWR("/api/sentinel-error", async () => ({
      error: "soft error",
    }));
    assert.equal(getCachedRoute("/api/sentinel-error"), null);

    await fetchRouteSWR("/api/sentinel-db", async () => ({
      dbUnavailable: true,
    }));
    assert.equal(getCachedRoute("/api/sentinel-db"), null);

    // 4. safeReadJson gracefully handles non-JSON HTML error bodies
    const htmlRes = new Response("<html>502 Bad Gateway</html>", {
      status: 502,
      headers: { "Content-Type": "text/html" },
    });
    const parsedHtml = await safeReadJson<{ error?: string }>(htmlRes);
    assert.deepEqual(parsedHtml, {});

    invalidateRouteCache();
  });

  it("invalidationEpoch prevents an older in-flight fetchRouteSWR from overwriting cache after mid-flight invalidation", async () => {
    invalidateRouteCache();

    let resolveStale!: (value: { version: number }) => void;
    const stalePromise = new Promise<{ version: number }>((resolve) => {
      resolveStale = resolve;
    });

    const epochBefore = getRouteCacheEpoch();
    const inflight = fetchRouteSWR(
      "/api/channels/design-systems",
      () => stalePromise
    );

    // Mutation occurs mid-flight and invalidates the prefix
    invalidateRouteCache("/api/channels");
    assert.ok(getRouteCacheEpoch() > epochBefore);

    // Stale pre-mutation network response finally arrives
    resolveStale({ version: 1 });
    const returned = await inflight;
    assert.deepEqual(returned, { version: 1 });

    // Crucial: stale payload must NOT have been written back into routeCache
    assert.equal(getCachedRoute("/api/channels/design-systems"), null);

    // Fresh fetch after invalidation populates cache cleanly
    const fresh = await fetchRouteSWR(
      "/api/channels/design-systems",
      async () => ({ version: 2 })
    );
    assert.deepEqual(fresh, { version: 2 });
    assert.deepEqual(
      getCachedRoute<{ version: number }>("/api/channels/design-systems")?.data,
      { version: 2 }
    );

    invalidateRouteCache();
  });

  it("getCachedRoute defaults to touch=false for render purity and promotes LRU only when touch=true", () => {
    invalidateRouteCache();
    configureRouteCache({ maxEntries: 2 });

    setCachedRoute("/api/r1", 1, 1000);
    setCachedRoute("/api/r2", 2, 1000);
    // Render-time pure read (default touch: false) must NOT reorder LRU
    assert.equal(getCachedRoute<number>("/api/r1", { now: 1000 })?.data, 1);
    setCachedRoute("/api/r3", 3, 1000);
    assert.equal(getCachedRoute<number>("/api/r1", { now: 1000 }), null);
    assert.equal(getCachedRoute<number>("/api/r2", { now: 1000 })?.data, 2);
    assert.equal(getCachedRoute<number>("/api/r3", { now: 1000 })?.data, 3);

    // Explicit touch: true promotes r2 before inserting r4
    assert.equal(
      getCachedRoute<number>("/api/r2", { now: 1000, touch: true })?.data,
      2
    );
    setCachedRoute("/api/r4", 4, 1000);
    assert.equal(getCachedRoute<number>("/api/r3", { now: 1000 }), null);
    assert.equal(getCachedRoute<number>("/api/r2", { now: 1000 })?.data, 2);
    assert.equal(getCachedRoute<number>("/api/r4", { now: 1000 })?.data, 4);

    configureRouteCache({ maxEntries: ROUTE_CACHE_MAX_ENTRIES });
    invalidateRouteCache();
  });

  it("safeDecodeParam and parseArenaInput handle malformed percent sequences without throwing URIError", () => {
    assert.equal(safeDecodeParam("100%-channel"), "100%-channel");
    assert.equal(safeDecodeParam("%E0%A4%A"), "%E0%A4%A");
    assert.equal(safeDecodeParam("hello%20world"), "hello world");
    assert.equal(safeDecodeParam("%40charles"), "@charles");

    const parsedChannel = parseArenaInput(
      "https://www.are.na/user/100%-channel"
    );
    assert.equal(parsedChannel.kind, "channel");
    assert.equal(parsedChannel.slug, "100%-channel");

    const parsedMalformed = parseArenaInput("https://www.are.na/user/%E0%A4%A");
    assert.equal(parsedMalformed.kind, "channel");
    assert.equal(parsedMalformed.slug, "%E0%A4%A");

    // Verify dynamic route pages use safeDecodeParam instead of bare decodeURIComponent
    for (const rel of [
      "src/app/[username]/page.tsx",
      "src/app/[username]/following/page.tsx",
      "src/app/[username]/[slug]/page.tsx",
      "src/app/groups/[slug]/page.tsx",
    ]) {
      const content = readRepoFile(rel);
      assert.ok(
        content.includes("safeDecodeParam"),
        `${rel} must use safeDecodeParam`
      );
      assert.equal(
        content.includes("decodeURIComponent("),
        false,
        `${rel} must not call bare decodeURIComponent`
      );
    }
  });

  it("strips leading @ from usernames in normalizeUsernameParam and getDemoProfile", async () => {
    assert.equal(normalizeUsernameParam("@demo"), "demo");
    assert.equal(normalizeUsernameParam("@@@alice"), "alice");
    assert.equal(normalizeUsernameParam("%40bob"), "bob");
    assert.equal(normalizeUsernameParam("  @local  "), "local");

    const prevDemoDir = process.env.DEMO_DATA_DIR;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-pass30-"));
    process.env.DEMO_DATA_DIR = tempDir;
    resetDemoStoreCacheForTests();

    try {
      const plainProfile = await getDemoProfile("local");
      const atProfile = await getDemoProfile("@local");
      assert.ok(plainProfile);
      assert.ok(atProfile);
      assert.equal(atProfile.user.username, plainProfile.user.username);
      assert.equal(atProfile.user.id, plainProfile.user.id);
    } finally {
      resetDemoStoreCacheForTests();
      if (prevDemoDir === undefined) delete process.env.DEMO_DATA_DIR;
      else process.env.DEMO_DATA_DIR = prevDemoDir;
      fs.rmSync(tempDir, { recursive: true, force: true });
    }

    const userRouteSrc = readRepoFile("src/app/api/users/[username]/route.ts");
    assert.ok(userRouteSrc.includes("normalizeUsernameParam"));
    assert.ok(userRouteSrc.includes("resolveRemoteArenaUserFallback"));
    assert.ok(userRouteSrc.includes('source: "arena_remote"'));
  });

  it("computeIsViewingOwnProfile returns false for unauthenticated guests and remote profiles", () => {
    const localOwnerProfile = makeSampleProfile("local");
    const remoteProfile: ProfileResponse = {
      ...makeSampleProfile("local"),
      source: "arena_remote",
    };

    // Unauthenticated guest viewing local owner -> MUST be false
    assert.equal(
      computeIsViewingOwnProfile(false, null, localOwnerProfile),
      false
    );
    assert.equal(
      computeIsViewingOwnProfile(false, { username: "local" }, localOwnerProfile),
      false
    );

    // Authenticated user viewing a live remote Are.na profile -> MUST be false
    assert.equal(
      computeIsViewingOwnProfile(true, { username: "local" }, remoteProfile),
      false
    );

    // Authenticated user viewing someone else's local profile -> MUST be false
    assert.equal(
      computeIsViewingOwnProfile(true, { username: "alice" }, localOwnerProfile),
      false
    );

    // Authenticated matching local user (case-insensitive) -> true
    assert.equal(
      computeIsViewingOwnProfile(true, { username: "LOCAL" }, localOwnerProfile),
      true
    );
  });

  it("ships Next.js App Router recovery boundaries (error.tsx, global-error.tsx, not-found.tsx)", () => {
    for (const rel of [
      "src/app/error.tsx",
      "src/app/global-error.tsx",
      "src/app/not-found.tsx",
    ]) {
      const fullPath = path.join(REPO_ROOT, rel);
      assert.ok(fs.existsSync(fullPath), `${rel} must exist`);
      const content = fs.readFileSync(fullPath, "utf8");
      assert.ok(content.includes("loc.al"), `${rel} must use lowercase loc.al`);
      assert.ok(
        content.includes("Return to Feed"),
        `${rel} must provide Return to Feed recovery link`
      );
    }

    const globalError = readRepoFile("src/app/global-error.tsx");
    assert.ok(globalError.includes("<html"));
    assert.ok(globalError.includes("<body"));
    assert.ok(globalError.includes("Try again"));
  });
});
