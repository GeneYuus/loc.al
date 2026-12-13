import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { verifyMediaFileSha256 } from "./storage";
import {
  canRunPushSyncForScope,
  detectBlockMetadataConflict,
  extractPendingRemoteConflict,
  extractSyncBaseline,
  isEligibleForPush,
  mapLocalVisibilityToArena,
  READ_ONLY_PUSH_SKIP_NOTICE,
  reconcilePulledChannelConnections,
  shouldArchiveMissingConnection,
} from "./sync-engine";

describe("Pass 10 — Bidirectional Sync Engine & Archive-First Vault", () => {
  it("transitions missing remote connections to archived_local_only without deleting local rows or /data/media files", async () => {
    const existingLocalConnections = [
      {
        id: "conn-still-online",
        arenaConnectionId: 1001,
        arenaBlockId: 5001,
        syncState: "synced" as const,
      },
      {
        id: "conn-removed-remotely",
        arenaConnectionId: 1002,
        arenaBlockId: 5002,
        syncState: "synced" as const,
      },
      {
        id: "conn-local-only-draft",
        arenaConnectionId: null,
        arenaBlockId: null,
        syncState: "local_only" as const,
      },
      {
        id: "conn-pending-push",
        arenaConnectionId: null,
        arenaBlockId: null,
        syncState: "pending_push" as const,
      },
      {
        id: "conn-already-archived",
        arenaConnectionId: 1003,
        arenaBlockId: 5003,
        syncState: "archived_local_only" as const,
      },
    ];

    // Remote channel now only contains connection 1001 / block 5001 (1002 was removed on Are.na)
    const seenRemoteConnectionIds = new Set<number>([1001]);
    const seenRemoteBlockIds = new Set<number>([5001]);

    const plan = reconcilePulledChannelConnections(
      existingLocalConnections,
      seenRemoteConnectionIds,
      seenRemoteBlockIds
    );

    assert.deepEqual(plan.archivedIds, ["conn-removed-remotely"]);
    assert.deepEqual(plan.untouchedIds, [
      "conn-still-online",
      "conn-local-only-draft",
      "conn-pending-push",
      "conn-already-archived",
    ]);
    // Archive-first guarantee: pull sync NEVER deletes local rows
    assert.deepEqual(plan.deletedIds, []);

    assert.equal(
      shouldArchiveMissingConnection(
        {
          syncState: "synced",
          arenaConnectionId: 1002,
          arenaBlockId: 5002,
        },
        seenRemoteConnectionIds,
        seenRemoteBlockIds
      ),
      true
    );
    assert.equal(
      shouldArchiveMissingConnection(
        {
          syncState: "local_only",
          arenaConnectionId: null,
          arenaBlockId: null,
        },
        seenRemoteConnectionIds,
        seenRemoteBlockIds
      ),
      false
    );
    assert.equal(
      shouldArchiveMissingConnection(
        {
          syncState: "archived_local_only",
          arenaConnectionId: 1003,
          arenaBlockId: 5003,
        },
        seenRemoteConnectionIds,
        seenRemoteBlockIds
      ),
      false
    );

    // Verify local /data/media file stays intact and SHA-256 verifiable on disk
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "localna-p10-"));
    const prevMediaRoot = process.env.MEDIA_ROOT;
    try {
      process.env.MEDIA_ROOT = tempRoot;
      const relPath = "originals/ab/archive-sample.bin";
      const absPath = path.join(tempRoot, relPath);
      await fs.mkdir(path.dirname(absPath), { recursive: true });
      const samplePayload = Buffer.from("offline-first archived media bytes");
      await fs.writeFile(absPath, samplePayload);

      const expectedSha = crypto
        .createHash("sha256")
        .update(samplePayload)
        .digest("hex");

      const verifiedSha = await verifyMediaFileSha256(relPath);
      assert.equal(verifiedSha, expectedSha);

      // Path traversal must be rejected
      assert.equal(await verifyMediaFileSha256("../../etc/passwd"), null);
      // Missing files return null cleanly
      assert.equal(await verifyMediaFileSha256("originals/missing.bin"), null);
    } finally {
      if (prevMediaRoot === undefined) {
        delete process.env.MEDIA_ROOT;
      } else {
        process.env.MEDIA_ROOT = prevMediaRoot;
      }
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("strictly skips archived_local_only and online_pruned_at records on push unless explicitly restored", () => {
    // Archived local-only MUST never be re-pushed
    assert.equal(
      isEligibleForPush({
        syncState: "archived_local_only",
        onlinePrunedAt: null,
      }),
      false
    );

    // Any record with onlinePrunedAt set MUST never be re-pushed even if state were pending_push
    assert.equal(
      isEligibleForPush({
        syncState: "pending_push",
        onlinePrunedAt: new Date("2026-05-01T00:00:00Z"),
      }),
      false
    );

    // Conflicts wait for explicit manual resolution
    assert.equal(
      isEligibleForPush({
        syncState: "conflict",
        onlinePrunedAt: null,
      }),
      false
    );

    // Already synced or local-only records without explicit pending_push are skipped
    assert.equal(
      isEligibleForPush({
        syncState: "synced",
        onlinePrunedAt: null,
      }),
      false
    );
    assert.equal(
      isEligibleForPush({
        syncState: "local_only",
        onlinePrunedAt: null,
      }),
      false
    );

    // Explicitly queued / restored records (pending_push with onlinePrunedAt cleared) ARE eligible
    assert.equal(
      isEligibleForPush({
        syncState: "pending_push",
        onlinePrunedAt: null,
      }),
      true
    );
  });

  it("skips push sync cleanly with notice for read-only Are.na tokens while permitting write tokens", () => {
    const readCheck = canRunPushSyncForScope("read");
    assert.equal(readCheck.allowed, false);
    assert.equal(readCheck.notice, READ_ONLY_PUSH_SKIP_NOTICE);

    const missingCheck = canRunPushSyncForScope(null);
    assert.equal(missingCheck.allowed, false);
    assert.ok(missingCheck.notice);

    const writeCheck = canRunPushSyncForScope("write");
    assert.equal(writeCheck.allowed, true);
    assert.equal(writeCheck.notice, null);
  });

  it("detects concurrent local and remote edits as conflicts while allowing one-sided or identical edits", () => {
    const baseline = {
      title: "Original Reference",
      descriptionMd: "Initial note",
      contentMd: "Body v1",
      remoteUpdatedAt: "2026-05-01T00:00:00Z",
    };

    const snapshotWithBaseline = {
      syncBaseline: baseline,
    };

    // Case 1: Both local (pending_push) and remote changed differently -> CONFLICT
    assert.equal(
      detectBlockMetadataConflict(
        {
          syncState: "pending_push",
          title: "Local Edited Title",
          descriptionMd: baseline.descriptionMd,
          contentMd: baseline.contentMd,
          arenaSnapshotJson: snapshotWithBaseline,
        },
        {
          title: "Remote Are.na Title",
          descriptionMd: baseline.descriptionMd,
          contentMd: baseline.contentMd,
          remoteUpdatedAt: "2026-05-02T00:00:00Z",
        }
      ),
      true
    );

    // Case 2: Only remote changed (local is still synced) -> NO conflict
    assert.equal(
      detectBlockMetadataConflict(
        {
          syncState: "synced",
          title: baseline.title,
          descriptionMd: baseline.descriptionMd,
          contentMd: baseline.contentMd,
          arenaSnapshotJson: snapshotWithBaseline,
        },
        {
          title: "Remote Updated Title",
          descriptionMd: baseline.descriptionMd,
          contentMd: baseline.contentMd,
          remoteUpdatedAt: "2026-05-02T00:00:00Z",
        }
      ),
      false
    );

    // Case 3: Only local changed (remote still matches baseline) -> NO conflict
    assert.equal(
      detectBlockMetadataConflict(
        {
          syncState: "pending_push",
          title: "Edited Offline",
          descriptionMd: baseline.descriptionMd,
          contentMd: baseline.contentMd,
          arenaSnapshotJson: snapshotWithBaseline,
        },
        {
          title: baseline.title,
          descriptionMd: baseline.descriptionMd,
          contentMd: baseline.contentMd,
          remoteUpdatedAt: baseline.remoteUpdatedAt,
        }
      ),
      false
    );

    // Case 4: Both made identical edits -> converged, NO conflict
    assert.equal(
      detectBlockMetadataConflict(
        {
          syncState: "pending_push",
          title: "Same Converged Title",
          descriptionMd: baseline.descriptionMd,
          contentMd: baseline.contentMd,
          arenaSnapshotJson: snapshotWithBaseline,
        },
        {
          title: "Same Converged Title",
          descriptionMd: baseline.descriptionMd,
          contentMd: baseline.contentMd,
          remoteUpdatedAt: "2026-05-02T00:00:00Z",
        }
      ),
      false
    );

    // Snapshot extraction helpers round-trip cleanly
    const snapshot = {
      syncBaseline: baseline,
      pendingRemoteConflict: {
        title: "Remote Are.na Title",
        descriptionMd: "Remote note",
        contentMd: "Body v2",
        remoteUpdatedAt: "2026-06-01T10:00:00Z",
        detectedAt: "2026-06-01T10:05:00Z",
      },
    };
    assert.deepEqual(extractSyncBaseline(snapshot), baseline);
    assert.equal(
      extractPendingRemoteConflict(snapshot)?.title,
      "Remote Are.na Title"
    );

    // Visibility mapping for Are.na v3 channels
    assert.equal(mapLocalVisibilityToArena("open"), "public");
    assert.equal(mapLocalVisibilityToArena("closed"), "closed");
    assert.equal(mapLocalVisibilityToArena("private"), "private");
  });
});
