import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  Activity as ArenaActivity,
  Group as ArenaGroup,
  GroupInvite as ArenaGroupInvite,
  Notification as ArenaNotification,
  User as ArenaUser,
} from "@aredotna/sdk";
import { parseArenaInput } from "./arena-bridge-parser";
import {
  mergeUnifiedFeedItems,
  normalizeArenaActivity,
  normalizeArenaGroup,
  normalizeArenaGroupInvite,
  normalizeArenaNotification,
  normalizeArenaUser,
} from "./arena-mirror";
import {
  ARENA_PALETTE_MODES,
  ARENA_THEME_PREFERENCES,
  isDarkArenaPalette,
  isValidArenaThemePreference,
  resolveArenaThemeMode,
  resolveTwilightPalette,
} from "./tokens";
import type { ArenaFeedActivityItem, FeedGroupItem } from "./types";

describe("Pass 12 — Are.na 1:1 Theming & Twilight solar resolution", () => {
  it("recognizes all 4 Are.na palettes plus Twilight and System", () => {
    assert.deepEqual(ARENA_PALETTE_MODES, ["light", "dawn", "dusk", "dark"]);
    assert.deepEqual(ARENA_THEME_PREFERENCES, [
      "light",
      "dark",
      "dawn",
      "dusk",
      "twilight",
      "system",
    ]);
    assert.equal(isValidArenaThemePreference("twilight"), true);
    assert.equal(isValidArenaThemePreference("dawn"), true);
    assert.equal(isValidArenaThemePreference("dusk"), true);
    assert.equal(isValidArenaThemePreference("unknown"), false);
    assert.equal(isDarkArenaPalette("dark"), true);
    assert.equal(isDarkArenaPalette("dusk"), true);
    assert.equal(isDarkArenaPalette("light"), false);
    assert.equal(isDarkArenaPalette("dawn"), false);
  });

  it("resolves Twilight across all four solar time windows", () => {
    const atHour = (h: number) => new Date(2026, 5, 15, h, 30, 0);
    assert.equal(resolveTwilightPalette(atHour(6)), "dawn");
    assert.equal(resolveTwilightPalette(atHour(8)), "dawn");
    assert.equal(resolveTwilightPalette(atHour(9)), "light");
    assert.equal(resolveTwilightPalette(atHour(14)), "light");
    assert.equal(resolveTwilightPalette(atHour(17)), "dusk");
    assert.equal(resolveTwilightPalette(atHour(20)), "dusk");
    assert.equal(resolveTwilightPalette(atHour(21)), "dark");
    assert.equal(resolveTwilightPalette(atHour(2)), "dark");

    assert.equal(
      resolveArenaThemeMode("twilight", { now: atHour(18), prefersDark: false }),
      "dusk"
    );
    assert.equal(resolveArenaThemeMode("system", { prefersDark: true }), "dark");
    assert.equal(
      resolveArenaThemeMode("system", { prefersDark: false }),
      "light"
    );
    assert.equal(resolveArenaThemeMode("dawn"), "dawn");
  });
});

describe("Pass 12 — Bridge parser user support", () => {
  it("parses @username handles and /v3/users/:slug URLs", () => {
    assert.deepEqual(parseArenaInput("@charles-broskoski"), {
      kind: "user",
      slug: "charles-broskoski",
      raw: "@charles-broskoski",
    });

    assert.deepEqual(
      parseArenaInput("https://api.are.na/v3/users/charles-broskoski"),
      {
        kind: "user",
        slug: "charles-broskoski",
        raw: "https://api.are.na/v3/users/charles-broskoski",
      }
    );
  });
});

describe("Pass 12 — Are.na Mirror Normalizers & Unified Feed", () => {
  it("normalizes Are.na user profiles with safe URLs and bio preservation", () => {
    const rawUser = {
      id: 42,
      type: "User",
      name: "Ada Researcher",
      slug: "ada-researcher",
      initials: "AR",
      avatar: "https://images.are.na/avatar.png",
      bio: {
        markdown: "Building archives.\n\nhttps://example.com/very-long-link",
        plain: "Building archives.\n\nhttps://example.com/very-long-link",
      },
      badge: "premium",
      tier: "premium",
      counts: { channels: 19, followers: 120, following: 44 },
    } as unknown as ArenaUser;

    const normalized = normalizeArenaUser(rawUser);
    assert.equal(normalized.slug, "ada-researcher");
    assert.equal(normalized.avatarUrl, "https://images.are.na/avatar.png");
    assert.ok(
      normalized.bioPlain?.includes("https://example.com/very-long-link")
    );
    assert.equal(normalized.channelCount, 19);
    assert.equal(normalized.arenaUrl, "https://www.are.na/ada-researcher");

    const unsafeUser = {
      ...rawUser,
      avatar: "javascript:alert(1)",
    } as unknown as ArenaUser;
    assert.equal(normalizeArenaUser(unsafeUser).avatarUrl, null);
  });

  it("normalizes Are.na groups and invite codes", () => {
    const rawGroup = {
      id: 77,
      type: "Group",
      name: "Editorial Research",
      slug: "editorial-research",
      description: {
        markdown: "Shared design references",
        plain: "Shared design references",
      },
      avatar: null,
      initials: "ER",
      user: { id: 1, name: "Founder", slug: "founder" },
      counts: { channels: 12, users: 8 },
      default_role: "member",
      can: { manage: true, invite: true },
      updated_at: "2026-12-10T10:00:00Z",
    } as unknown as ArenaGroup;

    const group = normalizeArenaGroup(rawGroup);
    assert.equal(group.slug, "editorial-research");
    assert.equal(group.channelCount, 12);
    assert.equal(group.memberCount, 8);
    assert.equal(group.canManage, true);
    assert.equal(group.canInvite, true);

    const invite = normalizeArenaGroupInvite({
      id: 9,
      code: "abc123",
      url: "https://www.are.na/group/invite/abc123",
      created_at: "2026-12-10T10:00:00Z",
      updated_at: "2026-12-10T10:00:00Z",
    } as unknown as ArenaGroupInvite);
    assert.equal(invite.code, "abc123");
    assert.equal(invite.url, "https://www.are.na/group/invite/abc123");
  });

  it("normalizes live Are.na activities and notifications", () => {
    const rawActivity = {
      id: 9001,
      kind: "connected",
      created_at: "2026-12-12T12:00:00Z",
      actor: {
        id: 5,
        name: "Curator",
        slug: "curator",
        avatar: null,
        initials: "CU",
      },
      item: {
        id: 555,
        type: "Text",
        title: "Field Note",
        content: { markdown: "Note body", plain: "Note body" },
        description: null,
        state: "available",
        updated_at: "2026-12-12T12:00:00Z",
        user: { id: 5, name: "Curator", slug: "curator" },
      },
      target: {
        id: 88,
        type: "Channel",
        slug: "field-notes",
        title: "Field Notes",
        visibility: "public",
        counts: { contents: 4, blocks: 4, channels: 0, collaborators: 0 },
        owner: { id: 5, name: "Curator", slug: "curator", type: "User" },
        updated_at: "2026-12-12T12:00:00Z",
      },
      parent: null,
    } as unknown as ArenaActivity;

    const activity = normalizeArenaActivity(rawActivity);
    assert.equal(activity.actionLabel, "connected");
    assert.equal(activity.block?.arenaBlockId, 555);
    assert.equal(activity.targetChannel?.slug, "field-notes");

    const notif = normalizeArenaNotification({
      ...rawActivity,
      id: 9002,
      kind: "commented",
      is_read: false,
      item: {
        id: 321,
        type: "Comment",
        body: { plain: "Great archival reference!" },
      },
    } as unknown as ArenaNotification);
    assert.equal(notif.isRead, false);
    assert.equal(notif.actionLabel, "commented on");
    assert.equal(notif.commentBody, "Great archival reference!");
  });

  it("merges local and Are.na feed entries chronologically and respects filters", () => {
    const localGroups: FeedGroupItem[] = [
      {
        id: "loc-1",
        channel: {
          id: "ch-1",
          ownerUsername: "local",
          slug: "research",
          title: "Research",
          visibility: "closed",
          blockCount: 1,
        },
        actorUsername: "local",
        actorFullName: "Local",
        latestConnectedAt: "2026-12-12T09:00:00Z",
        connectedCount: 1,
        blocks: [],
      },
    ];

    const arenaActivities: ArenaFeedActivityItem[] = [
      {
        id: 101,
        kind: "connected",
        actionLabel: "connected",
        createdAt: "2026-12-12T11:00:00Z",
        actor: { id: 1, name: "A", slug: "a", avatarUrl: null, initials: "A" },
        block: null,
        targetChannel: null,
        parentChannel: null,
        commentBody: null,
        subjectLabel: "Newer remote",
        arenaUrl: "https://www.are.na/a",
      },
      {
        id: 100,
        kind: "connected",
        actionLabel: "connected",
        createdAt: "2026-12-12T07:00:00Z",
        actor: { id: 2, name: "B", slug: "b", avatarUrl: null, initials: "B" },
        block: null,
        targetChannel: null,
        parentChannel: null,
        commentBody: null,
        subjectLabel: "Older remote",
        arenaUrl: "https://www.are.na/b",
      },
    ];

    const mergedAll = mergeUnifiedFeedItems(localGroups, arenaActivities, "all");
    assert.deepEqual(
      mergedAll.map((e) => e.key),
      ["arena:101", "local:loc-1", "arena:100"]
    );

    const mergedLocal = mergeUnifiedFeedItems(
      localGroups,
      arenaActivities,
      "local"
    );
    assert.deepEqual(
      mergedLocal.map((e) => e.key),
      ["local:loc-1"]
    );

    const mergedArena = mergeUnifiedFeedItems(
      localGroups,
      arenaActivities,
      "arena"
    );
    assert.deepEqual(
      mergedArena.map((e) => e.key),
      ["arena:101", "arena:100"]
    );
  });
});
