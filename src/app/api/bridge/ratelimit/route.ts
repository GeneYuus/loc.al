import { NextResponse, type NextRequest } from "next/server";
import { sanitizeServerError } from "@/lib/api-helpers";
import { createArenaV3ClientForUser } from "@/lib/arena-bridge";
import { getArenaUserAgent } from "@/lib/arena-v3-client";
import { getOptionalSession } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";

export const runtime = "nodejs";

/**
 * Exposes live per-user (or guest/server) Are.na v3.0.0 dual-bucket rate-limit
 * telemetry (`read-minute`, `write-minute`, `write-hour`) for `/settings/sync`.
 * Never returns tokens or secret material.
 */
export async function GET(request: NextRequest) {
  if (isDemoModeEnabled()) {
    return NextResponse.json(
      {
        telemetry: {
          identityKey: "demo-preview",
          source: "none",
          arenaUserId: null,
          arenaUsername: null,
          tier: "guest",
          redisConnected: false,
          buckets: {
            "read-minute": {
              bucket: "read-minute",
              limit: 60,
              remaining: 60,
              resetAt: null,
              pausedUntil: null,
              source: "default",
              updatedAt: null,
            },
            "write-minute": {
              bucket: "write-minute",
              limit: 30,
              remaining: 30,
              resetAt: null,
              pausedUntil: null,
              source: "default",
              updatedAt: null,
            },
            "write-hour": {
              bucket: "write-hour",
              limit: 300,
              remaining: 300,
              resetAt: null,
              pausedUntil: null,
              source: "default",
              updatedAt: null,
            },
          },
        },
        userAgent: getArenaUserAgent(),
        writeEnabled: false,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    let userId: string | null = null;
    try {
      const session = await getOptionalSession(request);
      userId = session?.user.id ?? null;
    } catch {
      // Fall back cleanly to guest/server identity if DB is offline
      userId = null;
    }

    const client = await createArenaV3ClientForUser(userId);
    const telemetry = await client.getRateLimitTelemetry();

    return NextResponse.json(
      {
        telemetry,
        userAgent: client.userAgent,
        writeEnabled: client.writeEnabled,
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (error) {
    const sanitized = sanitizeServerError(error);
    return NextResponse.json(
      { error: sanitized.message },
      { status: sanitized.status }
    );
  }
}
