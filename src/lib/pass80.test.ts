import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  createDemoChannel,
  deleteDemoChannel,
  deleteDemoMirroredGroup,
  getDemoMirroredGroupBySlug,
  listDemoMirroredGroups,
  lookupDemoLocalImports,
  updateDemoMirroredGroupMode,
  upsertDemoArenaChannelAndBlocks,
  upsertDemoMirroredGroup,
} from "./demo-store";
import {
  buildGroupSyncJobId,
  normalizeGroupSyncLockKey,
} from "./sync-dedupe";
import { normalizeArenaGroupInput } from "./sync-engine";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

test("Pass 80: schema, migration, media auth, and media reclaim support mirrored groups", () => {
  const schema = readSrc("src/db/schema.ts");
  assert.match(schema, /export const mirroredGroups = pgTable\(\s*"mirrored_groups"/);
  assert.match(schema, /export const mirroredGroupChannels = pgTable\(\s*"mirrored_group_channels"/);
  assert.match(schema, /mirrored_groups_user_arena_group_unique_idx/);
  assert.match(schema, /mirrored_groups_avatar_path_idx/);

  const migrate = readSrc("src/db/migrate.ts");
  assert.match(migrate, /CREATE TABLE IF NOT EXISTS mirrored_groups/);
  assert.match(migrate, /CREATE TABLE IF NOT EXISTS mirrored_group_channels/);
  assert.match(migrate, /CREATE UNIQUE INDEX IF NOT EXISTS mirrored_groups_user_arena_group_unique_idx/);
  assert.match(migrate, /CREATE INDEX IF NOT EXISTS mirrored_groups_avatar_path_idx/);

  const mediaRoute = readSrc("src/app/api/media/[...key]/route.ts");
  assert.match(mediaRoute, /mirroredGroups/);
  assert.match(mediaRoute, /mirroredGroups\.avatarPath/);

  const mediaReclaim = readSrc("src/lib/media-reclaim.ts");
  assert.match(mediaReclaim, /mirroredGroups/);
  assert.match(mediaReclaim, /mirroredGroups\.avatarPath/);
});

test("Pass 80: worker-imported modules stay free of next/* and server-only imports", () => {
  const workerFiles = [
    "src/lib/sync-engine.ts",
    "src/lib/queue.ts",
    "src/lib/sync-dedupe.ts",
    "src/lib/media-reclaim.ts",
    "src/db/migrate.ts",
  ];
  for (const file of workerFiles) {
    const src = readSrc(file);
    assert.doesNotMatch(
      src,
      /from\s+["']next\//,
      `${file} must not import next/*`
    );
    assert.doesNotMatch(
      src,
      /["']server-only["']/,
      `${file} must not import server-only`
    );
  }
});

test("Pass 80: sync-engine delegates group channel mirroring to syncArenaChannel and hooks Autopilot", () => {
  const syncEngine = readSrc("src/lib/sync-engine.ts");
  assert.match(syncEngine, /export async function mirrorRemoteGroup\(/);
  assert.match(syncEngine, /export async function refreshMirroredGroupsForUser\(/);
  assert.match(syncEngine, /await syncArenaChannel\(\{/);
  assert.match(syncEngine, /await refreshMirroredGroupsForUser\(\{/);

  const worker = readSrc("src/worker/index.ts");
  assert.match(worker, /case "sync-group":/);
  assert.match(worker, /return mirrorRemoteGroup\(/);

  const queue = readSrc("src/lib/queue.ts");
  assert.match(queue, /export async function enqueueSyncGroup\(/);
  assert.match(queue, /export async function cancelQueuedSyncGroupJobs\(/);
});

test("Pass 80: normalizeArenaGroupInput and buildGroupSyncJobId normalize cleanly", () => {
  assert.equal(
    normalizeArenaGroupInput("https://www.are.na/group/design-research/"),
    "design-research"
  );
  assert.equal(
    normalizeArenaGroupInput("https://are.na/groups/architecture-club?tab=contents"),
    "architecture-club"
  );
  assert.equal(normalizeArenaGroupInput("group/typography-lab"), "typography-lab");
  assert.equal(normalizeArenaGroupInput("12345"), "12345");
  assert.equal(normalizeArenaGroupInput("   "), "");

  assert.equal(
    normalizeGroupSyncLockKey("https://www.are.na/group/My-Group/"),
    "my-group"
  );
  assert.equal(
    buildGroupSyncJobId("user-1", "My-Group"),
    "sync-group-user-1-my-group"
  );
});

test("Pass 80: group API routes enforce CSRF/auth, never delete on Are.na, and support offline fallback", () => {
  const mirrorRoute = readSrc("src/app/api/bridge/mirror-group/route.ts");
  assert.match(mirrorRoute, /isAllowedCookieOrigin\(request\)/);
  assert.match(mirrorRoute, /requireWriteActor\(request\)/);
  assert.match(mirrorRoute, /default\("pull_mirror"\)/);
  assert.match(mirrorRoute, /enqueueSyncGroup\(/);
  assert.match(mirrorRoute, /mirrorRemoteGroup\(/);

  const manageRoute = readSrc("src/app/api/sync/groups/[id]/route.ts");
  assert.match(manageRoute, /isAllowedCookieOrigin\(request\)/);
  assert.match(manageRoute, /session\.user\.isLocalOwner/);
  assert.match(manageRoute, /target\.userId !== session\.user\.id/);
  assert.match(manageRoute, /isSyntheticMirrorOwner/);
  assert.doesNotMatch(
    manageRoute,
    /client\.(groups|channels|blocks|connections)\.(delete|remove)/,
    "DELETE /api/sync/groups/[id] must never delete anything on Are.na"
  );

  const groupsListRoute = readSrc("src/app/api/arena/groups/route.ts");
  assert.match(groupsListRoute, /annotateRemoteLocalImports\(/);
  assert.match(groupsListRoute, /servedFromLocalCache:\s*true/);
  assert.match(groupsListRoute, /loadLocalMirroredArenaGroups/);

  const groupDetailRoute = readSrc("src/app/api/arena/groups/[slug]/route.ts");
  assert.match(groupDetailRoute, /annotateRemoteLocalImports\(\{[\s\S]*group,/);
  assert.match(groupDetailRoute, /servedFromLocalCache:\s*true/);
  assert.match(groupDetailRoute, /loadLocalMirroredGroupDetail/);
  assert.match(groupDetailRoute, /visibleChannelSql/);

  const followingRoute = readSrc("src/app/api/arena/following/route.ts");
  assert.match(followingRoute, /groups:\s*localGraph\.groups/);
  assert.match(followingRoute, /channels,\s*\n\s*groups,/);

  const syncStatusRoute = readSrc("src/app/api/sync/status/route.ts");
  assert.match(syncStatusRoute, /mirroredGroups:\s*mirroredGroupSummaries/);
  assert.match(syncStatusRoute, /mirroredGroups:\s*demoMirroredGroups/);
});

test("Pass 80: UI workspaces and Settings wire group mirror controls, badges, and offline banner", () => {
  const detailUi = readSrc("src/components/GroupDetailWorkspace.tsx");
  assert.match(detailUi, /\/api\/bridge\/mirror-group/);
  assert.match(detailUi, /Mirror Group/);
  assert.match(detailUi, /<MirroredStatusBadge/);
  assert.match(detailUi, /servedFromLocalCache/);

  const groupsUi = readSrc("src/components/GroupsWorkspace.tsx");
  assert.match(groupsUi, /\/api\/bridge\/mirror-group/);
  assert.match(groupsUi, /<MirroredStatusBadge/);
  assert.match(groupsUi, /servedFromLocalCache/);

  const followingUi = readSrc("src/components/FollowingWorkspace.tsx");
  assert.match(followingUi, /\/api\/bridge\/mirror-group/);
  assert.match(followingUi, /<MirroredStatusBadge/);

  const settingsUi = readSrc(
    "src/components/settings/AutopilotChannelsSection.tsx"
  );
  assert.match(settingsUi, /Mirrored Groups/);
  assert.match(settingsUi, /\/api\/sync\/groups\//);
  assert.match(settingsUi, /\/api\/bridge\/mirror-group/);
});

test("Pass 80: Demo-Mode mirrored groups CRUD and group-only channel cleanup preserve owned and shared channels", async () => {
  const suffix = `p80-${Date.now()}`;
  const ownedChannel = await createDemoChannel({
    title: `Owned Channel ${suffix}`,
    visibility: "open",
  });

  const externalOnly = await upsertDemoArenaChannelAndBlocks({
    channel: {
      arenaChannelId: 998001,
      slug: `ext-only-${suffix}`,
      title: `External Group Only ${suffix}`,
      descriptionMd: null,
      visibility: "open",
      ownerName: "External Curator",
      ownerSlug: "ext-curator",
      blockCount: 0,
      totalContents: 0,
      arenaUrl: `https://www.are.na/ext-curator/ext-only-${suffix}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    blocks: [],
    syncMode: "pull_mirror",
  });

  const externalShared = await upsertDemoArenaChannelAndBlocks({
    channel: {
      arenaChannelId: 998002,
      slug: `ext-shared-${suffix}`,
      title: `External Shared ${suffix}`,
      descriptionMd: null,
      visibility: "open",
      ownerName: "External Curator",
      ownerSlug: "ext-curator",
      blockCount: 0,
      totalContents: 0,
      arenaUrl: `https://www.are.na/ext-curator/ext-shared-${suffix}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    blocks: [],
    syncMode: "pull_mirror",
  });

  let groupAId: string | null = null;
  let groupBId: string | null = null;

  try {
    const groupA = await upsertDemoMirroredGroup({
      arenaGroupId: 778001,
      slug: `group-a-${suffix}`,
      name: `Group A ${suffix}`,
      ownerSlug: "ext-curator",
      ownerName: "External Curator",
      memberCount: 4,
      channelCount: 3,
      bridgeSyncMode: "pull_mirror",
      channelIds: [ownedChannel.id, externalOnly.channel.id, externalShared.channel.id],
    });
    groupAId = groupA.id;

    const groupB = await upsertDemoMirroredGroup({
      arenaGroupId: 778002,
      slug: `group-b-${suffix}`,
      name: `Group B ${suffix}`,
      ownerSlug: "ext-curator",
      ownerName: "External Curator",
      memberCount: 2,
      channelCount: 1,
      bridgeSyncMode: "pull_mirror",
      channelIds: [externalShared.channel.id],
    });
    groupBId = groupB.id;

    assert.equal(groupA.mirroredChannelCount, 3);
    assert.equal(groupA.bridgeSyncMode, "pull_mirror");

    const listed = await listDemoMirroredGroups();
    assert.ok(listed.summaries.some((g) => g.id === groupA.id));

    const lookup = await lookupDemoLocalImports({
      arenaGroupIds: [778001],
    });
    const annotated = lookup.groupsByArenaId.get(778001);
    assert.ok(annotated);
    assert.equal(annotated.imported, true);
    assert.equal(annotated.bridgeSyncMode, "pull_mirror");
    assert.equal(annotated.mirroredChannelCount, 3);

    const paused = await updateDemoMirroredGroupMode(groupA.id, "none");
    assert.ok(paused);
    assert.equal(paused.bridgeSyncMode, "none");

    const bySlug = await getDemoMirroredGroupBySlug(`group-a-${suffix}`);
    assert.ok(bySlug);
    assert.equal(bySlug.channels.length, 3);

    // Deleting Group A should remove `externalOnly`, preserve `ownedChannel` and `externalShared`
    const deletedA = await deleteDemoMirroredGroup(groupA.id);
    groupAId = null;
    assert.equal(deletedA.removed, true);
    assert.equal(deletedA.removedChannelsCount, 1);

    const bySlugB = await getDemoMirroredGroupBySlug(`group-b-${suffix}`);
    assert.ok(bySlugB);
    assert.equal(
      bySlugB.channels.length,
      1,
      "Shared external channel must remain linked to Group B"
    );

    // Cleanup Group B (which removes `externalShared` since it is now group-only)
    const deletedB = await deleteDemoMirroredGroup(groupB.id);
    groupBId = null;
    assert.equal(deletedB.removed, true);
    assert.equal(deletedB.removedChannelsCount, 1);
  } finally {
    if (groupAId) await deleteDemoMirroredGroup(groupAId).catch(() => {});
    if (groupBId) await deleteDemoMirroredGroup(groupBId).catch(() => {});
    // Verify owned channel survived group removal, then clean it up
    const ownedRemoved = await deleteDemoChannel(ownedChannel.id);
    assert.equal(
      ownedRemoved,
      true,
      "User-owned channel must never be deleted when removing a mirrored group"
    );
  }
});
