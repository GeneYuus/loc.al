import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  discoverArenaUserProfileChannels,
  isRemoteChannelOwnedByUser,
  type ArenaCollaboratorDiscoveryClient,
} from "./channel-collaborators";
import {
  ensureDemoStoreLoaded,
  getDemoProfile,
  lookupDemoLocalImports,
  resetDemoStoreCacheForTests,
  upsertDemoChannelCollaborator,
} from "./demo-store";
import {
  rankBridgeSyncMode,
  shouldPreferChannelImportCandidate,
} from "./local-import-lookup";
import { formatMirroredStatusLabel } from "./mirrored-status";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("Pass 78: discoverArenaUserProfileChannels combines users.contents, scope=my search, and user group channels while handling non-Premium 403 gracefully", async () => {
  const mockClient: ArenaCollaboratorDiscoveryClient = {
    users: {
      async contents() {
        return {
          data: [
            {
              id: 101,
              type: "Channel",
              slug: "my-own-channel",
              title: "My Own Channel",
              visibility: "closed",
              owner: { id: 7, type: "User", slug: "alice", name: "Alice" },
            },
            {
              id: 102,
              type: "Channel",
              slug: "shared-with-bob",
              title: "Shared With Bob",
              visibility: "private",
              owner: { id: 9, type: "User", slug: "bob", name: "Bob" },
            },
          ],
          meta: { has_more_pages: false, next_page: null },
        };
      },
      async groups() {
        return {
          data: [{ id: 7, slug: "design-studio", name: "Design Studio" }],
          meta: { has_more_pages: false, next_page: null },
        };
      },
    },
    groups: {
      async contents() {
        return {
          data: [
            {
              id: 103,
              type: "Channel",
              slug: "studio-refs",
              title: "Studio Refs",
              visibility: "private",
              // Intentionally same numeric id (7) as Alice's User ID to verify Group namespace safety
              owner: {
                id: 7,
                type: "Group",
                slug: "design-studio",
                name: "Design Studio",
              },
            },
            // Duplicate of channel 102 should be deduplicated
            {
              id: 102,
              type: "Channel",
              slug: "shared-with-bob",
              title: "Shared With Bob",
              visibility: "private",
              owner: { id: 9, type: "User", slug: "bob", name: "Bob" },
            },
          ],
          meta: { has_more_pages: false, next_page: null },
        };
      },
    },
    search: {
      async query() {
        throw new Error("HTTP 403 Premium required");
      },
    },
  };

  const res = await discoverArenaUserProfileChannels(mockClient, "alice");
  assert.equal(res.channels.length, 3);
  assert.deepEqual(
    res.channels.map((c) => c.id),
    [101, 102, 103]
  );
  assert.equal(res.profileChannelIds.has(103), true);

  // Owned channel vs collaborator vs group-owned channel (same numeric ID 7 as user!)
  assert.equal(
    isRemoteChannelOwnedByUser(res.channels[0], {
      arenaUserId: 7,
      arenaUsername: "alice",
    }),
    true
  );
  assert.equal(
    isRemoteChannelOwnedByUser(res.channels[1], {
      arenaUserId: 7,
      arenaUsername: "alice",
    }),
    false
  );
  assert.equal(
    isRemoteChannelOwnedByUser(res.channels[2], {
      arenaUserId: 7,
      arenaUsername: "alice",
    }),
    false
  );
});

test("Pass 78: Demo Mode getDemoProfile mixes collaborative channels into Channels tab with true owner and isCollaborator flag", async () => {
  const originalDemoEnv = process.env.LOC_AL_DEMO_DIR;
  const tmpDir = path.join(
    process.cwd(),
    ".loc-al-demo",
    `pass78-test-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  );
  process.env.LOC_AL_DEMO_DIR = tmpDir;
  resetDemoStoreCacheForTests();

  try {
    const store = await ensureDemoStoreLoaded();
    const nowIso = new Date().toISOString();
    store.channels.push({
      id: "demo-ch-collab-7801",
      ownerId: "external-user-studio",
      ownerUsername: "design-studio",
      ownerFullName: "Design Studio",
      slug: "shared-moodboard",
      title: "Shared Moodboard",
      descriptionMd: "Collaborative private board",
      visibility: "private",
      arenaChannelId: 7801,
      arenaSlug: "shared-moodboard",
      bridgeSyncMode: "pull_mirror",
      lastSyncedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    await upsertDemoChannelCollaborator({
      channelId: "demo-ch-collab-7801",
      userId: store.user.id,
      canAddBlocks: true,
    });

    const profile = await getDemoProfile(store.user.username, "updated");
    assert.ok(profile, "Expected owner demo profile to load");
    const collab = profile.channels.find((ch) => ch.id === "demo-ch-collab-7801");
    assert.ok(
      collab,
      "Expected collaborative channel to appear mixed inside Profile channels"
    );
    assert.equal(collab.ownerUsername, "design-studio");
    assert.equal(collab.isCollaborator, true);
    assert.equal(collab.canAddBlocks, true);
    assert.equal(collab.isOwnChannel, false);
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

test("Pass 78: Profile API includes channel_collaborators with fail-closed visibility, true owner join, and background collaborator reconciliation", () => {
  const userApi = readSrc("src/app/api/users/[username]/route.ts");
  const syncEngine = readSrc("src/lib/sync-engine.ts");
  const collabLib = readSrc("src/lib/channel-collaborators.ts");
  const refreshProfileApi = readSrc(
    "src/app/api/auth/arena/refresh-profile/route.ts"
  );

  // Profile API includes channel_collaborators membership while preserving visibleChannelSql(viewerId)
  assert.match(userApi, /FROM channel_collaborators cc/);
  assert.match(userApi, /visibleChannelSql\(viewerId\)/);
  assert.match(userApi, /\.innerJoin\(users,\s*eq\(channels\.ownerId,\s*users\.id\)\)/);
  assert.match(userApi, /getCollaboratorAccessMapForChannels\(channelIds,\s*viewerId\)/);
  assert.match(userApi, /reconcileOwnerCollaborativeChannelsFromArena\(/);

  // Worker-safe boundary preserved in channel-collaborators.ts and sync-engine.ts
  assert.doesNotMatch(collabLib, /from ["']next\//);
  assert.doesNotMatch(collabLib, /["']server-only["']/);
  assert.doesNotMatch(syncEngine, /from ["']next\//);
  assert.doesNotMatch(syncEngine, /["']server-only["']/);
  assert.match(syncEngine, /discoverArenaUserProfileChannels/);
  assert.match(syncEngine, /export async function reconcileOwnerCollaborativeChannelsFromArena/);

  // Manual profile refresh also reconciles collaborative channels
  assert.match(refreshProfileApi, /reconcileOwnerCollaborativeChannelsFromArena/);
});

test("Pass 78: MirrorChannelButton renders inline Mirrored badge and refreshes on click across all 5 workspaces, and ProfileWorkspace renders Collaborator label", () => {
  const mirrorBtn = readSrc("src/components/MirrorChannelButton.tsx");
  const channelHeader = readSrc("src/components/ChannelHeader.tsx");
  const profileWs = readSrc("src/components/ProfileWorkspace.tsx");
  const groupWs = readSrc("src/components/GroupDetailWorkspace.tsx");
  const followingWs = readSrc("src/components/FollowingWorkspace.tsx");
  const hubWs = readSrc("src/components/ArenaHubWorkspace.tsx");

  // Shared MirrorChannelButton embeds monochrome MirroredStatusBadge and refresh helper
  assert.match(mirrorBtn, /<MirroredStatusBadge/);
  assert.match(mirrorBtn, /syncMode\?:/);
  assert.doesNotMatch(mirrorBtn, /arena-open-|emerald-/);
  assert.match(mirrorBtn, /export async function refreshMirroredChannelFromArena/);
  assert.match(mirrorBtn, /\/api\/channels\/\$\{encodeURIComponent\(targetSlug\)\}\/refresh/);

  // All 5 workspaces wire MirrorChannelButton + refreshMirroredChannelFromArena
  for (const [name, src] of [
    ["ChannelHeader", channelHeader],
    ["ProfileWorkspace", profileWs],
    ["GroupDetailWorkspace", groupWs],
    ["FollowingWorkspace", followingWs],
    ["ArenaHubWorkspace", hubWs],
  ] as const) {
    assert.match(
      src,
      /MirrorChannelButton/,
      `Expected ${name} to render MirrorChannelButton`
    );
    assert.match(
      src,
      /refreshMirroredChannelFromArena/,
      `Expected ${name} to refresh mirrored channels on click`
    );
  }

  // ChannelHeader shows badged MirrorChannelButton on already-mirrored local external channels
  assert.match(channelHeader, /isExternalMirroredLocal/);

  // ProfileWorkspace displays subtle Collaborator label inline on collaborative channel cards
  assert.match(profileWs, /data-collaborator-label="true"/);
  assert.match(profileWs, /Collaborator/);
});

test("Pass 78: local-import-lookup selects bridgeSyncMode with viewer privacy and prioritizes bidirectional > pull_mirror > none", () => {
  const lookupSrc = readSrc("src/lib/local-import-lookup.ts");
  const typesSrc = readSrc("src/lib/types.ts");

  assert.match(typesSrc, /bridgeSyncMode\?: BridgeSyncMode;/);
  assert.match(lookupSrc, /bridgeSyncMode:\s*channels\.bridgeSyncMode/);
  assert.match(lookupSrc, /visibleChannelSql\(params\.viewerUserId\)/);
  assert.match(lookupSrc, /bridgeSyncMode:\s*row\.bridgeSyncMode/);

  assert.equal(rankBridgeSyncMode("bidirectional"), 2);
  assert.equal(rankBridgeSyncMode("pull_mirror"), 1);
  assert.equal(rankBridgeSyncMode("none"), 0);
  assert.equal(rankBridgeSyncMode(null), 0);

  // Active sync mode beats higher block count on paused/none copy
  assert.equal(
    shouldPreferChannelImportCandidate(
      {
        imported: true,
        localChannelId: "ch-old",
        localChannelSlug: "old",
        localOwnerUsername: "alice",
        importedBlockCount: 250,
        lastSyncedAt: null,
        bridgeSyncMode: "none",
      },
      { bridgeSyncMode: "pull_mirror", importedBlockCount: 10 }
    ),
    true
  );

  // Bidirectional beats pull_mirror even with fewer blocks
  assert.equal(
    shouldPreferChannelImportCandidate(
      {
        imported: true,
        localChannelId: "ch-pull",
        localChannelSlug: "pull",
        localOwnerUsername: "alice",
        importedBlockCount: 100,
        lastSyncedAt: null,
        bridgeSyncMode: "pull_mirror",
      },
      { bridgeSyncMode: "bidirectional", importedBlockCount: 5 }
    ),
    true
  );

  // Pull mirror does not overwrite bidirectional
  assert.equal(
    shouldPreferChannelImportCandidate(
      {
        imported: true,
        localChannelId: "ch-bi",
        localChannelSlug: "bi",
        localOwnerUsername: "alice",
        importedBlockCount: 5,
        lastSyncedAt: null,
        bridgeSyncMode: "bidirectional",
      },
      { bridgeSyncMode: "pull_mirror", importedBlockCount: 999 }
    ),
    false
  );

  // Equal sync mode breaks ties by highest importedBlockCount
  assert.equal(
    shouldPreferChannelImportCandidate(
      {
        imported: true,
        localChannelId: "ch-a",
        localChannelSlug: "a",
        localOwnerUsername: "alice",
        importedBlockCount: 12,
        lastSyncedAt: null,
        bridgeSyncMode: "pull_mirror",
      },
      { bridgeSyncMode: "pull_mirror", importedBlockCount: 24 }
    ),
    true
  );
});

test("Pass 78: Demo Mode lookupDemoLocalImports returns bridgeSyncMode and prefers active sync modes", async () => {
  const originalDemoEnv = process.env.LOC_AL_DEMO_DIR;
  const tmpDir = path.join(
    process.cwd(),
    ".loc-al-demo",
    `pass78-syncmode-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  );
  process.env.LOC_AL_DEMO_DIR = tmpDir;
  resetDemoStoreCacheForTests();

  try {
    const store = await ensureDemoStoreLoaded();
    const nowIso = new Date().toISOString();
    store.channels.push(
      {
        id: "demo-dup-none",
        ownerId: store.user.id,
        ownerUsername: store.user.username,
        ownerFullName: store.user.fullName,
        slug: "dup-none",
        title: "Dup None",
        descriptionMd: null,
        visibility: "closed",
        arenaChannelId: 8801,
        arenaSlug: "dup-channel",
        bridgeSyncMode: "none",
        lastSyncedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: "demo-dup-bi",
        ownerId: store.user.id,
        ownerUsername: store.user.username,
        ownerFullName: store.user.fullName,
        slug: "dup-bi",
        title: "Dup Bidirectional",
        descriptionMd: null,
        visibility: "closed",
        arenaChannelId: 8801,
        arenaSlug: "dup-channel",
        bridgeSyncMode: "bidirectional",
        lastSyncedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      }
    );

    const { channelsByArenaId } = await lookupDemoLocalImports({
      arenaChannelIds: [8801],
    });
    const resolved = channelsByArenaId.get(8801);
    assert.ok(resolved, "Expected demo local import lookup to resolve channel 8801");
    assert.equal(resolved.localChannelId, "demo-dup-bi");
    assert.equal(resolved.bridgeSyncMode, "bidirectional");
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

test("Pass 78: MirroredStatusBadge uses pure monochrome semantic tokens and formats sync modes cleanly", () => {
  const badgeSrc = readSrc("src/components/MirroredStatusBadge.tsx");
  assert.match(badgeSrc, /data-mirrored-badge="true"/);
  assert.match(badgeSrc, /text-arena-fg-muted/);
  assert.match(badgeSrc, /rounded-\[var\(--arena-radius-1\)\]/);
  assert.doesNotMatch(badgeSrc, /emerald-|arena-open-|--arena-muted/);

  assert.equal(formatMirroredStatusLabel("bidirectional"), "Mirrored · Bidirectional");
  assert.equal(formatMirroredStatusLabel("bidirectional", true), "Mirrored");
  assert.equal(formatMirroredStatusLabel("pull_mirror"), "Mirrored · Pull");
  assert.equal(formatMirroredStatusLabel("pull_mirror", true), "Mirrored");
  assert.equal(formatMirroredStatusLabel("none"), "Mirrored");
  assert.equal(formatMirroredStatusLabel(null), "Mirrored");
});

test("Pass 78: All 6 workspaces surface sync-mode status and mirror handlers invalidate following, groups, users, and search caches", () => {
  const groupWs = readSrc("src/components/GroupDetailWorkspace.tsx");
  const profileWs = readSrc("src/components/ProfileWorkspace.tsx");
  const followingWs = readSrc("src/components/FollowingWorkspace.tsx");
  const hubWs = readSrc("src/components/ArenaHubWorkspace.tsx");
  const channelHeader = readSrc("src/components/ChannelHeader.tsx");
  const searchWs = readSrc("src/components/SearchWorkspace.tsx");
  const mirrorBtn = readSrc("src/components/MirrorChannelButton.tsx");

  // Direct MirroredStatusBadge surfaces
  assert.match(profileWs, /<MirroredStatusBadge/);
  assert.match(hubWs, /<MirroredStatusBadge/);
  assert.match(channelHeader, /<MirroredStatusBadge/);
  assert.match(searchWs, /<MirroredStatusBadge/);

  // Embedded syncMode wiring in MirrorChannelButton across all 5 interactive workspaces
  for (const [name, src] of [
    ["GroupDetailWorkspace", groupWs],
    ["ProfileWorkspace", profileWs],
    ["FollowingWorkspace", followingWs],
    ["ArenaHubWorkspace", hubWs],
    ["ChannelHeader", channelHeader],
  ] as const) {
    assert.match(
      src,
      /syncMode=/,
      `Expected ${name} to pass syncMode into MirrorChannelButton`
    );
  }

  // Mirror & refresh handlers invalidate following, groups, users, and search route caches
  for (const [name, src] of [
    ["GroupDetailWorkspace", groupWs],
    ["ProfileWorkspace", profileWs],
    ["FollowingWorkspace", followingWs],
    ["ArenaHubWorkspace", hubWs],
    ["ChannelHeader", channelHeader],
    ["MirrorChannelButton", mirrorBtn],
  ] as const) {
    assert.match(
      src,
      /invalidateRouteCache\(["']\/api\/arena\/following["']\)/,
      `Expected ${name} to invalidate /api/arena/following`
    );
    assert.match(
      src,
      /invalidateRouteCache\(["']\/api\/arena\/groups["']\)/,
      `Expected ${name} to invalidate /api/arena/groups`
    );
    assert.match(
      src,
      /invalidateRouteCache\(["']\/api\/users["']\)/,
      `Expected ${name} to invalidate /api/users`
    );
    assert.match(
      src,
      /invalidateRouteCache\(["']\/api\/search["']\)/,
      `Expected ${name} to invalidate /api/search`
    );
  }
});
