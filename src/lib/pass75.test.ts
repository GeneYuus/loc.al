import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  ensureDemoStoreLoaded,
  getDemoChannelDetail,
  lookupDemoLocalImports,
  resetDemoStoreCacheForTests,
} from "./demo-store";

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

describe("Pass 75 — Hide Mirror Controls on Already-Mirrored Channels Everywhere", () => {
  it("resolves mirrored channels by arenaSlug (case-insensitively) and arenaChannelId in Demo Mode", async () => {
    const originalDemoEnv = process.env.LOC_AL_DEMO_DIR;
    const tmpDir = path.join(
      process.cwd(),
      ".loc-al-demo",
      `pass75-test-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    );
    process.env.LOC_AL_DEMO_DIR = tmpDir;
    resetDemoStoreCacheForTests();

    try {
      const store = await ensureDemoStoreLoaded();
      const nowIso = new Date().toISOString();
      store.channels.push({
        id: "demo-ch-mirrored-901234",
        ownerId: store.user.id,
        ownerUsername: "alice-external",
        ownerFullName: "Alice External",
        slug: "editorial-refs-2",
        title: "Editorial Refs",
        descriptionMd: null,
        visibility: "open",
        arenaChannelId: 901234,
        arenaSlug: "editorial-refs",
        bridgeSyncMode: "pull_mirror",
        lastSyncedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });

      // Lookup by Are.na slug (including mixed case) resolves the local mirror
      const byArenaSlug = await getDemoChannelDetail("EDITORIAL-REFS", "manual", undefined, "alice-external");
      assert.ok(byArenaSlug, "Expected getDemoChannelDetail to find local mirror by arenaSlug");
      assert.equal(byArenaSlug.id, "demo-ch-mirrored-901234");
      assert.equal(byArenaSlug.slug, "editorial-refs-2");
      assert.equal(byArenaSlug.arenaChannelId, 901234);

      // Lookup by arenaChannelId returns localImport with external ownerUsername preserved
      const importLookup = await lookupDemoLocalImports({ arenaChannelIds: [901234] });
      const entry = importLookup.channelsByArenaId.get(901234);
      assert.ok(entry?.imported);
      assert.equal(entry.localChannelId, "demo-ch-mirrored-901234");
      assert.equal(entry.localChannelSlug, "editorial-refs-2");
      assert.equal(entry.localOwnerUsername, "alice-external");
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

  it("resolves mirrored channels by arenaSlug and arenaChannelId in /api/channels/[slug] and annotates localImport in profiles & groups", () => {
    const channelApi = readSrc("src/app/api/channels/[slug]/route.ts");
    const userApi = readSrc("src/app/api/users/[username]/route.ts");
    const groupApi = readSrc("src/app/api/arena/groups/[slug]/route.ts");

    // /api/channels/[slug] checks arenaSlug and falls back to visible local channel by arenaChannelId
    assert.match(channelApi, /lower\(\$\{channels\.arenaSlug\}\) = \$\{lower\}/);
    assert.match(channelApi, /findVisibleChannelByArenaId\(/);
    assert.match(channelApi, /lookupDemoLocalImports\(/);

    // /api/users/[username] annotates remote channels in both pure-remote and merged-remote branches
    const userAnnotateMatches = userApi.match(/annotateRemoteLocalImports\(/g) ?? [];
    assert.ok(
      userAnnotateMatches.length >= 2,
      "Expected annotateRemoteLocalImports in both remote fallback and merged-remote profile branches"
    );
    assert.match(userApi, /localImp \? localImp\.localChannelId : `arena-ch-\$\{ch\.arenaChannelId\}`/);

    // /api/arena/groups/[slug] annotates remote channels & blocks with localImport
    assert.match(groupApi, /annotateRemoteLocalImports\(/);
  });

  it("completely hides Mirror controls on already-mirrored and just-mirrored channels across all 5 workspaces", () => {
    const channelHeader = readSrc("src/components/ChannelHeader.tsx");
    const profileWs = readSrc("src/components/ProfileWorkspace.tsx");
    const groupWs = readSrc("src/components/GroupDetailWorkspace.tsx");
    const followingWs = readSrc("src/components/FollowingWorkspace.tsx");
    const hubWs = readSrc("src/components/ArenaHubWorkspace.tsx");

    // ChannelHeader scopes remoteMirrored to channel.id and hides Mirror channel button once mirrored
    assert.match(channelHeader, /const remoteMirrored = mirroredRemoteChannelId === channel\.id;/);
    assert.match(channelHeader, /\{!remoteMirrored && \(/);
    assert.doesNotMatch(channelHeader, /\?\s*"Mirrored"/);

    // ProfileWorkspace checks bridgeSyncMode === "none" and hides Mirror footer bar once mirrored
    assert.match(
      profileWs,
      /const isUnmirroredRemote =\s*channel\.id\.startsWith\("arena-ch-"\) &&\s*channel\.bridgeSyncMode === "none";/
    );
    assert.match(profileWs, /\{isUnmirroredRemote && !mirrored && \(/);
    assert.doesNotMatch(profileWs, /\?\s*"Mirrored"/);

    // GroupDetailWorkspace hides Mirror Locally when ch.localImport?.imported or mirrored in-session
    assert.match(
      groupWs,
      /const isMirrored = Boolean\(\s*ch\.localImport\?\.imported \|\|\s*mirroredChannelIds\[ch\.arenaChannelId\]\s*\);/
    );
    assert.match(groupWs, /\{!isMirrored && \(/);

    // FollowingWorkspace hides Mirror completely (zero Re-sync replacement) when mirrored
    assert.match(
      followingWs,
      /const isMirrored = Boolean\(\s*ch\.localImport\?\.imported \|\|\s*mirroredChannelIds\[ch\.arenaChannelId\]\s*\);/
    );
    assert.match(followingWs, /\{!isMirrored && \(/);
    assert.doesNotMatch(followingWs, /"Re-sync"/);

    // ArenaHubWorkspace hides Mirror Channel & Mirror → completely (zero Re-sync replacement) when mirrored
    assert.match(
      hubWs,
      /const isMirrored = Boolean\(\s*ch\.localImport\?\.imported \|\|\s*mirroredChannelIds\[ch\.arenaChannelId\]\s*\);/
    );
    assert.match(hubWs, /\{!isMirrored && \(/);
    assert.doesNotMatch(hubWs, /Re-sync Channel|Re-sync →/);
  });
});
