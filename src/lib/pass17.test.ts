import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ARENA_ACTIVITY_GROUP_WINDOW_MS,
  groupArenaActivities,
  mergeUnifiedFeedItems,
} from "./unified-feed";
import type {
  ArenaFeedActivityItem,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
  FeedGroupItem,
} from "./types";

function makeRemoteBlock(
  arenaBlockId: number,
  overrides: Partial<BridgeRemoteBlockPreview> = {}
): BridgeRemoteBlockPreview {
  return {
    arenaBlockId,
    type: overrides.type ?? "Image",
    rawArenaType: overrides.rawArenaType ?? "Image",
    title: overrides.title ?? `Block ${arenaBlockId}`,
    descriptionMd: overrides.descriptionMd ?? null,
    contentMd: overrides.contentMd ?? null,
    sourceUrl: overrides.sourceUrl ?? null,
    previewImageUrl:
      overrides.previewImageUrl ?? `https://images.are.na/${arenaBlockId}.jpg`,
    thumbnailUrl:
      overrides.thumbnailUrl ?? `https://images.are.na/${arenaBlockId}-thumb.jpg`,
    attachmentFilename: overrides.attachmentFilename ?? null,
    attachmentContentType: overrides.attachmentContentType ?? null,
    attachmentFileSize: overrides.attachmentFileSize ?? null,
    embedHtml: overrides.embedHtml ?? null,
    authorName: overrides.authorName ?? "Ada Researcher",
    authorSlug: overrides.authorSlug ?? "ada-researcher",
    arenaUrl: overrides.arenaUrl ?? `https://www.are.na/block/${arenaBlockId}`,
    state: overrides.state ?? "available",
    position: overrides.position ?? null,
    pinned: overrides.pinned ?? false,
    updatedAt: overrides.updatedAt ?? "2026-12-12T12:00:00.000Z",
  };
}

function makeRemoteChannel(
  slug: string,
  ownerSlug = "ada-researcher",
  overrides: Partial<BridgeRemoteChannelPreview> = {}
): BridgeRemoteChannelPreview {
  return {
    arenaChannelId: overrides.arenaChannelId ?? 500,
    slug,
    title: overrides.title ?? slug,
    descriptionMd: overrides.descriptionMd ?? null,
    visibility: overrides.visibility ?? "open",
    ownerName: overrides.ownerName ?? ownerSlug,
    ownerSlug,
    blockCount: overrides.blockCount ?? 10,
    totalContents: overrides.totalContents ?? 10,
    arenaUrl:
      overrides.arenaUrl ?? `https://www.are.na/${ownerSlug}/${slug}`,
    updatedAt: overrides.updatedAt ?? "2026-12-12T12:00:00.000Z",
  };
}

function makeActivity(
  id: number,
  overrides: Partial<ArenaFeedActivityItem> = {}
): ArenaFeedActivityItem {
  const actorSlug = overrides.actor?.slug ?? "ada-researcher";
  const actorName = overrides.actor?.name ?? "Ada Researcher";
  return {
    id,
    kind: overrides.kind ?? "connected",
    actionLabel: overrides.actionLabel ?? "connected",
    createdAt: overrides.createdAt ?? "2026-12-12T12:00:00.000Z",
    actor: overrides.actor ?? {
      id: 42,
      name: actorName,
      slug: actorSlug,
      avatarUrl: null,
      initials: "AR",
    },
    block:
      overrides.block !== undefined ? overrides.block : makeRemoteBlock(id),
    targetChannel:
      overrides.targetChannel !== undefined
        ? overrides.targetChannel
        : makeRemoteChannel("archival-systems", actorSlug, {
            title: "Archival Systems",
          }),
    parentChannel: overrides.parentChannel ?? null,
    commentBody: overrides.commentBody ?? null,
    subjectLabel: overrides.subjectLabel ?? null,
    arenaUrl:
      overrides.arenaUrl ?? `https://www.are.na/${actorSlug}/archival-systems`,
  };
}

describe("Pass 17 — groupArenaActivities & unified feed ordering", () => {
  it("collapses consecutive same-actor, same-channel activities within 30 minutes", () => {
    const activities = [
      makeActivity(103, { createdAt: "2026-12-12T12:25:00.000Z" }),
      makeActivity(102, { createdAt: "2026-12-12T12:10:00.000Z" }),
      makeActivity(101, { createdAt: "2026-12-12T11:55:00.000Z" }),
    ];

    const groups = groupArenaActivities(activities);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].id, "103");
    assert.equal(groups[0].connectedCount, 3);
    assert.equal(groups[0].latestCreatedAt, "2026-12-12T12:25:00.000Z");
    assert.equal(groups[0].earliestCreatedAt, "2026-12-12T11:55:00.000Z");
    assert.deepEqual(
      groups[0].blocks.map((b) => b.arenaBlockId),
      [103, 102, 101]
    );
    assert.equal(groups[0].targetChannel?.slug, "archival-systems");
  });

  it("splits consecutive activities when gap exceeds 30 minutes", () => {
    assert.equal(ARENA_ACTIVITY_GROUP_WINDOW_MS, 30 * 60 * 1000);

    const activities = [
      makeActivity(202, { createdAt: "2026-12-12T13:00:00.000Z" }),
      makeActivity(201, { createdAt: "2026-12-12T12:29:00.000Z" }),
    ];

    const groups = groupArenaActivities(activities);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].connectedCount, 1);
    assert.equal(groups[1].connectedCount, 1);
    assert.equal(groups[0].blocks[0].arenaBlockId, 202);
    assert.equal(groups[1].blocks[0].arenaBlockId, 201);
  });

  it("splits when actor, target channel slug, or channel owner changes", () => {
    const activities = [
      makeActivity(304, {
        createdAt: "2026-12-12T12:20:00.000Z",
        actor: { id: 1, name: "Ada", slug: "ada", avatarUrl: null, initials: "A" },
        targetChannel: makeRemoteChannel("grids", "ada"),
      }),
      makeActivity(303, {
        createdAt: "2026-12-12T12:18:00.000Z",
        actor: { id: 1, name: "Ada", slug: "ada", avatarUrl: null, initials: "A" },
        targetChannel: makeRemoteChannel("grids", "other-owner"),
      }),
      makeActivity(302, {
        createdAt: "2026-12-12T12:15:00.000Z",
        actor: { id: 2, name: "Ben", slug: "ben", avatarUrl: null, initials: "B" },
        targetChannel: makeRemoteChannel("grids", "other-owner"),
      }),
      makeActivity(301, {
        createdAt: "2026-12-12T12:12:00.000Z",
        actor: { id: 2, name: "Ben", slug: "ben", avatarUrl: null, initials: "B" },
        targetChannel: makeRemoteChannel("typography", "other-owner"),
      }),
    ];

    const groups = groupArenaActivities(activities);
    assert.equal(groups.length, 4);
    assert.deepEqual(
      groups.map((g) => g.id),
      ["304", "303", "302", "301"]
    );
  });

  it("keeps ungrouped single-block actions and comments separate and deduplicates identical block IDs", () => {
    const dupBlock = makeRemoteBlock(900);
    const activities = [
      makeActivity(404, {
        createdAt: "2026-12-12T12:20:00.000Z",
        block: dupBlock,
      }),
      makeActivity(403, {
        createdAt: "2026-12-12T12:15:00.000Z",
        block: dupBlock,
      }),
      makeActivity(402, {
        createdAt: "2026-12-12T12:12:00.000Z",
        kind: "commented",
        actionLabel: "commented on",
        commentBody: "Love this reference.",
      }),
      makeActivity(401, {
        createdAt: "2026-12-12T12:10:00.000Z",
        targetChannel: null,
        subjectLabel: "Standalone block",
      }),
    ];

    const groups = groupArenaActivities(activities);
    assert.equal(groups.length, 3);
    assert.equal(groups[0].connectedCount, 2);
    assert.equal(groups[0].blocks.length, 1);
    assert.equal(groups[1].commentBody, "Love this reference.");
    assert.equal(groups[2].targetChannel, null);
    assert.equal(groups[2].blocks.length, 1);
  });

  it("merges grouped Are.na clusters with local groups newest-first and respects source filter", () => {
    const localGroups: FeedGroupItem[] = [
      {
        id: "loc-mid",
        actorUsername: "local",
        actorFullName: "Local Archivist",
        latestConnectedAt: "2026-12-12T12:15:00.000Z",
        connectedCount: 2,
        channel: {
          id: "ch-1",
          ownerUsername: "local",
          slug: "reference-grid",
          title: "Reference Grid",
          visibility: "closed",
          blockCount: 2,
        },
        blocks: [],
      },
    ];

    const arenaActivities = [
      makeActivity(503, { createdAt: "2026-12-12T12:30:00.000Z" }),
      makeActivity(502, { createdAt: "2026-12-12T12:20:00.000Z" }),
      makeActivity(501, {
        createdAt: "2026-12-12T11:00:00.000Z",
        targetChannel: makeRemoteChannel("older-board", "ada-researcher"),
      }),
    ];

    const allEntries = mergeUnifiedFeedItems(localGroups, arenaActivities, "all");
    assert.deepEqual(
      allEntries.map((e) => e.key),
      ["arena:503", "local:loc-mid", "arena:501"]
    );
    assert.equal(allEntries[0].source, "arena");
    if (allEntries[0].source === "arena") {
      assert.equal(allEntries[0].arenaGroup.connectedCount, 2);
      assert.equal(allEntries[0].arenaGroup.blocks.length, 2);
    }

    const networkOnly = mergeUnifiedFeedItems(
      localGroups,
      arenaActivities,
      "arena"
    );
    assert.deepEqual(
      networkOnly.map((e) => e.key),
      ["arena:503", "arena:501"]
    );

    const localOnly = mergeUnifiedFeedItems(localGroups, arenaActivities, "local");
    assert.deepEqual(
      localOnly.map((e) => e.key),
      ["local:loc-mid"]
    );
  });
});
