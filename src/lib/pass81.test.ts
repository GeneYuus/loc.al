import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  CHANNEL_REFRESH_SYNC_COOLDOWN_MS,
  consumeInitialDocumentRefresh,
  detectPageNavigationType,
  GLOBAL_REFRESH_SYNC_COOLDOWN_MS,
  GROUP_REFRESH_SYNC_COOLDOWN_MS,
  isBrowserPageReload,
  PROFILE_REFRESH_SYNC_COOLDOWN_MS,
  resetPageRefreshSyncStateForTests,
  runChannelPageRefreshSync,
  runGlobalPageRefreshSync,
  runMirroredGroupPageRefreshSync,
  runOwnerProfilePageRefreshSync,
} from "./page-refresh-sync";
import { detectExplicitArenaCollaboratorFromRemoteChannel } from "./channel-collaborators";
import { reconcileDemoOwnerCollaborativeChannels } from "./demo-arena-sync";
import { getDemoProfile } from "./demo-store";
import type { ArenaV3Client } from "./arena-v3-client";
import type { VaultMutationInput } from "./vault-events";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe("Pass 81: Page-Refresh Auto-Sync & Collaborative Hydration", () => {
  it("detects browser reload vs normal navigation and gates initial document refresh strictly to initial path", () => {
    const reloadPerf = {
      getEntriesByType: () => [{ type: "reload" }] as unknown as PerformanceEntryList,
    };
    const navPerf = {
      getEntriesByType: () => [{ type: "navigate" }] as unknown as PerformanceEntryList,
    };
    assert.equal(detectPageNavigationType(reloadPerf), "reload");
    assert.equal(isBrowserPageReload(reloadPerf), true);
    assert.equal(detectPageNavigationType(navPerf), "navigate");
    assert.equal(isBrowserPageReload(navPerf), false);

    resetPageRefreshSyncStateForTests({ initialPathname: "/alice/shared-board" });
    // First mount on the initial loaded/reloaded path consumes once
    assert.equal(
      consumeInitialDocumentRefresh("channel:shared-board", "/alice/shared-board"),
      true
    );
    // Duplicate mount for same scope is skipped
    assert.equal(
      consumeInitialDocumentRefresh("channel:shared-board", "/alice/shared-board"),
      false
    );
    // Subsequent SPA navigation to a different path does NOT trigger page-refresh sync
    assert.equal(
      consumeInitialDocumentRefresh("channel:other-board", "/alice/other-board"),
      false
    );
  });

  it("runGlobalPageRefreshSync triggers incremental pull, enforces 30s cooldown, and polls queued Production runs to completion", async () => {
    const storage = new MemoryStorage();
    resetPageRefreshSyncStateForTests({ storage });

    // Unauthenticated visitors never trigger sync
    const guestRes = await runGlobalPageRefreshSync({
      authenticated: false,
      arenaConnected: true,
      storage,
    });
    assert.equal(guestRes.triggered, false);
    assert.equal(guestRes.reason, "skipped_unauthenticated");

    let clock = 1_700_000_000_000;
    const calls: string[] = [];
    const emitted: VaultMutationInput[] = [];
    let statusPolls = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "/api/sync/trigger") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        assert.equal(body.direction, "pull");
        assert.equal(body.forceFull, false);
        assert.equal(body.bypassCache, true);
        return new Response(
          JSON.stringify({
            skipped: false,
            coalesced: false,
            run: {
              id: "run-prod-1",
              userId: "u-1",
              direction: "pull",
              status: "queued",
              channelsSynced: 0,
              blocksPulled: 0,
              blocksPushed: 0,
              mediaArchived: 0,
              errorSummary: null,
              startedAt: new Date(clock).toISOString(),
              finishedAt: null,
            },
          }),
          { status: 202 }
        );
      }
      if (url === "/api/sync/status") {
        statusPolls += 1;
        return new Response(
          JSON.stringify({
            runs: [
              {
                id: "run-prod-1",
                userId: "u-1",
                direction: "pull",
                status: statusPolls >= 2 ? "completed" : "running",
                channelsSynced: statusPolls >= 2 ? 2 : 0,
                blocksPulled: statusPolls >= 2 ? 5 : 0,
                blocksPushed: 0,
                mediaArchived: 0,
                errorSummary: null,
                startedAt: new Date(clock).toISOString(),
                finishedAt: statusPolls >= 2 ? new Date(clock + 1000).toISOString() : null,
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    const res1 = await runGlobalPageRefreshSync({
      authenticated: true,
      arenaConnected: true,
      storage,
      now: () => clock,
      fetchFn: mockFetch,
      sleepFn: async () => undefined,
      pollDelaysMs: [10, 10, 10],
      emitMutation: (m) => emitted.push(m),
    });

    assert.equal(res1.triggered, true);
    assert.equal(res1.reason, "completed");
    assert.equal(res1.emittedUpdate, true);
    assert.equal(statusPolls, 2);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0]?.kind, "sync-completed");

    // Rapid reload within 30s cooldown is skipped cleanly
    clock += GLOBAL_REFRESH_SYNC_COOLDOWN_MS - 1_000;
    const res2 = await runGlobalPageRefreshSync({
      authenticated: true,
      arenaConnected: true,
      storage,
      now: () => clock,
      fetchFn: mockFetch,
      sleepFn: async () => undefined,
      emitMutation: (m) => emitted.push(m),
    });
    assert.equal(res2.triggered, false);
    assert.equal(res2.reason, "skipped_cooldown");

    // After 30s cooldown elapses, synchronous Demo completion emits immediately
    clock += 2_000;
    const demoFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          skipped: false,
          coalesced: false,
          run: {
            id: "run-demo-1",
            userId: "demo",
            direction: "pull",
            status: "completed",
            channelsSynced: 1,
            blocksPulled: 3,
            blocksPushed: 0,
            mediaArchived: 0,
            errorSummary: null,
            startedAt: new Date(clock).toISOString(),
            finishedAt: new Date(clock).toISOString(),
          },
        }),
        { status: 200 }
      );
    const res3 = await runGlobalPageRefreshSync({
      authenticated: true,
      arenaConnected: true,
      storage,
      now: () => clock,
      fetchFn: demoFetch,
      emitMutation: (m) => emitted.push(m),
    });
    assert.equal(res3.triggered, true);
    assert.equal(res3.emittedUpdate, true);
    assert.equal(emitted.length, 2);
  });

  it("runGlobalPageRefreshSync, runOwnerProfilePageRefreshSync, runChannelPageRefreshSync, and runMirroredGroupPageRefreshSync fail silently offline and enforce per-scope cooldowns", async () => {
    const storage = new MemoryStorage();
    resetPageRefreshSyncStateForTests({ storage });
    let clock = 1_700_000_500_000;

    // Offline failure never throws
    const offlineFetch: typeof fetch = async () => {
      throw new Error("ECONNREFUSED");
    };
    const offlineGlobal = await runGlobalPageRefreshSync({
      authenticated: true,
      arenaConnected: true,
      storage,
      now: () => clock,
      fetchFn: offlineFetch,
    });
    assert.equal(offlineGlobal.triggered, false);
    assert.equal(offlineGlobal.reason, "skipped_error");

    // Owner profile refresh sync
    const profileEmitted: VaultMutationInput[] = [];
    const profileFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          reconciledCollaborators: 2,
          newlyDiscoveredChannels: 1,
        }),
        { status: 200 }
      );
    const profRes1 = await runOwnerProfilePageRefreshSync({
      username: "gene",
      authenticated: true,
      arenaConnected: true,
      storage,
      now: () => clock,
      fetchFn: profileFetch,
      emitMutation: (m) => profileEmitted.push(m),
    });
    assert.equal(profRes1.triggered, true);
    assert.equal(profRes1.reconciledCollaborators, 2);
    assert.equal(profRes1.newlyDiscoveredChannels, 1);
    assert.equal(profileEmitted.length, 1);

    // Cooldown prevents immediate re-trigger on rapid F5
    clock += PROFILE_REFRESH_SYNC_COOLDOWN_MS - 500;
    const profRes2 = await runOwnerProfilePageRefreshSync({
      username: "gene",
      authenticated: true,
      arenaConnected: true,
      storage,
      now: () => clock,
      fetchFn: profileFetch,
    });
    assert.equal(profRes2.triggered, false);

    // Channel page refresh sync skips local-only boards
    const localOnlyRes = await runChannelPageRefreshSync({
      slug: "private-notes",
      authenticated: true,
      arenaConnected: true,
      isArenaLinked: false,
      storage,
      now: () => clock,
    });
    assert.equal(localOnlyRes.triggered, false);

    // Channel page refresh sync pulls mirrored boards and respects 20s cooldown
    const chFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          channel: { id: "ch-1", slug: "collab-board", title: "Collab Board", connections: [] },
          totalConnections: 12,
          page: 1,
          per: 48,
        }),
        { status: 200 }
      );
    const chRes1 = await runChannelPageRefreshSync({
      slug: "collab-board",
      ownerHint: "alice",
      authenticated: true,
      arenaConnected: true,
      isArenaLinked: true,
      storage,
      now: () => clock,
      fetchFn: chFetch,
    });
    assert.equal(chRes1.triggered, true);
    assert.equal(chRes1.payload?.channel?.slug, "collab-board");

    clock += CHANNEL_REFRESH_SYNC_COOLDOWN_MS - 500;
    const chRes2 = await runChannelPageRefreshSync({
      slug: "collab-board",
      authenticated: true,
      arenaConnected: true,
      isArenaLinked: true,
      storage,
      now: () => clock,
      fetchFn: chFetch,
    });
    assert.equal(chRes2.triggered, false);

    // Mirrored group refresh skips unmirrored groups and respects 30s cooldown
    const grpEmitted: VaultMutationInput[] = [];
    const grpUnmirrored = await runMirroredGroupPageRefreshSync({
      slug: "design-collective",
      isMirrored: false,
      authenticated: true,
      arenaConnected: true,
      storage,
      now: () => clock,
    });
    assert.equal(grpUnmirrored.triggered, false);

    const grpFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 });
    const grpRes1 = await runMirroredGroupPageRefreshSync({
      slug: "design-collective",
      isMirrored: true,
      authenticated: true,
      arenaConnected: true,
      storage,
      now: () => clock,
      fetchFn: grpFetch,
      emitMutation: (m) => grpEmitted.push(m),
    });
    assert.equal(grpRes1.triggered, true);
    assert.equal(grpEmitted[0]?.kind, "mirror-updated");

    clock += GROUP_REFRESH_SYNC_COOLDOWN_MS - 1_000;
    const grpRes2 = await runMirroredGroupPageRefreshSync({
      slug: "design-collective",
      isMirrored: true,
      authenticated: true,
      arenaConnected: true,
      storage,
      now: () => clock,
      fetchFn: grpFetch,
    });
    assert.equal(grpRes2.triggered, false);
  });

  it("detectExplicitArenaCollaboratorFromRemoteChannel accurately grants private and closed collaborators without false positives on open channels", () => {
    // Private channel returned by Are.na -> explicit collaborator
    assert.deepEqual(
      detectExplicitArenaCollaboratorFromRemoteChannel({
        visibility: "private",
        can: { add_to: true },
      }),
      { isCollaborator: true, canAddBlocks: true }
    );

    // Closed channel where viewer can add -> explicit collaborator
    assert.deepEqual(
      detectExplicitArenaCollaboratorFromRemoteChannel({
        visibility: "closed",
        can: { add_to: true },
      }),
      { isCollaborator: true, canAddBlocks: true }
    );

    // Closed channel where viewer cannot add -> NOT a collaborator
    assert.deepEqual(
      detectExplicitArenaCollaboratorFromRemoteChannel({
        visibility: "closed",
        can: { add_to: false },
      }),
      { isCollaborator: false, canAddBlocks: false }
    );

    // Public/open channel browsed directly -> NOT falsely marked as collaborator
    assert.deepEqual(
      detectExplicitArenaCollaboratorFromRemoteChannel({
        visibility: "public",
        can: { add_to: true },
      }),
      { isCollaborator: false, canAddBlocks: false }
    );

    // Public/open channel discovered inside user's own profile/groups -> collaborator
    assert.deepEqual(
      detectExplicitArenaCollaboratorFromRemoteChannel(
        { visibility: "public", can: { add_to: true } },
        { fromUserProfileContents: true }
      ),
      { isCollaborator: true, canAddBlocks: true }
    );
  });

  it("reconcileDemoOwnerCollaborativeChannels pulls newly discovered collaborative channels and surfaces them on the Demo owner profile", async () => {
    const fakeClient = {
      isAuthenticated: true,
      users: {
        contents: async () => ({
          data: [
            {
              id: 881001,
              type: "Channel",
              base_type: "Channel",
              slug: "pass81-shared-studio",
              title: "Pass 81 Shared Studio",
              visibility: "closed",
              can: { add_to: true },
              owner: {
                id: 999111,
                type: "User",
                slug: "studio-partner",
                name: "Studio Partner",
              },
              counts: { contents: 1, blocks: 1 },
              created_at: "2026-01-01T00:00:00.000Z",
              updated_at: "2026-01-02T00:00:00.000Z",
            },
          ],
          meta: { has_more_pages: false, next_page: null },
        }),
        groups: async () => ({ data: [] }),
      },
      search: {
        query: async () => ({ data: [], meta: { has_more_pages: false, next_page: null } }),
      },
      groups: {
        contents: async () => ({ data: [], meta: { has_more_pages: false, next_page: null } }),
      },
      channels: {
        contents: async () => ({
          data: [
            {
              id: 881999,
              type: "Text",
              base_type: "Block",
              title: "Studio Kickoff Note",
              content: { markdown: "Synced on refresh", plain: "Synced on refresh" },
              user: {
                id: 999111,
                slug: "studio-partner",
                name: "Studio Partner",
              },
              created_at: "2026-01-02T00:00:00.000Z",
              updated_at: "2026-01-02T00:00:00.000Z",
            },
          ],
          meta: { has_more_pages: false, next_page: null },
        }),
      },
    } as unknown as ArenaV3Client;

    const result = await reconcileDemoOwnerCollaborativeChannels({
      arenaUsername: "local",
      myArenaUserId: 12345,
      client: fakeClient,
    });

    assert.equal(result.reconciledCollaborators >= 1, true);
    const profile = await getDemoProfile("local", "updated");
    assert.ok(profile, "Demo owner profile should resolve");
    const found = profile.channels.find(
      (ch) => ch.arenaSlug === "pass81-shared-studio" || ch.slug === "pass81-shared-studio"
    );
    assert.ok(found, "Newly discovered collaborative channel must appear on Demo owner profile");
    assert.equal(found.isCollaborator, true);
    assert.equal(found.ownerUsername, "studio-partner");
  });

  it("preserves worker safety and wires page-refresh auto-sync across AppChrome, workspaces, and route-cache", () => {
    const root = process.cwd();
    const collabLib = readFileSync(join(root, "src/lib/channel-collaborators.ts"), "utf8");
    const syncEngine = readFileSync(join(root, "src/lib/sync-engine.ts"), "utf8");
    assert.equal(/import\s+["']server-only["']/.test(collabLib), false);
    assert.equal(/from\s+["']next\//.test(collabLib), false);
    assert.equal(/import\s+["']server-only["']/.test(syncEngine), false);
    assert.equal(/from\s+["']next\//.test(syncEngine), false);

    const appChrome = readFileSync(join(root, "src/components/AppChrome.tsx"), "utf8");
    const profileWs = readFileSync(join(root, "src/components/ProfileWorkspace.tsx"), "utf8");
    const channelWs = readFileSync(join(root, "src/components/ChannelWorkspace.tsx"), "utf8");
    const groupWs = readFileSync(join(root, "src/components/GroupDetailWorkspace.tsx"), "utf8");
    const routeCache = readFileSync(join(root, "src/lib/route-cache.ts"), "utf8");

    assert.equal(appChrome.includes("runGlobalPageRefreshSync"), true);
    assert.equal(profileWs.includes("runOwnerProfilePageRefreshSync"), true);
    assert.equal(channelWs.includes("runChannelPageRefreshSync"), true);
    assert.equal(groupWs.includes("runMirroredGroupPageRefreshSync"), true);
    assert.equal(routeCache.includes("isExplicitBrowserReload"), true);
  });
});
