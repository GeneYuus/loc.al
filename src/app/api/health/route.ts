import { NextResponse } from "next/server";
import { checkDatabaseHealth } from "@/db";
import { getDemoRuntimeStatus, isDemoModeEnabled } from "@/lib/demo-mode";
import { ensureDemoStoreLoaded } from "@/lib/demo-store";
import { getSharedRedisClient, markSharedRedisUnavailable } from "@/lib/redis";
import { getBuildRevision } from "@/lib/build-revision";
import packageJson from "../../../../package.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const APP_VERSION =
  typeof packageJson.version === "string" ? packageJson.version : "0.1.0";
const REDIS_HEALTH_TIMEOUT_MS = 400;

type RedisHealthState = "connected" | "degraded" | "disabled";

function sanitizeDbError(error: unknown): string {
  if (error instanceof Error) {
    const pgCode =
      "code" in error && typeof (error as { code?: unknown }).code === "string"
        ? (error as { code: string }).code
        : undefined;
    const cleanedMessage = error.message
      .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[redacted-url]")
      .trim();

    if (pgCode && cleanedMessage) {
      return `${pgCode}: ${cleanedMessage}`;
    }
    return pgCode ?? (cleanedMessage || "Database connection failed");
  }
  return "Database connection failed";
}

async function checkRedisHealth(): Promise<RedisHealthState> {
  if (!process.env.REDIS_URL?.trim()) {
    return "disabled";
  }

  const client = getSharedRedisClient();
  if (!client) {
    return "degraded";
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const pong = await Promise.race<string | null>([
      client.ping(),
      new Promise<null>((resolve) => {
        timeoutId = setTimeout(() => resolve(null), REDIS_HEALTH_TIMEOUT_MS);
      }),
    ]);
    return pong === "PONG" ? "connected" : "degraded";
  } catch {
    markSharedRedisUnavailable();
    return "degraded";
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

export async function GET() {
  const buildRevision = getBuildRevision();
  if (isDemoModeEnabled()) {
    try {
      await ensureDemoStoreLoaded();
      const status = getDemoRuntimeStatus();
      return NextResponse.json(
        {
          status: "ok",
          mode: "demo",
          db: "demo-fallback",
          redis: "disabled" as RedisHealthState,
          demoMediaFallback: status.demoMediaFallback,
          latencyMs: 0,
          version: APP_VERSION,
          buildRevision,
        },
        { status: 200 }
      );
    } catch (error) {
      return NextResponse.json(
        {
          status: "error",
          mode: "demo",
          db: "demo-fallback-error",
          redis: "disabled" as RedisHealthState,
          error: sanitizeDbError(error),
          version: APP_VERSION,
          buildRevision,
        },
        { status: 500 }
      );
    }
  }

  try {
    const [result, redisStatus] = await Promise.all([
      checkDatabaseHealth(),
      checkRedisHealth(),
    ]);
    return NextResponse.json(
      {
        status: "ok",
        mode: "production",
        db: "connected",
        redis: redisStatus,
        latencyMs: result.latencyMs,
        version: APP_VERSION,
        buildRevision,
      },
      { status: 200 }
    );
  } catch (error) {
    return NextResponse.json(
      {
        status: "error",
        db: "disconnected",
        error: sanitizeDbError(error),
        version: APP_VERSION,
        buildRevision,
      },
      { status: 503 }
    );
  }
}
