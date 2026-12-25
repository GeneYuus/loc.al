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
  resetDemoStoreCacheForTests,
  upsertDemoChannelCollaborator,
} from "./demo-store";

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

  // Shared MirrorChannelButton renders small inline Mirrored badge and refresh helper
  assert.match(mirrorBtn, /data-mirrored-badge="true"/);
  assert.match(mirrorBtn, /<span>Mirrored<\/span>/);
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
