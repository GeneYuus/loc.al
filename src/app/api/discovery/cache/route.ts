import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { userPreferences } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import {
  DEFAULT_USER_PREFERENCES,
  getOptionalSession,
  isAllowedCookieOrigin,
} from "@/lib/auth";
import {
  getDiscoveryCacheUsageSummary,
  runDiscoveryCacheGc,
} from "@/lib/cache-budget";
import { encryptSecret } from "@/lib/crypto";
import {
  resolveMinifluxConfigForUser,
  syncMinifluxForUser,
  validateMinifluxBaseUrl,
} from "@/lib/discovery-miniflux";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  getDemoDiscoveryCacheStats,
  updateDemoPreferences,
} from "@/lib/demo-store";
import { normalizeHalfLifeDays } from "@/lib/feed-ranker";
import { SsrfBlockedError } from "@/lib/scraper";
import type { DiscoveryCacheStatsResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function buildDiscoveryCacheStats(
  userId: string
): Promise<DiscoveryCacheStatsResponse> {
  const [[pref], miniflux] = await Promise.all([
    db
      .select({
        discoveryHalfLifeDays: userPreferences.discoveryHalfLifeDays,
        discoveryCacheMaxGb: userPreferences.discoveryCacheMaxGb,
      })
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .limit(1),
    resolveMinifluxConfigForUser(userId),
  ]);

  const halfLifeDays = normalizeHalfLifeDays(
    pref?.discoveryHalfLifeDays ?? DEFAULT_USER_PREFERENCES.discoveryHalfLifeDays
  );
  const maxGb =
    pref?.discoveryCacheMaxGb ?? DEFAULT_USER_PREFERENCES.discoveryCacheMaxGb;
  const usage = await getDiscoveryCacheUsageSummary(maxGb);

  return {
    usedBytes: usage.usedBytes,
    maxBytes: usage.maxBytes,
    maxGb: usage.maxGb,
    percentUsed: usage.percentUsed,
    itemCount: usage.itemCount,
    countsBySource: usage.countsBySource,
    halfLifeDays,
    minifluxEnabled: miniflux.enabled,
    minifluxEffectiveUrl: miniflux.baseUrl,
    minifluxCustomUrl: miniflux.customUrl,
    minifluxHasUserApiKey: miniflux.hasUserApiKey,
    minifluxHasEnvApiKey: miniflux.hasEnvApiKey,
    minifluxConfigured: miniflux.configured,
    minifluxLastSyncedAt: miniflux.lastSyncedAt
      ? miniflux.lastSyncedAt.toISOString()
      : null,
  };
}

export async function GET(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const stats = await getDemoDiscoveryCacheStats();
      return NextResponse.json(stats);
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to view Discovery cache settings.", requiresAuth: true },
        { status: 401 }
      );
    }

    const stats = await buildDiscoveryCacheStats(session.user.id);
    return NextResponse.json(stats);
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
      const body = (await request.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      if (!body || typeof body !== "object") {
        return NextResponse.json(
          { error: "Invalid JSON payload." },
          { status: 400 }
        );
      }
      const patch: Partial<{
        discoveryHalfLifeDays: number;
        discoveryCacheMaxGb: number;
        minifluxEnabled: boolean;
      }> = {};
      if (
        typeof body.halfLifeDays === "number" &&
        Number.isInteger(body.halfLifeDays) &&
        body.halfLifeDays >= 3 &&
        body.halfLifeDays <= 90
      ) {
        patch.discoveryHalfLifeDays = body.halfLifeDays;
      }
      if (
        typeof body.maxGb === "number" &&
        Number.isFinite(body.maxGb) &&
        body.maxGb >= 0.25 &&
        body.maxGb <= 500
      ) {
        patch.discoveryCacheMaxGb = Math.round(body.maxGb * 100) / 100;
      }
      if (typeof body.minifluxEnabled === "boolean") {
        patch.minifluxEnabled = body.minifluxEnabled;
      }
      await updateDemoPreferences(patch);
      const stats = await getDemoDiscoveryCacheStats();
      return NextResponse.json(stats);
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to update Discovery cache settings.", requiresAuth: true },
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

    let nextHalfLife =
      existing?.discoveryHalfLifeDays ??
      DEFAULT_USER_PREFERENCES.discoveryHalfLifeDays;
    let nextMaxGb =
      existing?.discoveryCacheMaxGb ??
      DEFAULT_USER_PREFERENCES.discoveryCacheMaxGb;
    let nextMinifluxEnabled =
      existing?.minifluxEnabled ?? DEFAULT_USER_PREFERENCES.minifluxEnabled;
    let nextMinifluxUrl = existing?.minifluxUrl ?? null;
    let nextMinifluxApiKeyEnc = existing?.minifluxApiKeyEnc ?? null;

    if (body.halfLifeDays !== undefined) {
      if (
        typeof body.halfLifeDays !== "number" ||
        !Number.isInteger(body.halfLifeDays) ||
        body.halfLifeDays < 3 ||
        body.halfLifeDays > 90
      ) {
        return NextResponse.json(
          { error: "halfLifeDays must be an integer between 3 and 90." },
          { status: 400 }
        );
      }
      nextHalfLife = body.halfLifeDays;
    }

    if (body.maxGb !== undefined) {
      if (
        typeof body.maxGb !== "number" ||
        !Number.isFinite(body.maxGb) ||
        body.maxGb < 0.25 ||
        body.maxGb > 500
      ) {
        return NextResponse.json(
          { error: "maxGb must be between 0.25 and 500 GB." },
          { status: 400 }
        );
      }
      nextMaxGb = Math.round(body.maxGb * 100) / 100;
    }

    if (body.minifluxEnabled !== undefined) {
      if (typeof body.minifluxEnabled !== "boolean") {
        return NextResponse.json(
          { error: "minifluxEnabled must be a boolean." },
          { status: 400 }
        );
      }
      nextMinifluxEnabled = body.minifluxEnabled;
    }

    if (body.minifluxUrl !== undefined) {
      if (body.minifluxUrl === null || body.minifluxUrl === "") {
        nextMinifluxUrl = null;
      } else if (typeof body.minifluxUrl === "string") {
        try {
          nextMinifluxUrl = await validateMinifluxBaseUrl(body.minifluxUrl);
        } catch (err) {
          const status = err instanceof SsrfBlockedError ? 400 : 400;
          return NextResponse.json(
            {
              error:
                err instanceof Error ? err.message : "Invalid Miniflux URL.",
            },
            { status }
          );
        }
      } else {
        return NextResponse.json(
          { error: "minifluxUrl must be a string or null." },
          { status: 400 }
        );
      }
    }

    if (body.clearMinifluxApiKey === true) {
      nextMinifluxApiKeyEnc = null;
    } else if (
      typeof body.minifluxApiKey === "string" &&
      body.minifluxApiKey.trim().length > 0
    ) {
      nextMinifluxApiKeyEnc = encryptSecret(body.minifluxApiKey.trim());
    }

    const now = new Date();
    await db
      .insert(userPreferences)
      .values({
        userId: session.user.id,
        discoveryHalfLifeDays: nextHalfLife,
        discoveryCacheMaxGb: nextMaxGb,
        minifluxEnabled: nextMinifluxEnabled,
        minifluxUrl: nextMinifluxUrl,
        minifluxApiKeyEnc: nextMinifluxApiKeyEnc,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: userPreferences.userId,
        set: {
          discoveryHalfLifeDays: nextHalfLife,
          discoveryCacheMaxGb: nextMaxGb,
          minifluxEnabled: nextMinifluxEnabled,
          minifluxUrl: nextMinifluxUrl,
          minifluxApiKeyEnc: nextMinifluxApiKeyEnc,
          updatedAt: now,
        },
      });

    const stats = await buildDiscoveryCacheStats(session.user.id);
    return NextResponse.json(stats);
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
      const body = (await request.json().catch(() => ({}))) as {
        action?: "sync_miniflux" | "run_gc";
      };
      const stats = await getDemoDiscoveryCacheStats();
      if (body.action === "run_gc") {
        return NextResponse.json({
          gcResult: {
            evictedRows: 0,
            freedBytes: 0,
            remainingBytes: stats.usedBytes,
          },
          stats,
        });
      }
      if (body.action === "sync_miniflux") {
        return NextResponse.json(
          {
            error:
              "Miniflux RSS sync activates once PostgreSQL and your Miniflux server are configured in Docker.",
          },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { error: 'Unsupported action. Use "sync_miniflux" or "run_gc".' },
        { status: 400 }
      );
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to manage Discovery cache.", requiresAuth: true },
        { status: 401 }
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      action?: "sync_miniflux" | "run_gc";
    };

    if (body.action === "sync_miniflux") {
      try {
        const result = await syncMinifluxForUser(session.user.id);
        const stats = await buildDiscoveryCacheStats(session.user.id);
        return NextResponse.json({ result, stats });
      } catch (err) {
        return NextResponse.json(
          {
            error:
              err instanceof Error
                ? err.message
                : "Failed to sync entries from Miniflux.",
          },
          { status: 400 }
        );
      }
    }

    if (body.action === "run_gc") {
      const currentStats = await buildDiscoveryCacheStats(session.user.id);
      const gcResult = await runDiscoveryCacheGc({ maxGb: currentStats.maxGb });
      const stats = await buildDiscoveryCacheStats(session.user.id);
      return NextResponse.json({ gcResult, stats });
    }

    return NextResponse.json(
      { error: 'Unsupported action. Use "sync_miniflux" or "run_gc".' },
      { status: 400 }
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}
