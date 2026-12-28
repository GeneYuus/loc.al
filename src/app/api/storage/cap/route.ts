import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { userPreferences } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  DEFAULT_MEDIA_STORAGE_CAP_GB,
  enforceMediaStorageCap,
  getMediaStorageCapStatus,
  invalidateStorageCapCache,
  MAX_MEDIA_STORAGE_CAP_GB,
  MIN_MEDIA_STORAGE_CAP_GB,
  normalizeEvictionMode,
  STORAGE_EVICTION_TARGET_RATIO,
  type NonOwnedEvictionMode,
} from "@/lib/media-storage-cap";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function buildDemoStorageStatus() {
  const capBytes = DEFAULT_MEDIA_STORAGE_CAP_GB * 1024 * 1024 * 1024;
  return {
    capGb: DEFAULT_MEDIA_STORAGE_CAP_GB,
    capBytes,
    targetBytes: Math.floor(capBytes * STORAGE_EVICTION_TARGET_RATIO),
    autoEvictNonOwnedMedia: true,
    evictionMode: "delete_blocks" as NonOwnedEvictionMode,
    lastEvictionAt: null,
    disk: {
      totalBytes: 0,
      sha256Bytes: 0,
      thumbsBytes: 0,
      discoveryCacheBytes: 0,
      totalFiles: 0,
    },
    breakdown: {
      ownedBlocks: 0,
      ownedDbBytes: 0,
      nonOwnedBlocks: 0,
      nonOwnedWithLocalFile: 0,
      nonOwnedDbBytes: 0,
    },
    percentUsed: 0,
    overCap: false,
    ownedExceedsCap: false,
  };
}

export async function GET(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      return NextResponse.json(buildDemoStorageStatus());
    }
    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to view local media storage cap.", requiresAuth: true },
        { status: 401 }
      );
    }
    const status = await getMediaStorageCapStatus();
    return NextResponse.json(status);
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin settings update blocked." },
        { status: 403 }
      );
    }
    if (isDemoModeEnabled()) {
      return NextResponse.json(buildDemoStorageStatus());
    }
    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to update local media storage cap.", requiresAuth: true },
        { status: 401 }
      );
    }

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
    }

    const [existing] = await db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, session.user.id))
      .limit(1);

    let nextCapGb = existing?.mediaStorageCapGb ?? DEFAULT_MEDIA_STORAGE_CAP_GB;
    let nextAutoEvict = existing?.autoEvictNonOwnedMedia ?? true;
    let nextMode: NonOwnedEvictionMode = normalizeEvictionMode(
      existing?.nonOwnedEvictionMode
    );

    if (body.capGb !== undefined) {
      if (
        typeof body.capGb !== "number" ||
        !Number.isFinite(body.capGb) ||
        body.capGb < MIN_MEDIA_STORAGE_CAP_GB ||
        body.capGb > MAX_MEDIA_STORAGE_CAP_GB
      ) {
        return NextResponse.json(
          {
            error: `capGb must be between ${MIN_MEDIA_STORAGE_CAP_GB} and ${MAX_MEDIA_STORAGE_CAP_GB} GB.`,
          },
          { status: 400 }
        );
      }
      nextCapGb = Math.round(body.capGb * 100) / 100;
    }

    if (body.autoEvictNonOwnedMedia !== undefined) {
      if (typeof body.autoEvictNonOwnedMedia !== "boolean") {
        return NextResponse.json(
          { error: "autoEvictNonOwnedMedia must be a boolean." },
          { status: 400 }
        );
      }
      nextAutoEvict = body.autoEvictNonOwnedMedia;
    }

    if (body.evictionMode !== undefined) {
      if (
        body.evictionMode !== "delete_blocks" &&
        body.evictionMode !== "dehydrate_media"
      ) {
        return NextResponse.json(
          {
            error:
              'evictionMode must be "delete_blocks" or "dehydrate_media".',
          },
          { status: 400 }
        );
      }
      nextMode = body.evictionMode;
    }

    const now = new Date();
    await db
      .insert(userPreferences)
      .values({
        userId: session.user.id,
        mediaStorageCapGb: nextCapGb,
        autoEvictNonOwnedMedia: nextAutoEvict,
        nonOwnedEvictionMode: nextMode,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: userPreferences.userId,
        set: {
          mediaStorageCapGb: nextCapGb,
          autoEvictNonOwnedMedia: nextAutoEvict,
          nonOwnedEvictionMode: nextMode,
          updatedAt: now,
        },
      });

    invalidateStorageCapCache();

    let evictionResult = null;
    if (body.enforceNow === true && nextAutoEvict) {
      evictionResult = await enforceMediaStorageCap({ force: false });
    }

    const status = await getMediaStorageCapStatus();
    return NextResponse.json({ status, evictionResult });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin action blocked." },
        { status: 403 }
      );
    }
    if (isDemoModeEnabled()) {
      const status = buildDemoStorageStatus();
      return NextResponse.json({
        result: {
          triggered: false,
          dryRun: true,
          evictionMode: "delete_blocks",
          evictedBlocks: 0,
          removedFiles: 0,
          reclaimedBytes: 0,
          orphanFilesRemoved: 0,
          orphanBytesReclaimed: 0,
          discoveryRowsCleared: 0,
          discoveryBytesReclaimed: 0,
          usedBytesBefore: 0,
          usedBytesAfter: 0,
          capBytes: status.capBytes,
          targetBytes: status.targetBytes,
          ownedExceedsCap: false,
        },
        status,
      });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to prune local media storage.", requiresAuth: true },
        { status: 401 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      dryRun?: boolean;
      force?: boolean;
      capGb?: number;
      evictionMode?: NonOwnedEvictionMode;
    };

    const result = await enforceMediaStorageCap({
      dryRun: Boolean(body.dryRun),
      force: body.force !== false,
      capGbOverride:
        typeof body.capGb === "number" && Number.isFinite(body.capGb)
          ? body.capGb
          : undefined,
      modeOverride:
        body.evictionMode === "delete_blocks" ||
        body.evictionMode === "dehydrate_media"
          ? body.evictionMode
          : undefined,
    });
    const status = await getMediaStorageCapStatus();
    return NextResponse.json({ result, status });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
