import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import * as motionCore from "@/lib/motion";
import {
  followingRouteKey,
  groupDetailRouteKey,
  isPersistableHotRouteKey,
  notificationsRouteKey,
  searchRouteKey,
} from "@/lib/route-cache";

const REPO_ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

describe("Pass 71 — Smooth View Sliders, Inline Slide-Down Nested Options, Unified Profile & Fluid Transitions", () => {
  it("calibrates stationary opacity-only motion tokens to calm 140–220ms cubic-bezier curves with zero spatial displacement", () => {
    assert.deepEqual(motionCore.FADE_EASE, [0.22, 1, 0.36, 1]);
    assert.deepEqual(motionCore.FADE_INSTANT, {
      duration: 0.14,
      ease: [0.22, 1, 0.36, 1],
    });
    assert.deepEqual(motionCore.FADE_FAST, {
      duration: 0.19,
      ease: [0.22, 1, 0.36, 1],
    });
    assert.deepEqual(motionCore.FADE_SURFACE, {
      duration: 0.22,
      ease: [0.22, 1, 0.36, 1],
    });
    assert.deepEqual(motionCore.FADE_EXIT, {
      duration: 0.16,
      ease: [0.22, 1, 0.36, 1],
    });

    assert.ok(motionCore.viewCrossfadeVariants);
    assert.ok(motionCore.bannerPresenceVariants);
    assert.deepEqual(motionCore.viewCrossfadeVariants.hidden, { opacity: 0 });
    assert.deepEqual(motionCore.viewCrossfadeVariants.visible, {
      opacity: 1,
      transition: motionCore.FADE_SURFACE,
    });
    assert.deepEqual(motionCore.viewCrossfadeVariants.exit, {
      opacity: 0,
      pointerEvents: "none",
      transition: motionCore.FADE_EXIT,
    });
  });

  it("provides SmoothCollapse, SmoothBanner, SmoothViewStage, and syncUrlInPlace with zero blocking mode=wait", () => {
    const src = readSrc("src/components/SmoothTransitions.tsx");

    assert.match(src, /export function SmoothCollapse/);
    assert.match(src, /grid-rows-\[1fr\]/);
    assert.match(src, /grid-rows-\[0fr\]/);
    assert.match(src, /transition-\[grid-template-rows,opacity\]/);
    assert.match(src, /export function SmoothBanner/);
    assert.match(src, /export function SmoothViewStage/);
    assert.match(src, /useIsPresent\(\)/);
    assert.match(src, /max-h-\[85vh\] overflow-hidden/);
    assert.match(src, /export function syncUrlInPlace/);
    assert.match(src, /window\.history\.pushState/);
    assert.match(src, /window\.history\.replaceState/);
    assert.doesNotMatch(src, /mode="wait"/);
  });

  it("upgrades ArenaFilterRail with compositor gliding active dot, inline slide-down subOptions, hover prefetch, and keyboard nav", () => {
    const rail = readSrc("src/components/ArenaFilterRail.tsx");

    assert.match(rail, /export interface ArenaFilterSubOption/);
    assert.match(rail, /export interface ArenaFilterRailOption/);
    assert.match(rail, /subOptions\?:/);
    assert.match(rail, /onPrefetch\?:/);
    assert.match(rail, /translate3d\(0, \$\{top\}px, 0\)/);
    assert.match(rail, /ResizeObserver/);
    assert.match(rail, /DesktopSubRail/);
    assert.match(rail, /<SmoothCollapse open=/);
    assert.match(rail, /ArrowDown/);
    assert.match(rail, /ArrowUp/);
    assert.match(rail, /ArrowLeft/);
    assert.match(rail, /ArrowRight/);
    assert.doesNotMatch(rail, /border-l-2/);
  });

  it("unifies Following and Followers directly inside ProfileWorkspace and mounts /[username]/following inside ProfileWorkspace", () => {
    const followingPage = readSrc("src/app/[username]/following/page.tsx");
    const profile = readSrc("src/components/ProfileWorkspace.tsx");
    const followingWs = readSrc("src/components/FollowingWorkspace.tsx");

    // Direct /[username]/following visits open inside unified ProfileWorkspace
    assert.match(followingPage, /<ProfileWorkspace/);
    assert.match(followingPage, /initialTab="following"/);

    // ProfileWorkspace hosts embedded FollowingWorkspace with inline slide-down Visibility & Following Type sub-options
    assert.match(profile, /initialTab\?: ProfileTab/);
    assert.match(profile, /subAriaLabel:\s*"Filter channels by visibility"/);
    assert.match(profile, /subAriaLabel:\s*"Filter following by type"/);
    assert.match(profile, /<SmoothCollapse open=\{!isSocialTab\}/);
    assert.match(profile, /<FollowingWorkspace/);
    assert.match(profile, /embedded/);
    assert.match(profile, /syncUrlInPlace/);
    assert.match(profile, /<SmoothViewStage/);
    assert.match(profile, /<SmoothBanner/);

    // FollowingWorkspace supports controlled embedded mode + SWR route cache + non-blanking SmoothViewStage
    assert.match(followingWs, /embedded\?: boolean/);
    assert.match(followingWs, /controlledRelation\?: ArenaSocialRelation/);
    assert.match(followingWs, /controlledType\?: FollowingFilter/);
    assert.match(followingWs, /fetchRouteSWR/);
    assert.match(followingWs, /<SmoothViewStage/);
    assert.match(followingWs, /<SmoothBanner/);
  });

  it("applies lagless in-place view switching, inline nested options, and SmoothViewStage across all remaining workspaces", () => {
    const home = readSrc("src/components/HomeWorkspace.tsx");
    const discovery = readSrc("src/components/DiscoveryFeedPanel.tsx");
    const channelHeader = readSrc("src/components/ChannelHeader.tsx");
    const channelWs = readSrc("src/components/ChannelWorkspace.tsx");
    const searchWs = readSrc("src/components/SearchWorkspace.tsx");
    const offlineWs = readSrc("src/components/OfflineVaultWorkspace.tsx");
    const groupWs = readSrc("src/components/GroupDetailWorkspace.tsx");
    const notifWs = readSrc("src/components/NotificationsWorkspace.tsx");
    const settingsWs = readSrc("src/components/SettingsWorkspace.tsx");

    // Home & Discovery: zero destructive remount key, instant URL sync, SmoothViewStage
    assert.doesNotMatch(home, /key=\{`explore-\$\{exploreInitialView\}`\}/);
    assert.match(home, /syncUrlInPlace/);
    assert.match(home, /<SmoothViewStage/);
    assert.match(discovery, /syncUrlInPlace/);
    assert.match(discovery, /<SmoothViewStage/);

    // ChannelHeader nests Sort inline under Grid; ChannelWorkspace wraps Grid/Table in SmoothViewStage
    assert.match(channelHeader, /id:\s*"grid"[\s\S]*?subAriaLabel:\s*"Sort blocks in channel"/);
    assert.match(channelHeader, /<SmoothBanner/);
    assert.match(channelWs, /syncUrlInPlace/);
    assert.match(channelWs, /<SmoothViewStage/);

    // SearchWorkspace: SWR route cache + instant local URL sync + SmoothViewStage
    assert.match(searchWs, /fetchRouteSWR/);
    assert.match(searchWs, /syncUrlInPlace/);
    assert.match(searchWs, /<SmoothViewStage/);

    // OfflineVaultWorkspace: instant tab URL sync + SmoothViewStage + SmoothBanner
    assert.match(offlineWs, /syncUrlInPlace/);
    assert.match(offlineWs, /<SmoothViewStage/);
    assert.match(offlineWs, /<SmoothBanner/);

    // GroupDetailWorkspace: ArenaFilterRail with inline All/Channels/Blocks subOptions + SWR + SmoothViewStage
    assert.match(groupWs, /<ArenaFilterRail<GroupTab>/);
    assert.match(groupWs, /subAriaLabel:\s*"Filter group contents"/);
    assert.match(groupWs, /fetchRouteSWR/);
    assert.match(groupWs, /syncUrlInPlace/);
    assert.match(groupWs, /<SmoothViewStage/);

    // NotificationsWorkspace: ArenaFilterRail + memory-only SWR + SmoothViewStage + SmoothBanner
    assert.match(notifWs, /<ArenaFilterRail<NotificationFilter>/);
    assert.match(notifWs, /fetchRouteSWR/);
    assert.match(notifWs, /<SmoothViewStage/);
    assert.match(notifWs, /<SmoothBanner/);

    // SettingsWorkspace: Sync & Storage sub-tabs wrapped in SmoothViewStage
    assert.match(settingsWs, /<SmoothViewStage viewKey=\{activeSyncTab\}>/);
  });

  it("extends route-cache hot-route helpers while keeping private notifications and auth out of sessionStorage", () => {
    const followingKey = followingRouteKey("page=1&per=24&relation=following");
    const groupKey = groupDetailRouteKey("design-systems", "page=1&per=36");
    const searchKey = searchRouteKey("q=brutalism&type=all");
    const notifKey = notificationsRouteKey("limit=24");

    assert.equal(
      followingKey,
      "/api/arena/following?page=1&per=24&relation=following"
    );
    assert.equal(groupKey, "/api/arena/groups/design-systems?page=1&per=36");
    assert.equal(searchKey, "/api/search?q=brutalism&type=all");
    assert.equal(notifKey, "/api/arena/notifications?limit=24");

    assert.equal(isPersistableHotRouteKey(followingKey), true);
    assert.equal(isPersistableHotRouteKey(groupKey), true);
    assert.equal(isPersistableHotRouteKey(searchKey), true);
    assert.equal(isPersistableHotRouteKey(notifKey), false);
    assert.equal(isPersistableHotRouteKey("/api/auth/me"), false);
  });
});
