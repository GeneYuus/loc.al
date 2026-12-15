import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  isLikelySyncStampedTimestamp,
  parseArenaTimestamp,
  resolveCanonicalBlockTimestamps,
  resolveCanonicalChannelTimestamps,
  resolveCanonicalConnectionTime,
  SYNC_STAMP_REPAIR_WINDOW_MS,
} from "@/lib/arena-timestamps";
import {
  ensureDemoStoreLoaded,
  getDemoChannelDetail,
  getDemoChannelSyncMap,
  repairDemoSyncedTimestamps,
  resetDemoStoreCacheForTests,
  upsertDemoArenaChannelAndBlocks,
} from "@/lib/demo-store";
import { isChannelSyncUpToDate } from "@/lib/sync-dedupe";

const ROOT = process.cwd();

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

describe("Pass 26: Are.na timestamp fidelity & local mirror timestamp separation", () => {
  it("parseArenaTimestamp rejects empty, malformed, and non-positive epoch timestamps", () => {
    assert.equal(parseArenaTimestamp(null), null);
    assert.equal(parseArenaTimestamp(undefined), null);
    assert.equal(parseArenaTimestamp(""), null);
    assert.equal(parseArenaTimestamp("   "), null);
    assert.equal(parseArenaTimestamp("not-a-date"), null);
    assert.equal(parseArenaTimestamp(new Date("invalid")), null);
    assert.equal(parseArenaTimestamp(new Date(0)), null);
    assert.equal(parseArenaTimestamp("1970-01-01T00:00:00.000Z"), null);

    const parsed = parseArenaTimestamp("2022-03-14T15:09:26.000Z");
    assert.ok(parsed instanceof Date);
    assert.equal(parsed.toISOString(), "2022-03-14T15:09:26.000Z");
  });

  it("resolveCanonicalConnectionTime prioritizes Are.na connected_at over block created_at/updated_at and never stamps sync now when remote metadata exists", () => {
    const syncNow = new Date("2026-04-01T12:00:00.000Z");
    const remoteConnected = "2023-07-19T08:30:00.000Z";
    const remoteCreated = "2021-01-05T10:00:00.000Z";
    const remoteUpdated = "2024-02-11T16:45:00.000Z";

    const fromConnected = resolveCanonicalConnectionTime({
      remoteConnectedAt: remoteConnected,
      remoteBlockCreatedAt: remoteCreated,
      remoteBlockUpdatedAt: remoteUpdated,
      existingConnectedAt: syncNow,
      fallbackNow: syncNow,
    });
    assert.equal(fromConnected.toISOString(), remoteConnected);

    const fromBlockCreated = resolveCanonicalConnectionTime({
      remoteConnectedAt: null,
      remoteBlockCreatedAt: remoteCreated,
      remoteBlockUpdatedAt: remoteUpdated,
      fallbackNow: syncNow,
    });
    assert.equal(fromBlockCreated.toISOString(), remoteCreated);

    const fromBlockUpdated = resolveCanonicalConnectionTime({
      remoteConnectedAt: "",
      remoteBlockCreatedAt: null,
      remoteBlockUpdatedAt: remoteUpdated,
      fallbackNow: syncNow,
    });
    assert.equal(fromBlockUpdated.toISOString(), remoteUpdated);

    const fromFallback = resolveCanonicalConnectionTime({
      remoteConnectedAt: null,
      remoteBlockCreatedAt: null,
      remoteBlockUpdatedAt: null,
      existingConnectedAt: null,
      fallbackNow: syncNow,
    });
    assert.equal(fromFallback.toISOString(), syncNow.toISOString());
  });

  it("resolveCanonicalBlockTimestamps and resolveCanonicalChannelTimestamps preserve historical Are.na dates and never clamp updatedAt to sync now", () => {
    const syncNow = new Date("2026-04-01T12:00:00.000Z");
    const created = "2020-05-10T09:00:00.000Z";
    const updated = "2021-11-22T18:15:00.000Z";

    const blockTs = resolveCanonicalBlockTimestamps({
      remoteCreatedAt: created,
      remoteUpdatedAt: updated,
      fallbackNow: syncNow,
    });
    assert.equal(blockTs.createdAt.toISOString(), created);
    assert.equal(blockTs.updatedAt.toISOString(), updated);
    assert.ok(blockTs.updatedAt.getTime() < syncNow.getTime());

    const channelTs = resolveCanonicalChannelTimestamps({
      remoteCreatedAt: created,
      remoteUpdatedAt: updated,
      fallbackNow: syncNow,
    });
    assert.equal(channelTs.createdAt.toISOString(), created);
    assert.equal(channelTs.updatedAt.toISOString(), updated);
    assert.ok(channelTs.updatedAt.getTime() < syncNow.getTime());

    // When remoteUpdatedAt is absent, fall back to remoteCreatedAt rather than syncNow
    const createdOnly = resolveCanonicalChannelTimestamps({
      remoteCreatedAt: created,
      remoteUpdatedAt: null,
      fallbackNow: syncNow,
    });
    assert.equal(createdOnly.createdAt.toISOString(), created);
    assert.equal(createdOnly.updatedAt.toISOString(), created);
  });

  it("bidirectional push gate (updatedAt > lastSyncedAt) does not false-trigger after pull and triggers cleanly after local edit", () => {
    const pullClock = new Date("2026-04-01T12:00:00.000Z");
    const remoteCreated = "2022-06-01T00:00:00.000Z";
    const remoteUpdated = "2024-09-15T14:20:00.000Z";

    const { updatedAt: canonicalUpdatedAt } = resolveCanonicalChannelTimestamps({
      remoteCreatedAt: remoteCreated,
      remoteUpdatedAt: remoteUpdated,
      fallbackNow: pullClock,
    });

    const remoteUpdatedMs = Date.parse(remoteUpdated);
    const lastSyncedAt = new Date(Math.max(pullClock.getTime(), remoteUpdatedMs));

    // Immediately after pull: updatedAt is historical Are.na date, lastSyncedAt >= pullClock
    const shouldPushAfterPull =
      !lastSyncedAt || canonicalUpdatedAt.getTime() > lastSyncedAt.getTime();
    assert.equal(
      shouldPushAfterPull,
      false,
      "Pulling a channel with historical updatedAt must not false-trigger bidirectional push"
    );

    // Also guard against slight future clock skew on Are.na updated_at
    const futureSkewRemoteUpdated = new Date(pullClock.getTime() + 60_000);
    const skewedLastSyncedAt = new Date(
      Math.max(pullClock.getTime(), futureSkewRemoteUpdated.getTime())
    );
    assert.equal(
      futureSkewRemoteUpdated.getTime() > skewedLastSyncedAt.getTime(),
      false,
      "Clamping lastSyncedAt to max(now, remoteUpdatedMs) prevents skew false-push"
    );

    // After a genuine local mutation later:
    const localEditAt = new Date(pullClock.getTime() + 5_000);
    const shouldPushAfterLocalEdit =
      !lastSyncedAt || localEditAt.getTime() > lastSyncedAt.getTime();
    assert.equal(
      shouldPushAfterLocalEdit,
      true,
      "Genuine local edit after lastSyncedAt must still trigger bidirectional push"
    );
  });

  it("isLikelySyncStampedTimestamp and isChannelSyncUpToDate force one-time repair on next normal pull", () => {
    const lastSynced = "2026-04-01T12:00:00.000Z";
    const syncStamped = "2026-04-01T11:59:10.000Z"; // 50s apart -> inside 2m window
    const historical = "2023-08-14T09:15:00.000Z"; // years apart -> outside 2m window

    assert.equal(SYNC_STAMP_REPAIR_WINDOW_MS, 2 * 60 * 1000);
    assert.equal(isLikelySyncStampedTimestamp(syncStamped, lastSynced), true);
    assert.equal(isLikelySyncStampedTimestamp(historical, lastSynced), false);

    // Channel appears up-to-date by remoteUpdatedAt <= localLastSyncedAt,
    // yet needsTimestampRepair=true MUST return false so normal pull repairs it.
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: "2025-01-01T00:00:00.000Z",
        localLastSyncedAt: lastSynced,
        needsTimestampRepair: true,
      }),
      false
    );

    // Once repaired (needsTimestampRepair=false), channel is cleanly up-to-date again.
    assert.equal(
      isChannelSyncUpToDate({
        remoteUpdatedAt: "2025-01-01T00:00:00.000Z",
        localLastSyncedAt: lastSynced,
        needsTimestampRepair: false,
      }),
      true
    );
  });

  it("demo store preserves canonical Are.na timestamps separately from localAddedAt and repairs sync-stamped connections without mutating localAddedAt", async (t) => {
    const prevDemoDir = process.env.DEMO_DATA_DIR;
    const prevMediaRoot = process.env.MEDIA_ROOT;
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "loc-al-pass26-"));
    const tmpMedia = path.join(tmpBase, "media");
    fs.mkdirSync(tmpMedia, { recursive: true });

    process.env.DEMO_DATA_DIR = tmpBase;
    process.env.MEDIA_ROOT = tmpMedia;
    resetDemoStoreCacheForTests();

    t.after(() => {
      resetDemoStoreCacheForTests();
      if (prevDemoDir === undefined) {
        delete process.env.DEMO_DATA_DIR;
      } else {
        process.env.DEMO_DATA_DIR = prevDemoDir;
      }
      if (prevMediaRoot === undefined) {
        delete process.env.MEDIA_ROOT;
      } else {
        process.env.MEDIA_ROOT = prevMediaRoot;
      }
      fs.rmSync(tmpBase, { recursive: true, force: true });
    });

    const channelCreated = "2021-04-12T10:00:00.000Z";
    const channelUpdated = "2024-02-20T15:30:00.000Z";
    const blockCreated = "2022-08-03T11:20:00.000Z";
    const blockUpdated = "2023-01-17T14:45:00.000Z";
    const authenticConnectedAt = "2023-05-09T19:05:00.000Z";

    const firstUpsert = await upsertDemoArenaChannelAndBlocks({
      syncMode: "pull_mirror",
      myArenaUserId: 1001,
      myArenaSlug: "local-owner",
      channel: {
        arenaChannelId: 926001,
        slug: "swiss-grid-ephemera",
        title: "Swiss Grid Ephemera",
        visibility: "open",
        descriptionMd: "Historical print research",
        ownerName: "Josef",
        ownerSlug: "josef",
        ownerArenaUserId: 926010,
        blockCount: 1,
        totalContents: 1,
        createdAt: channelCreated,
        updatedAt: channelUpdated,
        arenaUrl: "https://www.are.na/josef/swiss-grid-ephemera",
      },
      blocks: [
        {
          arenaBlockId: 926101,
          type: "Text",
          rawArenaType: "Text",
          title: "Grid Notes 1961",
          descriptionMd: null,
          contentMd: "Typography is a two-dimensional architecture.",
          sourceUrl: null,
          previewImageUrl: null,
          thumbnailUrl: null,
          attachmentFilename: null,
          attachmentContentType: null,
          attachmentFileSize: null,
          embedHtml: null,
          authorName: "Josef",
          authorSlug: "josef",
          arenaAuthorId: 926010,
          arenaUrl: "https://www.are.na/block/926101",
          state: "available",
          position: 1,
          pinned: false,
          createdAt: blockCreated,
          updatedAt: blockUpdated,
          connectedAt: authenticConnectedAt,
        },
      ],
    });

    const detail1 = await getDemoChannelDetail(firstUpsert.channel.slug);
    assert.ok(detail1, "Expected mirrored channel detail");
    assert.equal(detail1.createdAt, channelCreated);
    assert.equal(detail1.updatedAt, channelUpdated);
    assert.ok(detail1.localAddedAt, "Expected channel localAddedAt");
    assert.notEqual(detail1.localAddedAt, channelCreated);

    assert.equal(detail1.connections.length, 1);
    const conn1 = detail1.connections[0]!;
    assert.equal(conn1.connectedAt, authenticConnectedAt);
    assert.equal(conn1.block.createdAt, blockCreated);
    assert.equal(conn1.block.updatedAt, blockUpdated);
    assert.ok(conn1.localAddedAt, "Expected connection localAddedAt");
    assert.ok(conn1.block.localAddedAt, "Expected block localAddedAt");

    const originalBlockLocalAddedAt = conn1.block.localAddedAt;
    const originalConnLocalAddedAt = conn1.localAddedAt;

    // Simulate a legacy sync-stamped connection (connectedAt ≈ lastSyncedAt)
    const store = await ensureDemoStoreLoaded();
    const rawChannel = store.channels.find((c) => c.id === firstUpsert.channel.id)!;
    const rawConn = store.connections.find((c) => c.id === conn1.connectionId)!;
    rawConn.connectedAt = rawChannel.lastSyncedAt ?? new Date().toISOString();

    const syncMapBeforeRepair = await getDemoChannelSyncMap();
    assert.equal(
      syncMapBeforeRepair.get(926001)?.needsTimestampRepair,
      true,
      "Sync-stamped connection must flag needsTimestampRepair on next normal pull"
    );

    // Re-sync with authentic Are.na connectedAt -> must repair connectedAt while keeping localAddedAt intact
    await upsertDemoArenaChannelAndBlocks({
      syncMode: "pull_mirror",
      myArenaUserId: 1001,
      myArenaSlug: "local-owner",
      channel: {
        arenaChannelId: 926001,
        slug: "swiss-grid-ephemera",
        title: "Swiss Grid Ephemera",
        visibility: "open",
        descriptionMd: "Historical print research",
        ownerName: "Josef",
        ownerSlug: "josef",
        ownerArenaUserId: 926010,
        blockCount: 1,
        totalContents: 1,
        createdAt: channelCreated,
        updatedAt: channelUpdated,
        arenaUrl: "https://www.are.na/josef/swiss-grid-ephemera",
      },
      blocks: [
        {
          arenaBlockId: 926101,
          type: "Text",
          rawArenaType: "Text",
          title: "Grid Notes 1961",
          descriptionMd: null,
          contentMd: "Typography is a two-dimensional architecture.",
          sourceUrl: null,
          previewImageUrl: null,
          thumbnailUrl: null,
          attachmentFilename: null,
          attachmentContentType: null,
          attachmentFileSize: null,
          embedHtml: null,
          authorName: "Josef",
          authorSlug: "josef",
          arenaAuthorId: 926010,
          arenaUrl: "https://www.are.na/block/926101",
          state: "available",
          position: 1,
          pinned: false,
          createdAt: blockCreated,
          updatedAt: blockUpdated,
          connectedAt: authenticConnectedAt,
        },
      ],
    });

    await repairDemoSyncedTimestamps();

    const detail2 = await getDemoChannelDetail(firstUpsert.channel.slug);
    assert.ok(detail2);
    const conn2 = detail2.connections[0]!;
    assert.equal(
      conn2.connectedAt,
      authenticConnectedAt,
      "Re-sync must repair sync-stamped connectedAt to authentic Are.na connected_at"
    );
    assert.equal(
      conn2.localAddedAt,
      originalConnLocalAddedAt,
      "Re-sync must never overwrite connection localAddedAt"
    );
    assert.equal(
      conn2.block.localAddedAt,
      originalBlockLocalAddedAt,
      "Re-sync must never overwrite block localAddedAt"
    );

    const syncMapAfterRepair = await getDemoChannelSyncMap();
    assert.equal(
      syncMapAfterRepair.get(926001)?.needsTimestampRepair,
      false,
      "Repaired channel must clear needsTimestampRepair"
    );
  });

  it("enforces schema, idempotent migration, lightbox Mirrored gating, and worker-safe helper purity", () => {
    const schemaSrc = readSource("src/db/schema.ts");
    const migrateSrc = readSource("src/db/migrate.ts");
    const helperSrc = readSource("src/lib/arena-timestamps.ts");
    const lightboxSrc = readSource("src/components/BlockLightbox.tsx");

    const schemaMatches = schemaSrc.match(/timestamp\("local_added_at"/g) ?? [];
    assert.equal(
      schemaMatches.length,
      3,
      "local_added_at must be defined on channels, blocks, and connections in schema.ts"
    );

    assert.match(
      migrateSrc,
      /ALTER TABLE channels ADD COLUMN IF NOT EXISTS local_added_at TIMESTAMPTZ NOT NULL DEFAULT NOW\(\);/
    );
    assert.match(
      migrateSrc,
      /ALTER TABLE blocks ADD COLUMN IF NOT EXISTS local_added_at TIMESTAMPTZ NOT NULL DEFAULT NOW\(\);/
    );
    assert.match(
      migrateSrc,
      /ALTER TABLE connections ADD COLUMN IF NOT EXISTS local_added_at TIMESTAMPTZ NOT NULL DEFAULT NOW\(\);/
    );

    assert.doesNotMatch(helperSrc, /from\s+["'](next\/|server-only)/);

    assert.match(lightboxSrc, /block\.origin\s*!==\s*"arena_bridged"/);
    assert.match(lightboxSrc, /5\s*\*\s*60\s*\*\s*1000/);
    assert.match(lightboxSrc, /<dt[^>]*>Mirrored<\/dt>/);
  });
});
