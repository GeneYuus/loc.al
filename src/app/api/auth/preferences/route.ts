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
  AUTOPILOT_INTERVAL_PRESETS,
  isValidAutopilotInterval,
} from "@/lib/autopilot";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { ensureDemoStoreLoaded, updateDemoPreferences } from "@/lib/demo-store";
import type {
  DefaultChannelViewPreference,
  GridDensityPreference,
  UserPreferencesSummary,
  UserThemePreference,
} from "@/lib/types";

export const runtime = "nodejs";

const VALID_THEMES = new Set<UserThemePreference>([
  "light",
  "dark",
  "dawn",
  "dusk",
  "twilight",
  "system",
]);
const VALID_VIEWS = new Set<DefaultChannelViewPreference>(["grid", "table"]);
const VALID_DENSITIES = new Set<GridDensityPreference>([
  "compact",
  "comfortable",
  "spacious",
]);

function parseBoundedInt(
  value: unknown,
  min: number,
  max: number
): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    return null;
  }
  if (value < min || value > max) {
    return null;
  }
  return value;
}

export async function PATCH(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin preference update blocked." },
        { status: 403 }
      );
    }

    const demoMode = isDemoModeEnabled();
    let session = null;
    let basePreferences: UserPreferencesSummary = { ...DEFAULT_USER_PREFERENCES };

    if (demoMode) {
      const demoStore = await ensureDemoStoreLoaded();
      basePreferences = { ...DEFAULT_USER_PREFERENCES, ...demoStore.preferences };
    } else {
      await ensureDbAndOwner();
      session = await getOptionalSession(request);
      if (!session) {
        return NextResponse.json(
          {
            error: "Sign in to save personal preferences.",
            requiresAuth: true,
          },
          { status: 401 }
        );
      }
      basePreferences = { ...DEFAULT_USER_PREFERENCES, ...session.preferences };
    }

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

    const current: UserPreferencesSummary = {
      ...basePreferences,
    };

    if (body.theme !== undefined) {
      if (
        typeof body.theme !== "string" ||
        !VALID_THEMES.has(body.theme as UserThemePreference)
      ) {
        return NextResponse.json(
          {
            error:
              "Invalid theme. Must be light, dark, dawn, dusk, twilight, or system.",
          },
          { status: 400 }
        );
      }
      current.theme = body.theme as UserThemePreference;
    }

    if (body.defaultChannelView !== undefined) {
      if (
        typeof body.defaultChannelView !== "string" ||
        !VALID_VIEWS.has(
          body.defaultChannelView as DefaultChannelViewPreference
        )
      ) {
        return NextResponse.json(
          { error: "Invalid defaultChannelView. Must be grid or table." },
          { status: 400 }
        );
      }
      current.defaultChannelView =
        body.defaultChannelView as DefaultChannelViewPreference;
    }

    if (body.gridDensity !== undefined) {
      if (
        typeof body.gridDensity !== "string" ||
        !VALID_DENSITIES.has(body.gridDensity as GridDensityPreference)
      ) {
        return NextResponse.json(
          {
            error:
              "Invalid gridDensity. Must be compact, comfortable, or spacious.",
          },
          { status: 400 }
        );
      }
      current.gridDensity = body.gridDensity as GridDensityPreference;
    }

    if (body.showLandingSplash !== undefined) {
      if (typeof body.showLandingSplash !== "boolean") {
        return NextResponse.json(
          { error: "showLandingSplash must be a boolean." },
          { status: 400 }
        );
      }
      current.showLandingSplash = body.showLandingSplash;
    }

    if (body.autoPruneEnabled !== undefined) {
      if (typeof body.autoPruneEnabled !== "boolean") {
        return NextResponse.json(
          { error: "autoPruneEnabled must be a boolean." },
          { status: 400 }
        );
      }
      current.autoPruneEnabled = body.autoPruneEnabled;
    }

    if (body.onlineBlockCap !== undefined) {
      const cap = parseBoundedInt(body.onlineBlockCap, 20, 10000);
      if (cap === null) {
        return NextResponse.json(
          { error: "onlineBlockCap must be an integer between 20 and 10000." },
          { status: 400 }
        );
      }
      current.onlineBlockCap = cap;
    }

    if (body.pruneHighWater !== undefined) {
      const high = parseBoundedInt(body.pruneHighWater, 10, 10000);
      if (high === null) {
        return NextResponse.json(
          { error: "pruneHighWater must be an integer between 10 and 10000." },
          { status: 400 }
        );
      }
      current.pruneHighWater = high;
    }

    if (body.pruneLowWater !== undefined) {
      const low = parseBoundedInt(body.pruneLowWater, 5, 10000);
      if (low === null) {
        return NextResponse.json(
          { error: "pruneLowWater must be an integer between 5 and 10000." },
          { status: 400 }
        );
      }
      current.pruneLowWater = low;
    }

    if (current.pruneHighWater > current.onlineBlockCap) {
      return NextResponse.json(
        { error: "pruneHighWater cannot exceed onlineBlockCap." },
        { status: 400 }
      );
    }

    if (current.pruneLowWater >= current.pruneHighWater) {
      return NextResponse.json(
        { error: "pruneLowWater must be strictly less than pruneHighWater." },
        { status: 400 }
      );
    }

    if (body.syncIntervalMinutes !== undefined) {
      if (!isValidAutopilotInterval(body.syncIntervalMinutes)) {
        return NextResponse.json(
          {
            error: `syncIntervalMinutes must be one of: ${AUTOPILOT_INTERVAL_PRESETS.join(", ")}.`,
          },
          { status: 400 }
        );
      }
      current.syncIntervalMinutes = body.syncIntervalMinutes;
    }

    if (body.pruneIntervalMinutes !== undefined) {
      if (!isValidAutopilotInterval(body.pruneIntervalMinutes)) {
        return NextResponse.json(
          {
            error: `pruneIntervalMinutes must be one of: ${AUTOPILOT_INTERVAL_PRESETS.join(", ")}.`,
          },
          { status: 400 }
        );
      }
      current.pruneIntervalMinutes = body.pruneIntervalMinutes;
    }

    if (body.autoSyncNewChannels !== undefined) {
      if (typeof body.autoSyncNewChannels !== "boolean") {
        return NextResponse.json(
          { error: "autoSyncNewChannels must be a boolean." },
          { status: 400 }
        );
      }
      if (body.autoSyncNewChannels) {
        const hasWriteScope = demoMode
          ? (await getDemoArenaConnectionSummary())?.scope === "write"
          : session?.arenaConnection?.connected &&
            session.arenaConnection.scope === "write";
        if (!hasWriteScope) {
          return NextResponse.json(
            {
              error:
                "Connect a write-scoped Are.na token before enabling automatic upload of newly created local channels.",
            },
            { status: 400 }
          );
        }
      }
      current.autoSyncNewChannels = body.autoSyncNewChannels;
    }

    if (body.discoveryHalfLifeDays !== undefined) {
      const halfLife = parseBoundedInt(body.discoveryHalfLifeDays, 3, 90);
      if (halfLife === null) {
        return NextResponse.json(
          { error: "discoveryHalfLifeDays must be an integer between 3 and 90." },
          { status: 400 }
        );
      }
      current.discoveryHalfLifeDays = halfLife;
    }

    if (body.discoveryCacheMaxGb !== undefined) {
      const maxGb =
        typeof body.discoveryCacheMaxGb === "number"
          ? body.discoveryCacheMaxGb
          : Number.NaN;
      if (!Number.isFinite(maxGb) || maxGb < 0.25 || maxGb > 500) {
        return NextResponse.json(
          { error: "discoveryCacheMaxGb must be between 0.25 and 500." },
          { status: 400 }
        );
      }
      current.discoveryCacheMaxGb = Math.round(maxGb * 100) / 100;
    }

    if (body.minifluxEnabled !== undefined) {
      if (typeof body.minifluxEnabled !== "boolean") {
        return NextResponse.json(
          { error: "minifluxEnabled must be a boolean." },
          { status: 400 }
        );
      }
      current.minifluxEnabled = body.minifluxEnabled;
    }

    if (demoMode) {
      const savedDemo = await updateDemoPreferences(current);
      return NextResponse.json({ preferences: savedDemo });
    }

    const now = new Date();
    const [saved] = await db
      .insert(userPreferences)
      .values({
        userId: session!.user.id,
        theme: current.theme,
        defaultChannelView: current.defaultChannelView,
        gridDensity: current.gridDensity,
        showLandingSplash: current.showLandingSplash,
        autoPruneEnabled: current.autoPruneEnabled,
        onlineBlockCap: current.onlineBlockCap,
        pruneHighWater: current.pruneHighWater,
        pruneLowWater: current.pruneLowWater,
        syncIntervalMinutes: current.syncIntervalMinutes,
        pruneIntervalMinutes: current.pruneIntervalMinutes,
        autoSyncNewChannels: current.autoSyncNewChannels,
        discoveryHalfLifeDays: current.discoveryHalfLifeDays,
        discoveryCacheMaxGb: current.discoveryCacheMaxGb,
        minifluxEnabled: current.minifluxEnabled,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: userPreferences.userId,
        set: {
          theme: current.theme,
          defaultChannelView: current.defaultChannelView,
          gridDensity: current.gridDensity,
          showLandingSplash: current.showLandingSplash,
          autoPruneEnabled: current.autoPruneEnabled,
          onlineBlockCap: current.onlineBlockCap,
          pruneHighWater: current.pruneHighWater,
          pruneLowWater: current.pruneLowWater,
          syncIntervalMinutes: current.syncIntervalMinutes,
          pruneIntervalMinutes: current.pruneIntervalMinutes,
          autoSyncNewChannels: current.autoSyncNewChannels,
          discoveryHalfLifeDays: current.discoveryHalfLifeDays,
          discoveryCacheMaxGb: current.discoveryCacheMaxGb,
          minifluxEnabled: current.minifluxEnabled,
          updatedAt: now,
        },
      })
      .returning();

    return NextResponse.json({
      preferences: {
        theme: saved.theme,
        defaultChannelView: saved.defaultChannelView,
        gridDensity: saved.gridDensity,
        showLandingSplash: saved.showLandingSplash,
        autoPruneEnabled: saved.autoPruneEnabled,
        onlineBlockCap: saved.onlineBlockCap,
        pruneHighWater: saved.pruneHighWater,
        pruneLowWater: saved.pruneLowWater,
        syncIntervalMinutes: saved.syncIntervalMinutes,
        pruneIntervalMinutes: saved.pruneIntervalMinutes,
        autoSyncNewChannels: saved.autoSyncNewChannels,
        discoveryHalfLifeDays: saved.discoveryHalfLifeDays,
        discoveryCacheMaxGb: saved.discoveryCacheMaxGb,
        minifluxEnabled: saved.minifluxEnabled,
      } satisfies UserPreferencesSummary,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function GET(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const store = await ensureDemoStoreLoaded();
      return NextResponse.json({ preferences: { ...store.preferences } });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json({
        preferences: { ...DEFAULT_USER_PREFERENCES },
      });
    }

    const [row] = await db
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, session.user.id))
      .limit(1);

    return NextResponse.json({
      preferences: row
        ? {
            theme: row.theme,
            defaultChannelView: row.defaultChannelView,
            gridDensity: row.gridDensity,
            showLandingSplash: row.showLandingSplash,
            autoPruneEnabled: row.autoPruneEnabled,
            onlineBlockCap: row.onlineBlockCap,
            pruneHighWater: row.pruneHighWater,
            pruneLowWater: row.pruneLowWater,
            syncIntervalMinutes: row.syncIntervalMinutes,
            pruneIntervalMinutes: row.pruneIntervalMinutes,
            autoSyncNewChannels: row.autoSyncNewChannels,
            discoveryHalfLifeDays: row.discoveryHalfLifeDays,
            discoveryCacheMaxGb: row.discoveryCacheMaxGb,
            minifluxEnabled: row.minifluxEnabled,
          }
        : { ...DEFAULT_USER_PREFERENCES },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
