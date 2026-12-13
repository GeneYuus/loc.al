import { NextResponse, type NextRequest } from "next/server";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { clearEphemeralDiscoveryCache } from "@/lib/cache-budget";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { clearDemoDiscoveryCache } from "@/lib/demo-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Purges ONLY the ephemeral `discovery_items` table and `<MEDIA_ROOT>/discovery-cache/`.
 * Permanent vault `blocks`, `channels`, and `/data/media/sha256` + `/thumbs` are never touched.
 */
export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin cache clear blocked." },
        { status: 403 }
      );
    }

    if (isDemoModeEnabled()) {
      const result = await clearDemoDiscoveryCache();
      return NextResponse.json({
        clearedRows: result.clearedRows,
        clearedBytes: result.clearedBytes,
        notice: `Cleared ${result.clearedRows} ephemeral discovery ${
          result.clearedRows === 1 ? "item" : "items"
        }. Permanent demo archive untouched.`,
      });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to clear the ephemeral discovery cache.", requiresAuth: true },
        { status: 401 }
      );
    }

    const result = await clearEphemeralDiscoveryCache();
    return NextResponse.json({
      clearedRows: result.clearedRows,
      clearedBytes: result.clearedBytes,
      notice: `Cleared ${result.clearedRows} ephemeral discovery ${
        result.clearedRows === 1 ? "item" : "items"
      }. Permanent vault untouched.`,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
