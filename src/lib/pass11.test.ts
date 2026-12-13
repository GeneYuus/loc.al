import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  computeTargetPruneCount,
  evaluatePruneSafetyGate,
  executeAutoPrunePlan,
  type PruneCandidateRecord,
} from "./quota-pruner";
import {
  resolveMediaPath,
  storeMediaBuffer,
  verifyMediaFileSha256,
} from "./storage";

// Valid minimal 1x1 PNG buffer
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

function makeCandidate(
  overrides: Partial<PruneCandidateRecord> = {}
): PruneCandidateRecord {
  return {
    connectionId: "conn-1",
    blockId: "block-1",
    channelId: "chan-1",
    channelSlug: "research",
    channelTitle: "Research",
    channelBridgeSyncMode: "bidirectional",
    channelProtectFromPrune: false,
    ownerUsername: "luke",
    blockTitle: "Archival Study",
    blockType: "Image",
    blockContentMd: null,
    blockSourceUrl: null,
    blockLocalFilePath: "sha256/aa/mock.png",
    blockLocalVerifiedSha256: "abc123",
    blockArenaBlockId: 9001,
    blockArenaSnapshotJson: { id: 9001, type: "Image", title: "Archival Study" },
    blockProtectFromPrune: false,
    connectionArenaConnectionId: 5001,
    connectionIsPinned: false,
    connectionProtectFromPrune: false,
    connectionLocalVerifiedSha256: "abc123",
    connectedAt: new Date("2025-01-01T00:00:00.000Z"),
    blockHasShieldedOrPinnedPeer: false,
    ...overrides,
  };
}

describe("Pass 11 — Online Block-Space Auto-Pruner & Hard Safety Gates", () => {
  let tempMediaRoot = "";
  const originalMediaRoot = process.env.MEDIA_ROOT;

  before(async () => {
    tempMediaRoot = await fs.mkdtemp(path.join(os.tmpdir(), "localna-pass11-"));
    process.env.MEDIA_ROOT = tempMediaRoot;
  });

  after(async () => {
    if (originalMediaRoot === undefined) {
      delete process.env.MEDIA_ROOT;
    } else {
      process.env.MEDIA_ROOT = originalMediaRoot;
    }
    if (tempMediaRoot) {
      await fs.rm(tempMediaRoot, { recursive: true, force: true });
    }
  });

  it("refuses DELETE /v3/connections/{id} if /data/media file is missing or fails live SHA-256 verification", async () => {
    const pngBuffer = Buffer.from(TINY_PNG_BASE64, "base64");
    const stored = await storeMediaBuffer(pngBuffer, {
      originalFilename: "integrity-check.png",
    });

    // 1. Missing file on disk
    const missingCandidate = makeCandidate({
      connectionId: "conn-missing",
      blockId: "block-missing",
      connectionArenaConnectionId: 6001,
      blockLocalFilePath: "sha256/00/does-not-exist.png",
      blockLocalVerifiedSha256: stored.sha256,
      connectionLocalVerifiedSha256: stored.sha256,
    });

    // 2. Existing file whose on-disk bytes were corrupted (SHA-256 mismatch)
    const tamperedRelPath = stored.localFilePath;
    const tamperedAbsPath = resolveMediaPath(tamperedRelPath);
    const originalBytes = await fs.readFile(tamperedAbsPath);
    await fs.writeFile(tamperedAbsPath, Buffer.concat([originalBytes, Buffer.from([0x01])]));

    const tamperedCandidate = makeCandidate({
      connectionId: "conn-tampered",
      blockId: "block-tampered",
      connectionArenaConnectionId: 6002,
      blockLocalFilePath: tamperedRelPath,
      blockLocalVerifiedSha256: stored.sha256,
      connectionLocalVerifiedSha256: stored.sha256,
    });

    const deletedIds: number[] = [];
    const loggedIds: string[] = [];

    const result = await executeAutoPrunePlan({
      autoPruneEnabled: true,
      tokenScope: "write",
      activeOnlineCount: 190,
      pruneHighWater: 185,
      pruneLowWater: 160,
      candidatesOrderedOldestFirst: [missingCandidate, tamperedCandidate],
      verifyDiskSha256: (rel) => verifyMediaFileSha256(rel),
      deleteRemoteConnection: async (id) => {
        deletedIds.push(id);
      },
      recordPrunedConnection: async ({ candidate }) => {
        loggedIds.push(candidate.connectionId);
        return { auditLogId: `audit-${candidate.connectionId}` };
      },
    });

    // Restore original clean bytes on disk for subsequent tests
    await fs.writeFile(tamperedAbsPath, originalBytes);

    assert.equal(deletedIds.length, 0, "Must NEVER call DELETE /v3/connections/{id} on unverified media");
    assert.equal(loggedIds.length, 0);
    assert.equal(result.prunedCount, 0);
    assert.equal(result.skippedCount, 2);
    assert.equal(result.skippedItems[0]?.reason, "missing_media_file");
    assert.equal(result.skippedItems[1]?.reason, "sha256_mismatch");
  });

  it("refuses pruning when auto_prune_enabled is false or token scope is read-only", async () => {
    const textCandidate = makeCandidate({
      blockType: "Text",
      blockContentMd: "Preserved markdown note",
      blockLocalFilePath: null,
      blockLocalVerifiedSha256: null,
      connectionLocalVerifiedSha256: null,
    });

    const deletedIds: number[] = [];

    const disabledRun = await executeAutoPrunePlan({
      autoPruneEnabled: false,
      tokenScope: "write",
      activeOnlineCount: 195,
      pruneHighWater: 185,
      pruneLowWater: 160,
      candidatesOrderedOldestFirst: [textCandidate],
      verifyDiskSha256: async () => null,
      deleteRemoteConnection: async (id) => {
        deletedIds.push(id);
      },
      recordPrunedConnection: async () => ({ auditLogId: "a1" }),
    });

    const readOnlyRun = await executeAutoPrunePlan({
      autoPruneEnabled: true,
      tokenScope: "read",
      activeOnlineCount: 195,
      pruneHighWater: 185,
      pruneLowWater: 160,
      candidatesOrderedOldestFirst: [textCandidate],
      verifyDiskSha256: async () => null,
      deleteRemoteConnection: async (id) => {
        deletedIds.push(id);
      },
      recordPrunedConnection: async () => ({ auditLogId: "a2" }),
    });

    assert.equal(disabledRun.executed, false);
    assert.equal(readOnlyRun.executed, false);
    assert.equal(deletedIds.length, 0);
  });

  it("strictly excludes pinned connections, shielded blocks, shielded connections, shielded channels, and multi-channel blocks touching any shielded channel", async () => {
    const pinned = makeCandidate({
      connectionId: "conn-pinned",
      blockId: "blk-pinned",
      blockType: "Text",
      blockContentMd: "Pinned note",
      connectionArenaConnectionId: 7001,
      connectionIsPinned: true,
    });
    const shieldedBlock = makeCandidate({
      connectionId: "conn-shield-blk",
      blockId: "blk-shield",
      blockType: "Text",
      blockContentMd: "Shielded block",
      connectionArenaConnectionId: 7002,
      blockProtectFromPrune: true,
    });
    const shieldedConn = makeCandidate({
      connectionId: "conn-shield-conn",
      blockId: "blk-shield-conn",
      blockType: "Text",
      blockContentMd: "Shielded conn",
      connectionArenaConnectionId: 7003,
      connectionProtectFromPrune: true,
    });
    const shieldedChannel = makeCandidate({
      connectionId: "conn-shield-ch",
      blockId: "blk-shield-ch",
      blockType: "Text",
      blockContentMd: "Shielded channel",
      connectionArenaConnectionId: 7004,
      channelProtectFromPrune: true,
    });
    const multiChannelShielded = makeCandidate({
      connectionId: "conn-multi-shield",
      blockId: "blk-multi-shield",
      blockType: "Text",
      blockContentMd: "Also in a shielded channel",
      connectionArenaConnectionId: 7005,
      blockHasShieldedOrPinnedPeer: true,
    });

    const deletedIds: number[] = [];

    const result = await executeAutoPrunePlan({
      autoPruneEnabled: true,
      tokenScope: "write",
      activeOnlineCount: 192,
      pruneHighWater: 185,
      pruneLowWater: 160,
      candidatesOrderedOldestFirst: [
        pinned,
        shieldedBlock,
        shieldedConn,
        shieldedChannel,
        multiChannelShielded,
      ],
      verifyDiskSha256: async () => null,
      deleteRemoteConnection: async (id) => {
        deletedIds.push(id);
      },
      recordPrunedConnection: async () => ({ auditLogId: "never" }),
    });

    assert.equal(deletedIds.length, 0);
    assert.equal(result.prunedCount, 0);
    assert.deepEqual(
      result.skippedItems.map((s) => s.reason),
      [
        "pinned_connection",
        "shielded_block",
        "shielded_connection",
        "shielded_channel",
        "multi_channel_shielded",
      ]
    );
  });

  it("prunes oldest eligible connections down to prune_low_water while keeping 100% of local rows and /data/media files intact", async () => {
    const pngBuffer = Buffer.from(TINY_PNG_BASE64, "base64");
    const stored = await storeMediaBuffer(pngBuffer, {
      originalFilename: "vault-preserved.png",
    });

    // Local in-memory DB simulation to confirm 100% of local rows remain intact
    const localConnections = new Map<
      string,
      { syncState: string; onlinePrunedAt: Date | null }
    >();
    const auditEntries: Array<{
      connectionId: string;
      before: number;
      after: number;
      sha: string | null;
    }> = [];

    const candidates: PruneCandidateRecord[] = [
      // #1 Oldest — pinned, must be skipped
      makeCandidate({
        connectionId: "c-pinned",
        blockId: "b-pinned",
        blockType: "Text",
        blockContentMd: "Pinned oldest",
        connectionArenaConnectionId: 8001,
        connectionIsPinned: true,
        connectedAt: new Date("2024-01-01T00:00:00Z"),
      }),
      // #2 Oldest eligible — real verified Image on /data/media
      makeCandidate({
        connectionId: "c-img-1",
        blockId: "b-img-1",
        blockType: "Image",
        blockLocalFilePath: stored.localFilePath,
        blockLocalVerifiedSha256: stored.sha256,
        connectionLocalVerifiedSha256: stored.sha256,
        connectionArenaConnectionId: 8002,
        connectedAt: new Date("2024-01-02T00:00:00Z"),
      }),
      // #3 Oldest eligible — multi-channel block (older connection)
      makeCandidate({
        connectionId: "c-multi-older",
        blockId: "b-multi",
        channelId: "chan-a",
        channelTitle: "Channel A",
        blockType: "Text",
        blockContentMd: "Multi-channel note",
        blockLocalFilePath: null,
        blockLocalVerifiedSha256: null,
        connectionLocalVerifiedSha256: null,
        connectionArenaConnectionId: 8003,
        connectedAt: new Date("2024-01-03T00:00:00Z"),
      }),
      // #4 Same multi-channel block (newer connection) — must NOT also be pruned in same pass
      makeCandidate({
        connectionId: "c-multi-newer",
        blockId: "b-multi",
        channelId: "chan-b",
        channelTitle: "Channel B",
        blockType: "Text",
        blockContentMd: "Multi-channel note",
        blockLocalFilePath: null,
        blockLocalVerifiedSha256: null,
        connectionLocalVerifiedSha256: null,
        connectionArenaConnectionId: 8004,
        connectedAt: new Date("2024-01-04T00:00:00Z"),
      }),
      // #5 Eligible Image missing locally at first -> mirror-before-prune recovers and verifies it
      makeCandidate({
        connectionId: "c-img-mirror",
        blockId: "b-img-mirror",
        blockType: "Image",
        blockLocalFilePath: null,
        blockLocalVerifiedSha256: null,
        connectionLocalVerifiedSha256: null,
        connectionArenaConnectionId: 8005,
        connectedAt: new Date("2024-01-05T00:00:00Z"),
      }),
      // #6 Eligible Link — should NOT be pruned because low-water (185) is already reached after 3 prunes
      makeCandidate({
        connectionId: "c-link-extra",
        blockId: "b-link-extra",
        blockType: "Link",
        blockSourceUrl: "https://example.org/archival",
        blockLocalFilePath: null,
        blockLocalVerifiedSha256: null,
        connectionLocalVerifiedSha256: null,
        connectionArenaConnectionId: 8006,
        connectedAt: new Date("2024-01-06T00:00:00Z"),
      }),
    ];

    for (const c of candidates) {
      localConnections.set(c.connectionId, {
        syncState: "synced",
        onlinePrunedAt: null,
      });
    }

    const deletedRemoteIds: number[] = [];

    const result = await executeAutoPrunePlan({
      autoPruneEnabled: true,
      tokenScope: "write",
      activeOnlineCount: 188,
      pruneHighWater: 185,
      pruneLowWater: 185 - 0, // target = 3 connections (188 -> 185)
      candidatesOrderedOldestFirst: candidates,
      verifyDiskSha256: (rel) => verifyMediaFileSha256(rel),
      mirrorMissingMedia: async (cand) => {
        if (cand.connectionId === "c-img-mirror") {
          return {
            localFilePath: stored.localFilePath,
            localVerifiedSha256: stored.sha256,
          };
        }
        return null;
      },
      deleteRemoteConnection: async (arenaConnId) => {
        deletedRemoteIds.push(arenaConnId);
      },
      recordPrunedConnection: async ({
        candidate,
        verifiedSha256,
        onlineCountBefore,
        onlineCountAfter,
      }) => {
        // Archive locally (never delete!)
        localConnections.set(candidate.connectionId, {
          syncState: "archived_local_only",
          onlinePrunedAt: new Date(),
        });
        auditEntries.push({
          connectionId: candidate.connectionId,
          before: onlineCountBefore,
          after: onlineCountAfter,
          sha: verifiedSha256,
        });
        return { auditLogId: `audit-${candidate.connectionId}` };
      },
    });

    // Exactly 3 oldest eligible connections pruned (8002, 8003, 8005); pinned 8001, multi-newer 8004, and extra 8006 untouched
    assert.deepEqual(deletedRemoteIds, [8002, 8003, 8005]);
    assert.equal(result.prunedCount, 3);
    assert.equal(result.onlineCountBefore, 188);
    assert.equal(result.onlineCountAfter, 185);
    assert.deepEqual(
      auditEntries.map((a) => [a.before, a.after]),
      [
        [188, 187],
        [187, 186],
        [186, 185],
      ]
    );
    assert.equal(auditEntries[0]?.sha, stored.sha256);
    assert.equal(auditEntries[2]?.sha, stored.sha256);

    // 100% of local connection rows remain intact (6 of 6)
    assert.equal(localConnections.size, 6);
    assert.equal(localConnections.get("c-img-1")?.syncState, "archived_local_only");
    assert.equal(localConnections.get("c-multi-older")?.syncState, "archived_local_only");
    assert.equal(localConnections.get("c-multi-newer")?.syncState, "synced");
    assert.equal(localConnections.get("c-link-extra")?.syncState, "synced");

    // On-disk /data/media file remains 100% intact and verifiable
    const diskShaAfterPrune = await verifyMediaFileSha256(stored.localFilePath);
    assert.equal(diskShaAfterPrune, stored.sha256);
  });

  it("enforces snapshot completeness and quota high/low-water threshold math", () => {
    const below = computeTargetPruneCount({
      effectiveOnlineCount: 184,
      pruneHighWater: 185,
      pruneLowWater: 160,
    });
    assert.equal(below.overHighWater, false);
    assert.equal(below.targetPruneCount, 0);

    const atHigh = computeTargetPruneCount({
      effectiveOnlineCount: 185,
      pruneHighWater: 185,
      pruneLowWater: 160,
    });
    assert.equal(atHigh.overHighWater, true);
    assert.equal(atHigh.targetPruneCount, 25);

    const missingSnapshot = evaluatePruneSafetyGate({
      candidate: makeCandidate({
        blockType: "Text",
        blockContentMd: "Note without Are.na snapshot",
        blockArenaSnapshotJson: {},
      }),
      autoPruneEnabled: true,
      tokenScope: "write",
      liveDiskSha256: null,
    });
    assert.equal(missingSnapshot.eligible, false);
    assert.equal(missingSnapshot.skipReason, "missing_metadata_or_snapshot");
  });
});
