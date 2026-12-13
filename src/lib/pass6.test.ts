import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifySmartBlockInput,
  groupFeedEntries,
  type RawFeedConnectionRow,
} from "./feed-grouping";
import type { BlockSummary } from "./types";

function makeBlock(id: string, title = `Block ${id}`): BlockSummary {
  const now = "2026-12-11T12:00:00.000Z";
  return {
    id,
    authorId: "user-1",
    authorUsername: "local",
    authorFullName: "Local Archivist",
    type: "Text",
    origin: "local",
    title,
    descriptionMd: null,
    contentMd: `Note ${id}`,
    sourceUrl: null,
    embedHtml: null,
    altText: null,
    localFilePath: null,
    thumbFilePath: null,
    mimeType: null,
    fileSizeBytes: null,
    width: null,
    height: null,
    linkedChannelId: null,
    linkedChannel: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makeRow(
  overrides: Partial<RawFeedConnectionRow> & {
    connectionId: string;
    blockId?: string;
  }
): RawFeedConnectionRow {
  const blockId = overrides.blockId ?? `blk-${overrides.connectionId}`;
  return {
    connectionId: overrides.connectionId,
    connectedAt: overrides.connectedAt ?? "2026-12-11T12:00:00.000Z",
    actorUsername: overrides.actorUsername ?? "local",
    actorFullName: overrides.actorFullName ?? "Local Archivist",
    channelId: overrides.channelId ?? "chan-1",
    channelSlug: overrides.channelSlug ?? "swiss-grids",
    channelTitle: overrides.channelTitle ?? "Swiss Grids",
    channelVisibility: overrides.channelVisibility ?? "closed",
    channelOwnerUsername: overrides.channelOwnerUsername ?? "local",
    channelBlockCount: overrides.channelBlockCount ?? 12,
    channelArenaId: overrides.channelArenaId ?? null,
    block: overrides.block ?? makeBlock(blockId),
  };
}

describe("groupFeedEntries", () => {
  it("clusters consecutive same-channel connections within 6 hours", () => {
    const rows = [
      makeRow({
        connectionId: "c1",
        connectedAt: "2026-12-11T12:00:00.000Z",
      }),
      makeRow({
        connectionId: "c2",
        connectedAt: "2026-12-11T10:30:00.000Z",
      }),
      makeRow({
        connectionId: "c3",
        connectedAt: "2026-12-11T08:00:00.000Z",
      }),
    ];

    const groups = groupFeedEntries(rows);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].connectedCount, 3);
    assert.equal(groups[0].blocks.length, 3);
    assert.equal(groups[0].channel.title, "Swiss Grids");
  });

  it("splits into separate groups when gap exceeds 6 hours", () => {
    const rows = [
      makeRow({
        connectionId: "c1",
        connectedAt: "2026-12-11T18:00:00.000Z",
      }),
      makeRow({
        connectionId: "c2",
        connectedAt: "2026-12-11T10:00:00.000Z",
      }),
    ];

    const groups = groupFeedEntries(rows);
    assert.equal(groups.length, 2);
    assert.equal(groups[0].connectedCount, 1);
    assert.equal(groups[1].connectedCount, 1);
  });

  it("splits groups when channel or actor changes", () => {
    const rows = [
      makeRow({
        connectionId: "c1",
        channelId: "chan-a",
        channelTitle: "Channel A",
      }),
      makeRow({
        connectionId: "c2",
        channelId: "chan-b",
        channelTitle: "Channel B",
      }),
      makeRow({
        connectionId: "c3",
        channelId: "chan-b",
        channelTitle: "Channel B",
        actorUsername: "guest",
      }),
    ];

    const groups = groupFeedEntries(rows);
    assert.equal(groups.length, 3);
    assert.equal(groups[0].channel.title, "Channel A");
    assert.equal(groups[1].actorUsername, "local");
    assert.equal(groups[2].actorUsername, "guest");
  });

  it("caps preview blocks per group at 8 while tracking full connectedCount", () => {
    const rows = Array.from({ length: 12 }, (_, idx) =>
      makeRow({
        connectionId: `c${idx}`,
        blockId: `b${idx}`,
        connectedAt: new Date(
          Date.parse("2026-12-11T12:00:00.000Z") - idx * 60_000
        ).toISOString(),
      })
    );

    const groups = groupFeedEntries(rows);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].connectedCount, 12);
    assert.equal(groups[0].blocks.length, 8);
  });

  it("respects maxGroups limit", () => {
    const rows = Array.from({ length: 10 }, (_, idx) =>
      makeRow({
        connectionId: `c${idx}`,
        channelId: `chan-${idx}`,
        channelTitle: `Channel ${idx}`,
      })
    );

    const groups = groupFeedEntries(rows, 4);
    assert.equal(groups.length, 4);
  });
});

describe("classifySmartBlockInput", () => {
  it("returns empty for blank or whitespace-only input", () => {
    assert.deepEqual(classifySmartBlockInput("   \n\t "), { kind: "empty" });
  });

  it("detects single http and https URLs", () => {
    const httpsResult = classifySmartBlockInput("  https://are.na/local  ");
    assert.equal(httpsResult.kind, "url");
    if (httpsResult.kind === "url") {
      assert.equal(httpsResult.url, "https://are.na/local");
    }

    const httpResult = classifySmartBlockInput("http://example.org/essay");
    assert.equal(httpResult.kind, "url");
  });

  it("treats URLs with accompanying notes or newlines as Markdown text", () => {
    const res = classifySmartBlockInput(
      "Great reference:\nhttps://are.na/local"
    );
    assert.equal(res.kind, "text");
    if (res.kind === "text") {
      assert.match(res.contentMd, /Great reference/);
    }
  });

  it("rejects non-http protocols like javascript: and treats as plain text", () => {
    const res = classifySmartBlockInput("javascript:alert(1)");
    assert.equal(res.kind, "text");
  });
});
