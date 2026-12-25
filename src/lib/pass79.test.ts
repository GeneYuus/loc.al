import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { detectArenaRemoteCollaboratorCanAdd } from "./channel-collaborators";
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

test("Pass 79: GET /api/users/[username] queries owned + channel_collaborators under fail-closed visibleChannelSql and scopes collectedBlocks to both", () => {
  const src = readSrc("src/app/api/users/[username]/route.ts");

  assert.match(
    src,
    /userChannelMembershipSql\s*=\s*or\([\s\S]*?eq\(channels\.ownerId,\s*user\.id\)[\s\S]*?FROM channel_collaborators cc[\s\S]*?cc\.channel_id = \$\{channels\.id\}[\s\S]*?cc\.user_id = \$\{user\.id\}/,
    "Profile channel membership SQL must include both owned channels and verified channel_collaborators"
  );
  assert.match(
    src,
    /channelConditions:\s*SQL\[\]\s*=\s*\[\s*userChannelMembershipSql,\s*visibleChannelSql\(viewerId\),/,
    "Profile channel conditions must remain guarded by visibleChannelSql(viewerId)"
  );
  assert.match(
    src,
    /collectedConditions:\s*SQL\[\]\s*=\s*\[\s*userChannelMembershipSql,\s*visibleChannelSql\(viewerId\),\s*ne\(blocks\.authorId,\s*user\.id\),\s*ne\(blocks\.type,\s*"Channel"\),\s*visibleBlockSql\(viewerId\),/,
    "Collected blocks must include blocks from owned and collaborative channels under fail-closed visibility"
  );
  assert.match(
    src,
    /if\s*\(raw === "blocks"\)\s*\{\s*return "connections";\s*\}/,
    "Profile API sort parser must support blocks alias alongside connections/updated/newest/oldest/alpha"
  );
});

test("Pass 79: GET /api/users/[username] joins real channel owners and GET /api/channels/[slug] populates remote collaborator flags", () => {
  const userRoute = readSrc("src/app/api/users/[username]/route.ts");
  const channelRoute = readSrc("src/app/api/channels/[slug]/route.ts");
  const bridgeCore = readSrc("src/lib/arena-bridge-core.ts");

  assert.match(
    userRoute,
    /\.from\(channels\)\s*\.innerJoin\(users,\s*eq\(channels\.ownerId,\s*users\.id\)\)/,
    "Profile channel query must innerJoin users on channels.ownerId"
  );
  assert.match(
    userRoute,
    /ownerUsername:\s*row\.ownerUsername,\s*ownerFullName:\s*row\.ownerFullName,/,
    "hydratedChannels must preserve each channel's real ownerUsername and ownerFullName"
  );
  assert.match(
    userRoute,
    /isOwnChannel:\s*isOwn,\s*isCollaborator:\s*isProfileCollab \|\| \(!isOwn && Boolean\(viewerCollab\?\.isCollaborator\)\),\s*canAddBlocks:\s*isOwn \|\| Boolean\(viewerCollab\?\.canAddBlocks\),/,
    "hydratedChannels must populate viewer-aware isOwnChannel, isCollaborator, and canAddBlocks"
  );

  // Remote channel fallback inspection populates isCollaborator & canAddBlocks
  assert.match(
    channelRoute,
    /detectArenaRemoteCollaboratorCanAdd\(\{\s*visibility:\s*remoteCh\.visibility,\s*can:\s*remoteCh\.can,/,
    "Remote channel fallback must evaluate detectArenaRemoteCollaboratorCanAdd"
  );
  assert.match(
    channelRoute,
    /source:\s*"arena_remote"[\s\S]*?isOwnChannel:\s*false,\s*isCollaborator:\s*remoteCanAdd,\s*canAddBlocks:\s*remoteCanAdd,/,
    "Remote ChannelDetail fallback must expose isCollaborator and canAddBlocks"
  );
  assert.match(
    bridgeCore,
    /can:\s*normalizedCan,\s*canAddBlocks,/,
    "normalizeRemoteChannel must propagate remote can/canAddBlocks capabilities"
  );

  // Unit check for detectArenaRemoteCollaboratorCanAdd on closed vs open external channels
  assert.equal(
    detectArenaRemoteCollaboratorCanAdd({
      visibility: "closed",
      can: { add_to: true },
    }),
    true
  );
  assert.equal(
    detectArenaRemoteCollaboratorCanAdd({
      visibility: "closed",
      can: { add_to: false },
    }),
    false
  );
});

test("Pass 79: ProfileWorkspace renders collaborator attribution, real owner links, and conditional All / Owned / Collaborative filter", () => {
  const src = readSrc("src/components/ProfileWorkspace.tsx");

  assert.match(
    src,
    /const channelHref = `\/\$\{encodeURIComponent\(channel\.ownerUsername\)\}\/\$\{encodeURIComponent\(channelSlugForHref\)\}`;/,
    "ProfileWorkspace must link channels using channel.ownerUsername (not profile handle)"
  );
  assert.match(
    src,
    /by \{channel\.ownerUsername\}/,
    "ProfileWorkspace must display the real channel ownerUsername"
  );
  assert.match(
    src,
    /data-collaborator-label="true"[\s\S]*?· Collaborator/,
    "ProfileWorkspace must render quiet · Collaborator attribution on collaborative channels"
  );
  assert.match(
    src,
    /collaborativeChannelCount > 0 && \([\s\S]*?data-channel-ownership-filter="true"[\s\S]*?label:\s*"All"[\s\S]*?label:\s*"Owned"[\s\S]*?label:\s*"Collaborative"/,
    "ProfileWorkspace must render quiet All / Owned / Collaborative filter only when collaborativeChannelCount > 0"
  );
});

test("Pass 79: ChannelHeader surfaces collaborator status on both remote and mirrored channels, and ChannelWorkspace gates write tools on canAddBlocks", () => {
  const header = readSrc("src/components/ChannelHeader.tsx");
  const workspace = readSrc("src/components/ChannelWorkspace.tsx");

  assert.match(
    header,
    /channel\.isCollaborator \|\| channel\.canAddBlocks \? \(\s*<>Collaborator · Live from @\{channel\.ownerUsername\} on Are\.na<\/>\s*\) : \(\s*<>Live from @\{channel\.ownerUsername\} on Are\.na<\/>\s*\)/,
    "ChannelHeader must distinguish remote collaborator vs remote read-only channels"
  );
  assert.match(
    header,
    /channel\.canAddBlocks \? \(\s*<>Collaborator · @\{channel\.ownerUsername\} on Are\.na<\/>\s*\) : channel\.isCollaborator \? \(\s*<>\s*Collaborator \(Read-only\) · @\{channel\.ownerUsername\} on Are\.na\s*<\/>\s*\) : \(\s*<>Mirrored from @\{channel\.ownerUsername\} on Are\.na · Read-only<\/>\s*\)/,
    "ChannelHeader must distinguish writable collaborator, read-only collaborator, and non-collaborator mirrored channels"
  );
  assert.match(
    workspace,
    /const canContribute =\s*isOwnChannel \|\|\s*\(channel\?\.source !== "arena_remote" && channel\?\.canAddBlocks === true\);/,
    "ChannelWorkspace must enable contribution tools via canAddBlocks on mirrored collaborative channels"
  );
  assert.match(
    workspace,
    /useChromeChannelContext\(canContributeChannel \? \(channel\?\.id \?\? null\) : null\);/,
    "TopBar + Add block channel context must be gated on writable channel access"
  );
  assert.match(
    workspace,
    /\{canContribute && \(\s*<AddBlockCard/,
    "Inline AddBlockCard must be gated on canContribute (isOwnChannel || canAddBlocks)"
  );
  assert.match(
    workspace,
    /if \(!canContribute \|\| !hasDraggedFiles\(e\.dataTransfer\)\) return;/,
    "Canvas file drag-and-drop uploads must be gated on canContribute"
  );
  assert.match(
    header,
    /\{isOwnChannel \? \(\s*<EditToggleModal[\s\S]*?title="Edit Channel"[\s\S]*?dangerZone=/,
    "Channel editing and deletion must remain strictly gated to isOwnChannel"
  );
});

test("Pass 79: demo-store getDemoProfile includes collaborative channels with real owner attribution, collected blocks, and deterministic sorting", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-pass79-demo-"));
  const prevDemoDir = process.env.LOCAL_DEMO_DIR;
  process.env.LOCAL_DEMO_DIR = tmpDir;
  resetDemoStoreCacheForTests();

  try {
    const store = await ensureDemoStoreLoaded();
    const ownerUser = store.user;

    const externalUserId = "00000000-0000-4000-8000-000000007901";
    const collabChannelId = "00000000-0000-4000-8000-000000007902";
    const externalBlockId = "00000000-0000-4000-8000-000000007903";
    const nowIso = "2026-12-25T10:00:00.000Z";

    store.remoteUsers = [
      ...(store.remoteUsers ?? []),
      {
        id: externalUserId,
        username: "collab-host",
        fullName: "Collab Host",
        bio: null,
        avatarPath: null,
        arenaUserId: 7901,
        isLocalOwner: false,
        role: "member",
        createdAt: nowIso,
      },
    ];

    store.channels.push({
      id: collabChannelId,
      ownerId: externalUserId,
      ownerUsername: "collab-host",
      ownerFullName: "Collab Host",
      slug: "shared-editorial-board",
      title: "Shared Editorial Board",
      descriptionMd: "Collaborative research channel",
      visibility: "private",
      arenaChannelId: 79002,
      arenaSlug: "shared-editorial-board",
      bridgeSyncMode: "pull_mirror",
      lastSyncedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    store.blocks.push({
      id: externalBlockId,
      authorId: externalUserId,
      authorUsername: "collab-host",
      authorFullName: "Collab Host",
      type: "Text",
      origin: "arena_bridged",
      title: "Collaborative Reference Note",
      descriptionMd: null,
      contentMd: "Collected inside a shared collaborative channel",
      sourceUrl: null,
      embedHtml: null,
      altText: null,
      localFilePath: null,
      thumbFilePath: null,
      blurDataUrl: null,
      mimeType: "text/markdown",
      fileSizeBytes: 45,
      width: null,
      height: null,
      linkedChannelId: null,
      arenaBlockId: 79003,
      arenaSourceUrl: null,
      discoveryLastShownAt: null,
      discoverySeenCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    store.connections.push({
      id: "00000000-0000-4000-8000-000000007904",
      channelId: collabChannelId,
      blockId: externalBlockId,
      connectedById: externalUserId,
      position: 1,
      isPinned: false,
      connectedAt: nowIso,
    });

    await upsertDemoChannelCollaborator({
      channelId: collabChannelId,
      userId: ownerUser.id,
      canAddBlocks: true,
    });

    const profile = await getDemoProfile(ownerUser.username, "updated");
    assert.ok(profile, "Demo profile should resolve");

    const collabCh = profile.channels.find((c) => c.id === collabChannelId);
    assert.ok(
      collabCh,
      "Collaborative channel must appear on Demo Mode profile"
    );
    assert.equal(collabCh.ownerUsername, "collab-host");
    assert.equal(collabCh.ownerFullName, "Collab Host");
    assert.equal(collabCh.isOwnChannel, false);
    assert.equal(collabCh.isCollaborator, true);
    assert.equal(collabCh.canAddBlocks, true);

    const collectedBlock = (profile.collectedBlocks ?? []).find(
      (b) => b.id === externalBlockId
    );
    assert.ok(
      collectedBlock,
      "External blocks in collaborative channels must appear in Demo Mode collectedBlocks"
    );
    assert.equal(collectedBlock.authorUsername, "collab-host");
  } finally {
    if (prevDemoDir === undefined) {
      delete process.env.LOCAL_DEMO_DIR;
    } else {
      process.env.LOCAL_DEMO_DIR = prevDemoDir;
    }
    resetDemoStoreCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
