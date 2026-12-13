import { Worker, type Job } from "bullmq";
import { runStartupMigration } from "@/db/migrate";
import {
  mirrorAndUpsertArenaBlock,
  pushLocalBlockToArena,
  syncArenaChannel,
} from "@/lib/arena-bridge-core";
import { getSharedArenaHttpCacheStore } from "@/lib/arena-http-cache";
import { runDiscoveryCacheGc } from "@/lib/cache-budget";
import { syncAllEnabledMinifluxUsers } from "@/lib/discovery-miniflux";
import {
  ARENA_BRIDGE_QUEUE_NAME,
  enqueueUserSyncJob,
  ensureDiscoveryRepeatableJobs,
  ensurePeriodicSyncRepeatableJob,
  parseRedisConnectionOptions,
  type AutoPruneAccountJobData,
  type BridgeBlockJobData,
  type PushToArenaJobData,
  type SyncChannelJobData,
  type SyncUserJobData,
} from "@/lib/queue";
import { runAutoPruneForUser } from "@/lib/quota-pruner";
import {
  listUsersEligibleForPeriodicSync,
  runUserBidirectionalSync,
  runUserPullSync,
  runUserPushSync,
} from "@/lib/sync-engine";
import type { BridgeJobProgress } from "@/lib/types";

async function processArenaBridgeJob(job: Job) {
  switch (job.name) {
    case "bridge-block": {
      const data = job.data as BridgeBlockJobData;
      const startProgress: BridgeJobProgress = {
        phase: "mirroring",
        processed: 0,
        total: 1,
        percent: 20,
        message: `Mirroring Are.na block #${data.arenaBlockId}…`,
      };
      await job.updateProgress(startProgress);

      const result = await mirrorAndUpsertArenaBlock(data.arenaBlockId, {
        localChannelIds: data.localChannelIds,
        includeRemoteConnections: true,
        actorUserId: data.actorUserId ?? null,
      });

      const doneProgress: BridgeJobProgress = {
        phase: "completed",
        processed: 1,
        total: 1,
        percent: 100,
        message: `Mirrored Are.na block #${data.arenaBlockId} into loc.al.`,
      };
      await job.updateProgress(doneProgress);
      return result;
    }

    case "sync-channel": {
      const data = job.data as SyncChannelJobData;
      return syncArenaChannel({
        channelInput: data.channelInput,
        targetLocalChannelId: data.targetLocalChannelId ?? null,
        syncMode: data.syncMode,
        actorUserId: data.actorUserId ?? null,
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });
    }

    case "push-to-arena": {
      const data = job.data as PushToArenaJobData;
      return pushLocalBlockToArena({
        localBlockId: data.localBlockId,
        targetArenaChannel: data.targetArenaChannel,
        actorUserId: data.actorUserId ?? null,
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });
    }

    case "sync-user-pull": {
      const data = job.data as SyncUserJobData;
      return runUserPullSync({
        userId: data.userId,
        syncRunId: data.syncRunId ?? null,
        forceFull: Boolean(data.forceFull),
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });
    }

    case "sync-user-push": {
      const data = job.data as SyncUserJobData;
      // Pre-push auto-prune frees online space before uploading new bidirectional blocks
      try {
        await runAutoPruneForUser({ userId: data.userId });
      } catch (err) {
        console.warn(
          `[worker:arena-bridge] Pre-push auto-prune skipped for user ${data.userId}:`,
          err instanceof Error ? err.message : String(err)
        );
      }

      const pushResult = await runUserPushSync({
        userId: data.userId,
        syncRunId: data.syncRunId ?? null,
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });

      // Post-push auto-prune brings account back down to prune_low_water if push crossed high-water
      try {
        await runAutoPruneForUser({ userId: data.userId });
      } catch (err) {
        console.warn(
          `[worker:arena-bridge] Post-push auto-prune skipped for user ${data.userId}:`,
          err instanceof Error ? err.message : String(err)
        );
      }

      return pushResult;
    }

    case "sync-user-bidirectional": {
      const data = job.data as SyncUserJobData;
      const result = await runUserBidirectionalSync({
        userId: data.userId,
        syncRunId: data.syncRunId ?? null,
        forceFull: Boolean(data.forceFull),
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });

      try {
        await runAutoPruneForUser({ userId: data.userId });
      } catch (err) {
        console.warn(
          `[worker:arena-bridge] Post-bidirectional auto-prune skipped for user ${data.userId}:`,
          err instanceof Error ? err.message : String(err)
        );
      }

      return result;
    }

    case "auto-prune-account": {
      const data = job.data as AutoPruneAccountJobData;
      return runAutoPruneForUser({
        userId: data.userId,
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });
    }

    case "sync-periodic-sweep": {
      const cacheStore = getSharedArenaHttpCacheStore();
      if (cacheStore.pruneExpired) {
        await cacheStore.pruneExpired().catch(() => {});
      }

      const eligibleUsers = await listUsersEligibleForPeriodicSync();
      let queued = 0;
      for (const entry of eligibleUsers) {
        const direction =
          entry.scope === "write" ? "bidirectional" : "pull";
        try {
          await enqueueUserSyncJob(direction, { userId: entry.userId });
          queued += 1;
        } catch (err) {
          console.error(
            `[worker:arena-bridge] Periodic sweep failed to enqueue user ${entry.userId}:`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }

      return {
        checkedUsers: eligibleUsers.length,
        queuedRuns: queued,
        ranAt: new Date().toISOString(),
      };
    }

    case "discovery-cache-gc": {
      return runDiscoveryCacheGc();
    }

    case "discovery-miniflux-sync": {
      return syncAllEnabledMinifluxUsers();
    }

    default:
      throw new Error(`Unknown arena-bridge job name: "${job.name}"`);
  }
}

export function createArenaBridgeWorker(): Worker {
  const worker = new Worker(ARENA_BRIDGE_QUEUE_NAME, processArenaBridgeJob, {
    connection: parseRedisConnectionOptions(),
    concurrency: 2,
  });

  worker.on("completed", (job) => {
    console.log(`[worker:arena-bridge] Completed job ${job.id} (${job.name})`);
  });

  worker.on("failed", (job, error) => {
    console.error(
      `[worker:arena-bridge] Failed job ${job?.id ?? "unknown"} (${job?.name ?? "unknown"}):`,
      error.message
    );
  });

  worker.on("error", (error) => {
    console.error("[worker:arena-bridge] Worker error:", error.message);
  });

  return worker;
}

async function main() {
  console.log("[worker:arena-bridge] Ensuring PostgreSQL schema and default local owner…");
  await runStartupMigration();

  try {
    await ensurePeriodicSyncRepeatableJob();
    console.log(
      "[worker:arena-bridge] Registered 30-minute periodic Are.na sync sweep."
    );
  } catch (err) {
    console.warn(
      "[worker:arena-bridge] Could not register periodic sync sweep:",
      err instanceof Error ? err.message : String(err)
    );
  }

  try {
    await ensureDiscoveryRepeatableJobs();
    console.log(
      "[worker:arena-bridge] Registered daily discovery cache GC & optional Miniflux sync jobs."
    );
  } catch (err) {
    console.warn(
      "[worker:arena-bridge] Could not register discovery maintenance jobs:",
      err instanceof Error ? err.message : String(err)
    );
  }

  const worker = createArenaBridgeWorker();
  console.log(
    `[worker:arena-bridge] Listening on queue "${ARENA_BRIDGE_QUEUE_NAME}"`
  );

  const shutdown = async (signal: string) => {
    console.log(`[worker:arena-bridge] Received ${signal}, shutting down…`);
    await worker.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

const isDirectExecution =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === "string" &&
  /(?:^|[/\\])(?:worker[/\\]index|worker)\.(?:ts|cjs|mjs|js)$/.test(
    process.argv[1]
  );

if (isDirectExecution) {
  main().catch((err) => {
    console.error("[worker:arena-bridge] Fatal startup error:", err);
    process.exit(1);
  });
}
