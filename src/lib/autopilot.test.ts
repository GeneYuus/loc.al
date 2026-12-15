import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AUTOPILOT_INTERVAL_OPTIONS,
  AUTOPILOT_INTERVAL_PRESETS,
  DEFAULT_PRUNE_INTERVAL_MINUTES,
  DEFAULT_SYNC_INTERVAL_MINUTES,
  computeNextScheduledRunAt,
  formatAutopilotInterval,
  isAutopilotRunDue,
  isValidAutopilotInterval,
  normalizeAutopilotInterval,
} from "@/lib/autopilot";
import { AUTOPILOT_TICK_INTERVAL_MS, PERIODIC_SYNC_INTERVAL_MS } from "@/lib/queue";

describe("autopilot interval presets & scheduling math", () => {
  it("exposes the exact choosable preset intervals", () => {
    assert.deepEqual(
      [...AUTOPILOT_INTERVAL_PRESETS],
      [0, 5, 15, 30, 60, 360, 1440]
    );
    assert.equal(AUTOPILOT_INTERVAL_OPTIONS.length, 7);
    assert.equal(DEFAULT_SYNC_INTERVAL_MINUTES, 15);
    assert.equal(DEFAULT_PRUNE_INTERVAL_MINUTES, 15);
  });

  it("accepts only allowlisted presets and rejects arbitrary or invalid values", () => {
    for (const preset of AUTOPILOT_INTERVAL_PRESETS) {
      assert.equal(isValidAutopilotInterval(preset), true);
    }
    for (const bad of [-5, -1, 1, 7, 10, 15.5, 45, 90, 2000, NaN, Infinity, "15", null, undefined]) {
      assert.equal(isValidAutopilotInterval(bad), false);
    }
  });

  it("normalizes unknown values to the supplied fallback preset", () => {
    assert.equal(normalizeAutopilotInterval(30, 15), 30);
    assert.equal(normalizeAutopilotInterval(0, 15), 0);
    assert.equal(normalizeAutopilotInterval(99, 15), 15);
    assert.equal(normalizeAutopilotInterval("60", 30), 30);
    assert.equal(normalizeAutopilotInterval(undefined, 60), 60);
  });

  it("formats interval labels clearly for UI copy", () => {
    assert.equal(formatAutopilotInterval(0), "Off");
    assert.equal(formatAutopilotInterval(5), "Every 5m");
    assert.equal(formatAutopilotInterval(15), "Every 15m");
    assert.equal(formatAutopilotInterval(30), "Every 30m");
    assert.equal(formatAutopilotInterval(60), "Every 1h");
    assert.equal(formatAutopilotInterval(360), "Every 6h");
    assert.equal(formatAutopilotInterval(1440), "Every 24h");
  });

  it("evaluates due state accurately across Off, first-run, waiting, and overdue windows", () => {
    const now = new Date("2026-12-14T12:00:00.000Z");

    // Off is never due
    assert.equal(isAutopilotRunDue(0, null, now), false);
    assert.equal(isAutopilotRunDue(0, new Date("2026-12-13T00:00:00.000Z"), now), false);

    // Never ran yet -> immediately due when interval > 0
    assert.equal(isAutopilotRunDue(15, null, now), true);

    // Ran 10 minutes ago on a 15m schedule -> not due
    assert.equal(
      isAutopilotRunDue(15, new Date("2026-12-14T11:50:00.000Z"), now),
      false
    );

    // Ran exactly 15 minutes ago -> due
    assert.equal(
      isAutopilotRunDue(15, new Date("2026-12-14T11:45:00.000Z"), now),
      true
    );

    // Ran 20 minutes ago on a 15m schedule -> due
    assert.equal(
      isAutopilotRunDue(15, new Date("2026-12-14T11:40:00.000Z"), now),
      true
    );
  });

  it("computes next scheduled run ISO timestamps cleanly", () => {
    const now = new Date("2026-12-14T12:00:00.000Z");

    // Off -> null
    assert.equal(computeNextScheduledRunAt(0, null, now), null);

    // Never ran -> due on next 1-minute coordinator tick
    assert.equal(
      computeNextScheduledRunAt(15, null, now),
      "2026-12-14T12:01:00.000Z"
    );

    // Ran 5m ago on 15m cadence -> 10m in future
    assert.equal(
      computeNextScheduledRunAt(15, new Date("2026-12-14T11:55:00.000Z"), now),
      "2026-12-14T12:10:00.000Z"
    );

    // Overdue -> clamped to next 1-minute coordinator tick
    assert.equal(
      computeNextScheduledRunAt(15, new Date("2026-12-14T11:00:00.000Z"), now),
      "2026-12-14T12:01:00.000Z"
    );
  });

  it("runs the autopilot coordinator tick every 60 seconds", () => {
    assert.equal(AUTOPILOT_TICK_INTERVAL_MS, 60_000);
    assert.equal(PERIODIC_SYNC_INTERVAL_MS, 60_000);
  });
});

describe("autopilot preferences & status APIs (demo mode)", () => {
  it("validates interval presets and gates autoSyncNewChannels to write-scoped credentials", async () => {
    const prevDemo = process.env.LOCAL_DEMO_MODE;
    process.env.LOCAL_DEMO_MODE = "1";
    try {
      const { PATCH } = await import("@/app/api/auth/preferences/route");
      const { GET: getSyncStatus } = await import("@/app/api/sync/status/route");
      const { GET: getQuota } = await import("@/app/api/sync/quota/route");
      const { NextRequest } = await import("next/server");

      const browserHeaders = {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
      };

      // 1. Reject non-allowlisted sync interval
      const badSyncReq = new NextRequest("http://localhost:3000/api/auth/preferences", {
        method: "PATCH",
        headers: browserHeaders,
        body: JSON.stringify({ syncIntervalMinutes: 7 }),
      });
      const badSyncRes = await PATCH(badSyncReq);
      assert.equal(badSyncRes.status, 400);

      // 2. Reject non-allowlisted prune interval
      const badPruneReq = new NextRequest("http://localhost:3000/api/auth/preferences", {
        method: "PATCH",
        headers: browserHeaders,
        body: JSON.stringify({ pruneIntervalMinutes: 12 }),
      });
      const badPruneRes = await PATCH(badPruneReq);
      assert.equal(badPruneRes.status, 400);

      // 3. Reject autoSyncNewChannels=true when no write-scoped credential is connected
      const badAutoChannelReq = new NextRequest("http://localhost:3000/api/auth/preferences", {
        method: "PATCH",
        headers: browserHeaders,
        body: JSON.stringify({ autoSyncNewChannels: true }),
      });
      const badAutoChannelRes = await PATCH(badAutoChannelReq);
      assert.equal(badAutoChannelRes.status, 400);

      // 4. Accept valid preset intervals and reflect them in /api/sync/status & /api/sync/quota
      const okReq = new NextRequest("http://localhost:3000/api/auth/preferences", {
        method: "PATCH",
        headers: browserHeaders,
        body: JSON.stringify({
          syncIntervalMinutes: 5,
          pruneIntervalMinutes: 30,
          autoSyncNewChannels: false,
        }),
      });
      const okRes = await PATCH(okReq);
      assert.equal(okRes.status, 200);
      const okJson = (await okRes.json()) as {
        preferences: {
          syncIntervalMinutes: number;
          pruneIntervalMinutes: number;
          autoSyncNewChannels: boolean;
        };
      };
      assert.equal(okJson.preferences.syncIntervalMinutes, 5);
      assert.equal(okJson.preferences.pruneIntervalMinutes, 30);
      assert.equal(okJson.preferences.autoSyncNewChannels, false);

      const statusRes = await getSyncStatus(
        new NextRequest("http://localhost:3000/api/sync/status")
      );
      assert.equal(statusRes.status, 200);
      const statusJson = (await statusRes.json()) as {
        autopilot?: {
          syncIntervalMinutes: number;
          pruneIntervalMinutes: number;
          autoSyncNewChannels: boolean;
        };
      };
      assert.equal(statusJson.autopilot?.syncIntervalMinutes, 5);
      assert.equal(statusJson.autopilot?.pruneIntervalMinutes, 30);
      assert.equal(statusJson.autopilot?.autoSyncNewChannels, false);

      const quotaRes = await getQuota(
        new NextRequest("http://localhost:3000/api/sync/quota")
      );
      assert.equal(quotaRes.status, 200);
      const quotaJson = (await quotaRes.json()) as {
        pruneIntervalMinutes?: number;
      };
      assert.equal(quotaJson.pruneIntervalMinutes, 30);

      // Restore defaults so demo store stays clean
      const resetReq = new NextRequest("http://localhost:3000/api/auth/preferences", {
        method: "PATCH",
        headers: browserHeaders,
        body: JSON.stringify({
          syncIntervalMinutes: DEFAULT_SYNC_INTERVAL_MINUTES,
          pruneIntervalMinutes: DEFAULT_PRUNE_INTERVAL_MINUTES,
          autoSyncNewChannels: false,
        }),
      });
      await PATCH(resetReq);
    } finally {
      if (prevDemo === undefined) {
        delete process.env.LOCAL_DEMO_MODE;
      } else {
        process.env.LOCAL_DEMO_MODE = prevDemo;
      }
    }
  });
});
