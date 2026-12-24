import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  computeCanonicalBlockConnectionCount,
  computeProfileChannelCount,
  dedupeRemoteChannelsWithLocal,
  formatStableDate,
  resolveSocialCount,
} from "./count-utils";

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
}

describe("Pass 74 — App-Wide Count Accuracy, Hydration Safety & Tighter TopBar Edge Margin", () => {
  it("deduplicates remote channels against local channels by case-insensitive owner/slug and arenaChannelId", () => {
    const localChannels = [
      { slug: "Design-Systems", ownerUsername: "Alice", arenaChannelId: 101 },
      { slug: "local-only", ownerUsername: "bob", arenaChannelId: null },
    ];
    const remoteChannels = [
      {
        id: 101,
        slug: "different-slug-same-id",
        title: "Same ID",
        ownerUsername: "alice",
        visibility: "public" as const,
        url: "https://www.are.na/alice/different-slug-same-id",
      },
      {
        id: 202,
        slug: "design-systems",
        title: "Case Insensitive Owner/Slug",
        ownerUsername: "ALICE",
        visibility: "public" as const,
        url: "https://www.are.na/alice/design-systems",
      },
      {
        id: 303,
        slug: "typography",
        title: "Typography",
        ownerUsername: "charlie",
        visibility: "public" as const,
        url: "https://www.are.na/charlie/typography",
      },
      {
        id: 303,
        slug: "typography",
        title: "Duplicate Remote Entry",
        ownerUsername: "charlie",
        visibility: "public" as const,
        url: "https://www.are.na/charlie/typography",
      },
    ];

    const deduped = dedupeRemoteChannelsWithLocal(localChannels, remoteChannels);
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0]?.id, 303);
    assert.equal(deduped[0]?.slug, "typography");
  });

  it("computes canonical block connection counts across local visible channels, remote channels, and raw remote counts", () => {
    const countWithDeduped = computeCanonicalBlockConnectionCount({
      localVisibleCount: 2,
      localChannels: [
        { slug: "design", ownerUsername: "alice", arenaChannelId: 10 },
        { slug: "notes", ownerUsername: "alice", arenaChannelId: null },
      ],
      remoteChannels: [
        {
          id: 10,
          slug: "design",
          title: "Design",
          ownerUsername: "alice",
          visibility: "public",
          url: "https://www.are.na/alice/design",
        },
        {
          id: 20,
          slug: "refs",
          title: "Refs",
          ownerUsername: "bob",
          visibility: "public",
          url: "https://www.are.na/bob/refs",
        },
        {
          id: 30,
          slug: "archive",
          title: "Archive",
          ownerUsername: "carol",
          visibility: "closed",
          url: "https://www.are.na/carol/archive",
        },
      ],
    });
    assert.equal(countWithDeduped, 4);

    // When raw remote count exceeds local visible count (e.g. from SQL jsonb array length)
    const countWithRaw = computeCanonicalBlockConnectionCount({
      localVisibleCount: 1,
      remoteConnectionCount: 7,
    });
    assert.equal(countWithRaw, 7);

    // Never returns negative
    assert.equal(
      computeCanonicalBlockConnectionCount({ localVisibleCount: -3, remoteConnectionCount: -1 }),
      0
    );
  });

  it("computes filter-aware profile channel counts and authoritative social counts", () => {
    assert.equal(
      computeProfileChannelCount({
        origin: "local",
        visibility: "all",
        filteredCount: 4,
        remoteTotalCount: 25,
        isPureRemote: true,
      }),
      0
    );

    assert.equal(
      computeProfileChannelCount({
        origin: "all",
        visibility: "open",
        filteredCount: 8,
        remoteTotalCount: 25,
        isPureRemote: true,
      }),
      8
    );

    assert.equal(
      computeProfileChannelCount({
        origin: "all",
        visibility: "all",
        filteredCount: 12,
        remoteTotalCount: 42,
        isPureRemote: false,
      }),
      42
    );

    assert.equal(resolveSocialCount(19, 12), 19);
    assert.equal(resolveSocialCount(0, 12), 0);
    assert.equal(resolveSocialCount(null, 12), 12);
    assert.equal(resolveSocialCount(undefined, null), undefined);
  });

  it("formats UTC dates deterministically across SSR and client without locale drift", () => {
    assert.equal(formatStableDate("2025-02-07T18:30:00.000Z", "full"), "Feb 7, 2025");
    assert.equal(formatStableDate("2025-02-07T18:30:00.000Z", "monthDay"), "Feb 7");
    assert.equal(formatStableDate("2025-02-07T18:30:00.000Z", "monthYear"), "Feb 2025");
    assert.equal(formatStableDate("not-a-date", "full"), "");
  });

  it("probes remote user block totals across all tabs in /api/users/[username] and resets stale social counts in ProfileWorkspace", () => {
    const userApi = readSrc("src/app/api/users/[username]/route.ts");
    const profileWs = readSrc("src/components/ProfileWorkspace.tsx");

    // Must probe inspectRemoteUserBlocks using per: tab === "blocks" ? blocksPer : 1 instead of gating behind tab === "blocks"
    assert.match(userApi, /per:\s*tab === "blocks"\s*\?\s*blocksPer\s*:\s*1/);
    assert.match(userApi, /computeProfileChannelCount\(/);
    assert.match(userApi, /computeCanonicalBlockConnectionCount\(/);

    // ProfileWorkspace resets liveSocialCounts & exhaustion flags on username change and uses resolveSocialCount
    assert.match(profileWs, /if \(usernameChanged\)[\s\S]*?setLiveSocialCounts\(null\)/);
    assert.match(
      profileWs,
      /resolveSocialCount\([\s\S]*?liveSocialCounts\?\.following[\s\S]*?data\.user\.followingCount/
    );
    assert.match(
      profileWs,
      /resolveSocialCount\([\s\S]*?liveSocialCounts\?\.followers[\s\S]*?data\.user\.followerCount/
    );
  });

  it("unifies block connection counts across API routes, block-cache, and BlockLightbox, and computes true SQL totals in /api/search", () => {
    const blockApi = readSrc("src/app/api/blocks/[id]/route.ts");
    const channelApi = readSrc("src/app/api/channels/[slug]/route.ts");
    const feedApi = readSrc("src/app/api/feed/route.ts");
    const discoveryApi = readSrc("src/app/api/feed/discovery/route.ts");
    const searchApi = readSrc("src/app/api/search/route.ts");
    const blockCache = readSrc("src/lib/block-cache.ts");
    const lightbox = readSrc("src/components/BlockLightbox.tsx");
    const searchWs = readSrc("src/components/SearchWorkspace.tsx");

    assert.match(blockApi, /computeCanonicalBlockConnectionCount\(/);
    assert.match(blockApi, /dedupeRemoteChannelsWithLocal\(/);
    assert.match(channelApi, /visibleChannelSql\(viewerId\)/);
    assert.match(channelApi, /computeCanonicalBlockConnectionCount\(/);
    assert.match(feedApi, /visibleChannelSql\(viewerId\)/);
    assert.match(feedApi, /computeCanonicalBlockConnectionCount\(/);
    assert.match(discoveryApi, /visibleChannelSql\(viewerId\)/);
    assert.match(searchApi, /visibleChannelSql\(viewerId\)/);
    assert.match(searchApi, /computeCanonicalBlockConnectionCount\(/);

    // Block cache syncs resolved connectionCount back into previewCache
    assert.match(blockCache, /setBounded\(previewCache,\s*syncedPreview\.id,\s*syncedPreview\)/);
    assert.match(lightbox, /dedupeRemoteChannelsWithLocal\(/);
    assert.match(lightbox, /computeCanonicalBlockConnectionCount\(/);

    // SearchWorkspace shows true server totals from data.counts
    assert.match(searchWs, /data\.counts\.channels/);
    assert.match(searchWs, /data\.counts\.blocks/);
    assert.match(searchWs, /data\.counts\.comments/);
  });

  it("displays authoritative server totals in GroupDetailWorkspace and FollowingWorkspace", () => {
    const groupWs = readSrc("src/components/GroupDetailWorkspace.tsx");
    const followingWs = readSrc("src/components/FollowingWorkspace.tsx");

    assert.match(groupWs, /Math\.max\(\s*data\.meta\?\.totalCount \?\? 0/);
    assert.match(groupWs, /Math\.max\(data\.group\.memberCount \?\? 0,\s*data\.members\.length\)/);
    assert.doesNotMatch(groupWs, /connectionCount:\s*0,/);
    assert.match(followingWs, /metaTotalCount/);
  });

  it("tightens desktop TopBar edge padding via --arena-topbar-px while keeping gallery --arena-page-px intact", () => {
    const css = readSrc("src/app/globals.css");
    const topBar = readSrc("src/components/TopBar.tsx");

    assert.match(css, /--arena-topbar-px:\s*clamp\(14px,\s*1\.3vw,\s*20px\);/);
    assert.match(css, /--arena-page-px:\s*clamp\(20px,\s*3vw,\s*48px\);/);

    const headerStart = topBar.indexOf("<header");
    const headerEnd = topBar.indexOf("</header>");
    const headerBody = topBar.slice(headerStart, headerEnd);
    assert.match(headerBody, /px-\[var\(--arena-topbar-px\)\]/);
  });

  it("eliminates locale-sensitive toLocaleDateString calls in client UI components", () => {
    const files = [
      "src/components/ProfileWorkspace.tsx",
      "src/components/BlockLightbox.tsx",
      "src/components/SearchWorkspace.tsx",
      "src/components/ChannelHeader.tsx",
      "src/components/ChannelTableView.tsx",
      "src/components/HomeWorkspace.tsx",
      "src/components/NotificationsWorkspace.tsx",
      "src/components/OfflineVaultWorkspace.tsx",
      "src/components/PresentationMode.tsx",
      "src/components/settings/settings-types.ts",
    ];
    for (const file of files) {
      const src = readSrc(file);
      assert.doesNotMatch(
        src,
        /\.toLocaleDateString\(/,
        `${file} should use formatStableDate instead of toLocaleDateString`
      );
    }
  });
});
