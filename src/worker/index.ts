import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker, type Job } from "bullmq";
import { and, eq, inArray } from "drizzle-orm";
import { db, pool } from "@/db";
import { runStartupMigration } from "@/db/migrate";
import { channels, connections } from "@/db/schema";
import {
  mirrorAndUpsertArenaBlock,
  pushLocalBlockToArena,
  syncArenaChannel,
} from "@/lib/arena-bridge-core";
import { getSharedArenaHttpCacheStore } from "@/lib/arena-http-cache";
import { isAutopilotRunDue } from "@/lib/autopilot";
import { runDiscoveryCacheGc } from "@/lib/cache-budget";
import { enforceMediaStorageCap } from "@/lib/media-storage-cap";

let lastStorageCapSweepMs = 0;
const STORAGE_CAP_SWEEP_INTERVAL_MS = 15 * 60 * 1000;
import { syncAllEnabledMinifluxUsers } from "@/lib/discovery-miniflux";
import {
  ARENA_INTERACTIVE_QUEUE_NAME,
  ARENA_SYNC_QUEUE_NAME,
  closeQueueConnections,
  enqueueAutopilotUserPrune,
  enqueueAutopilotUserSync,
  enqueueVaultUpgradeBackfill,
  ensureDiscoveryRepeatableJobs,
  ensurePeriodicSyncRepeatableJob,
  parseRedisConnectionOptions,
  scheduleDebouncedUserPush,
  type AutoPruneAccountJobData,
  type BackfillVaultUpgradeJobData,
  type BridgeBlockJobData,
  type PushToArenaJobData,
  type ReclaimMediaJobData,
  type SyncChannelJobData,
  type SyncGroupJobData,
  type SyncUserJobData,
} from "@/lib/queue";
import { reclaimMediaPathsWithDbRecheck } from "@/lib/media-reclaim";
import { runAutoPruneForUser } from "@/lib/quota-pruner";
import {
  findActiveSyncRunForUser,
  listUsersForAutopilotTick,
  markUserAutoPruneRan,
  markUserAutoSyncRan,
  mirrorRemoteGroup,
  runUserBidirectionalSync,
  runUserPullSync,
  runUserPushSync,
} from "@/lib/sync-engine";
import {
  purgeStaleHttpCachesOnUpgrade,
  runVaultUpgradeBackfill,
} from "@/lib/vault-upgrade-backfill";
import type { BridgeJobProgress } from "@/lib/types";

const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 15_000;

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
        bumpChannelUpdatedAt: true,
        includeRemoteConnections: true,
        actorUserId: data.actorUserId ?? null,
      });

      // Reconcile bidirectional destination channels: mark pre-synced remote
      // connections immediately as "synced" and queue only remaining ones.
      if (data.actorUserId && data.localChannelIds.length > 0 && result.localBlockId) {
        try {
          const bidirTargets = await db
            .select({ id: channels.id })
            .from(channels)
            .where(
              and(
                inArray(channels.id, data.localChannelIds),
                eq(channels.ownerId, data.actorUserId),
                eq(channels.bridgeSyncMode, "bidirectional")
              )
            );
          if (bidirTargets.length > 0) {
            const preSynced = data.preSyncedConnections ?? {};
            const remainingBidirIds: string[] = [];

            for (const target of bidirTargets) {
              const preSyncedConnId = preSynced[target.id];
              if (typeof preSyncedConnId === "number") {
                await db
                  .update(connections)
                  .set({
                    syncState: "synced",
                    arenaConnectionId: preSyncedConnId,
                  })
                  .where(
                    and(
                      eq(connections.blockId, result.localBlockId),
                      eq(connections.channelId, target.id)
                    )
                  );
              } else {
                remainingBidirIds.push(target.id);
              }
            }

            if (remainingBidirIds.length > 0) {
              await db
                .update(connections)
                .set({ syncState: "pending_push" })
                .where(
                  and(
                    eq(connections.blockId, result.localBlockId),
                    inArray(connections.channelId, remainingBidirIds)
                  )
                );
              void scheduleDebouncedUserPush(data.actorUserId);
            }
          }
        } catch (err) {
          console.warn(
            `[worker:arena-bridge] Could not schedule bidirectional push for bridged block #${data.arenaBlockId}:`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }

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
      const syncResult = await syncArenaChannel({
        channelInput: data.channelInput,
        targetLocalChannelId: data.targetLocalChannelId ?? null,
        syncMode: data.syncMode,
        actorUserId: data.actorUserId ?? null,
        bypassCache: data.bypassCache ?? true,
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });
      await enforceMediaStorageCap().catch((err) => {
        console.warn("[worker:arena-bridge] Post-sync-channel storage cap check failed:", err instanceof Error ? err.message : String(err));
      });
      return syncResult;
    }

    case "sync-group": {
      const data = job.data as SyncGroupJobData;
      return mirrorRemoteGroup({
        userId: data.userId,
        groupSlugOrId: data.groupSlugOrId,
        syncMode: data.syncMode,
        bypassCache: data.bypassCache ?? true,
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
      const pullResult = await runUserPullSync({
        userId: data.userId,
        syncRunId: data.syncRunId ?? null,
        forceFull: Boolean(data.forceFull),
        bypassCache: data.bypassCache ?? true,
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });
      await markUserAutoSyncRan(data.userId).catch(() => {});

      // Archive-first hands-free protection: even after pull sync, automatically
      // verify & prune oldest eligible blocks if the user enabled Auto-Prune.
      try {
        const pruneRes = await runAutoPruneForUser({ userId: data.userId });
        if (pruneRes.executed) {
          await markUserAutoPruneRan(data.userId).catch(() => {});
        }
      } catch (err) {
        console.warn(
          `[worker:arena-bridge] Post-pull auto-prune skipped for user ${data.userId}:`,
          err instanceof Error ? err.message : String(err)
        );
      }

      await enforceMediaStorageCap().catch((err) => {
        console.warn("[worker:arena-bridge] Post-pull storage cap check failed:", err instanceof Error ? err.message : String(err));
      });

      return pullResult;
    }

    case "sync-user-push": {
      const data = job.data as SyncUserJobData;
      const pushResult = await runUserPushSync({
        userId: data.userId,
        syncRunId: data.syncRunId ?? null,
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });

      // Post-push auto-prune brings account back down to prune_low_water if push crossed high-water
      try {
        const postPrune = await runAutoPruneForUser({ userId: data.userId });
        if (postPrune.executed) {
          await markUserAutoPruneRan(data.userId).catch(() => {});
        }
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
        bypassCache: data.bypassCache ?? true,
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });
      await markUserAutoSyncRan(data.userId).catch(() => {});

      try {
        const postPrune = await runAutoPruneForUser({ userId: data.userId });
        if (postPrune.executed) {
          await markUserAutoPruneRan(data.userId).catch(() => {});
        }
      } catch (err) {
        console.warn(
          `[worker:arena-bridge] Post-bidirectional auto-prune skipped for user ${data.userId}:`,
          err instanceof Error ? err.message : String(err)
        );
      }

      await enforceMediaStorageCap().catch((err) => {
        console.warn("[worker:arena-bridge] Post-bidirectional storage cap check failed:", err instanceof Error ? err.message : String(err));
      });

      return result;
    }

    case "auto-prune-account": {
      const data = job.data as AutoPruneAccountJobData;
      const result = await runAutoPruneForUser({
        userId: data.userId,
        onProgress: async (progress) => {
          await job.updateProgress(progress);
        },
      });
      await markUserAutoPruneRan(data.userId).catch(() => {});
      return result;
    }

    case "sync-periodic-sweep": {
      const cacheStore = getSharedArenaHttpCacheStore();
      if (cacheStore.pruneExpired) {
        await cacheStore.pruneExpired().catch(() => {});
      }

      const nowMs = Date.now();
      const candidates = await listUsersForAutopilotTick();
      let queuedSyncs = 0;
      let queuedPrunes = 0;

      for (const entry of candidates) {
        const syncDue = isAutopilotRunDue(
          entry.syncIntervalMinutes,
          entry.lastAutoSyncAt,
          nowMs
        );
        const pruneDue =
          entry.autoPruneEnabled &&
          entry.scope === "write" &&
          isAutopilotRunDue(
            entry.pruneIntervalMinutes,
            entry.lastAutoPruneAt,
            nowMs
          );

        if (syncDue) {
          const activeRun = await findActiveSyncRunForUser(entry.userId).catch(
            () => null
          );
          if (activeRun) {
            continue;
          }
          const direction =
            entry.scope === "write" ? "bidirectional" : "pull";
          try {
            const enqueued = await enqueueAutopilotUserSync(
              direction,
              entry.userId
            );
            if (enqueued) {
              queuedSyncs += 1;
            }
          } catch (err) {
            console.error(
              `[worker:arena-bridge] Autopilot tick failed to enqueue sync for user ${entry.userId}:`,
              err instanceof Error ? err.message : String(err)
            );
          }
        } else if (pruneDue) {
          try {
            const enqueued = await enqueueAutopilotUserPrune(entry.userId);
            if (enqueued) {
              queuedPrunes += 1;
            }
          } catch (err) {
            console.error(
              `[worker:arena-bridge] Autopilot tick failed to enqueue auto-prune for user ${entry.userId}:`,
              err instanceof Error ? err.message : String(err)
            );
          }
        }
      }

      if (nowMs - lastStorageCapSweepMs >= STORAGE_CAP_SWEEP_INTERVAL_MS) {
        lastStorageCapSweepMs = nowMs;
        await enforceMediaStorageCap().catch((err) => {
          console.warn("[worker:arena-bridge] Periodic storage cap sweep failed:", err instanceof Error ? err.message : String(err));
        });
      }

      return {
        checkedUsers: candidates.length,
        queuedSyncs,
        queuedPrunes,
        ranAt: new Date(nowMs).toISOString(),
      };
    }

    case "discovery-cache-gc": {
      const discoveryRes = await runDiscoveryCacheGc();
      await enforceMediaStorageCap().catch((err) => {
        console.warn("[worker:arena-bridge] Scheduled storage cap check failed:", err instanceof Error ? err.message : String(err));
      });
      return discoveryRes;
    }

    case "discovery-miniflux-sync": {
      return syncAllEnabledMinifluxUsers();
    }

    case "reclaim-media": {
      const data = job.data as ReclaimMediaJobData;
      const paths = Array.isArray(data.candidatePaths)
        ? data.candidatePaths
        : [];
      return reclaimMediaPathsWithDbRecheck(paths, {
        onChunkProgress: async (info) => {
          const percent =
            info.totalPaths > 0
              ? Math.min(99, Math.round((info.processedPaths / info.totalPaths) * 100))
              : 100;
          await job.updateProgress({
            phase: "reclaiming-media",
            processed: info.processedPaths,
            total: info.totalPaths,
            percent,
            message: `Reclaimed ${info.removedFiles} orphaned media files (${info.processedPaths}/${info.totalPaths} checked)…`,
          });
        },
      });
    }

    case "backfill-vault-upgrade": {
      const data = (job.data ?? {}) as BackfillVaultUpgradeJobData;
      return runVaultUpgradeBackfill({
        forceCachePurge: Boolean(data.forceCachePurge),
      });
    }

    default:
      throw new Error(`Unknown arena-bridge job name: "${job.name}"`);
  }
}

function attachWorkerLogging(worker: Worker, label: string): Worker {
  worker.on("completed", (job) => {
    console.log(`[worker:${label}] Completed job ${job.id} (${job.name})`);
  });

  worker.on("failed", (job, error) => {
    console.error(
      `[worker:${label}] Failed job ${job?.id ?? "unknown"} (${job?.name ?? "unknown"}):`,
      error.message
    );
  });

  worker.on("error", (error) => {
    console.error(`[worker:${label}] Worker error:`, error.message);
  });

  return worker;
}

export function createArenaInteractiveWorker(): Worker {
  const worker = new Worker(
    ARENA_INTERACTIVE_QUEUE_NAME,
    processArenaBridgeJob,
    {
      connection: parseRedisConnectionOptions(),
      concurrency: 4,
      lockDuration: 120_000,
      stalledInterval: 60_000,
      maxStalledCount: 2,
    }
  );
  return attachWorkerLogging(worker, ARENA_INTERACTIVE_QUEUE_NAME);
}

export function createArenaSyncWorker(): Worker {
  const worker = new Worker(ARENA_SYNC_QUEUE_NAME, processArenaBridgeJob, {
    connection: parseRedisConnectionOptions(),
    concurrency: 2,
    lockDuration: 120_000,
    stalledInterval: 60_000,
    maxStalledCount: 2,
  });
  return attachWorkerLogging(worker, ARENA_SYNC_QUEUE_NAME);
}

export function createArenaBridgeWorker(): Worker {
  return createArenaSyncWorker();
}

async function main() {
  console.log("[worker:arena-bridge] Ensuring PostgreSQL schema and default local owner…");
  await runStartupMigration();

  try {
    await ensurePeriodicSyncRepeatableJob();
    console.log(
      "[worker:arena-bridge] Registered 1-minute per-user Are.na autopilot coordinator tick."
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

  const interactiveWorker = createArenaInteractiveWorker();
  const syncWorker = createArenaSyncWorker();
  console.log(
    `[worker:arena-bridge] Listening on queues "${ARENA_INTERACTIVE_QUEUE_NAME}" (concurrency=4) and "${ARENA_SYNC_QUEUE_NAME}" (concurrency=2)`
  );

  // Automatic container-upgrade cache busting + zero-network local media LQIP backfill
  try {
    const upgradeRes = await purgeStaleHttpCachesOnUpgrade();
    if (upgradeRes.upgraded) {
      console.log(
        `[worker:arena-bridge] Detected build upgrade (${upgradeRes.previousRevision ?? "initial"} -> ${upgradeRes.currentRevision}); purged stale HTTP caches (redisKeys=${upgradeRes.redisKeysDeleted}).`
      );
      // Opportunistically reconcile collaborator grants & channel metadata for connected users
      const connectedUsers = await listUsersForAutopilotTick().catch(() => []);
      for (const entry of connectedUsers) {
        const activeRun = await findActiveSyncRunForUser(entry.userId).catch(
          () => null
        );
        if (activeRun) continue;
        const direction = entry.scope === "write" ? "bidirectional" : "pull";
        await enqueueAutopilotUserSync(direction, entry.userId).catch(() => false);
      }
    }
    const queuedBackfill = await enqueueVaultUpgradeBackfill({
      reason: upgradeRes.upgraded ? "container-upgrade" : "startup-check",
    });
    if (queuedBackfill) {
      console.log(
        "[worker:arena-bridge] Queued background local media LQIP & block repair backfill."
      );
    }
  } catch (err) {
    console.warn(
      "[worker:arena-bridge] Startup upgrade backfill check skipped:",
      err instanceof Error ? err.message : String(err)
    );
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[worker:arena-bridge] Received ${signal}, shutting down…`);
    const forceExitTimer = setTimeout(() => {
      console.error(
        `[worker:arena-bridge] Graceful shutdown exceeded ${GRACEFUL_SHUTDOWN_TIMEOUT_MS}ms; forcing exit.`
      );
      process.exit(1);
    }, GRACEFUL_SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();

    await Promise.allSettled([
      interactiveWorker.close().catch(() => {}),
      syncWorker.close().catch(() => {}),
    ]);
    await closeQueueConnections().catch(() => {});
    await pool.end().catch(() => {});
    clearTimeout(forceExitTimer);
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

const isEvalMode =
  typeof process !== "undefined" &&
  Array.isArray(process.execArgv) &&
  process.execArgv.some(
    (arg) =>
      arg === "-e" ||
      arg === "--eval" ||
      arg === "-p" ||
      arg === "--print"
  );

const isDirectExecution =
  !isEvalMode &&
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  (typeof import.meta?.url === "string"
    ? pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
    : /(?:^|[/\\])(?:worker[/\\]index|worker)\.(?:ts|cjs|mjs|js)$/.test(
        process.argv[1]
      ));

if (isDirectExecution) {
  main().catch((err) => {
    console.error("[worker:arena-bridge] Fatal startup error:", err);
    process.exit(1);
  });
}
