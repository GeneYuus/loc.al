import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  fetchRouteSWR,
  invalidateRouteCache,
} from "@/lib/route-cache";

const ROOT = process.cwd();

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), "utf8");
}

function extractCssBlock(css: string, selectorHeader: string): string {
  const start = css.indexOf(selectorHeader);
  assert.notEqual(start, -1, `Expected CSS block starting with ${selectorHeader}`);
  const openBrace = css.indexOf("{", start);
  assert.notEqual(openBrace, -1, `Missing opening brace for ${selectorHeader}`);
  let depth = 0;
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}") {
      depth--;
      if (depth === 0) {
        return css.slice(openBrace + 1, i);
      }
    }
  }
  assert.fail(`Unclosed CSS block for ${selectorHeader}`);
}

describe("Pass 35: TopBar dropdowns, active route highlight, profile nav race, first-visit splash & infinite scroll", () => {
  it("uses pure matte desktop TopBar header and popover-safe .arena-spec-pill without paint containment so dropdowns render cleanly", () => {
    const css = readSource("src/app/globals.css");
    assert.doesNotMatch(css, /\.arena-liquid-glass-bar\s*\{/);
    const pillBlock = extractCssBlock(css, ".arena-spec-pill {");
    assert.match(pillBlock, /contain:\s*style;/);
    assert.doesNotMatch(pillBlock, /contain:\s*[^;]*paint/);
  });

  it("derives TopBar Bridge, Offline, and Groups active highlighting strictly from usePathname()", () => {
    const topBar = readSource("src/components/TopBar.tsx");
    assert.match(topBar, /usePathname/);
    assert.match(topBar, /const\s+isBridgeActive\s*=/);
    assert.match(topBar, /const\s+isOfflineActive\s*=/);
    assert.match(topBar, /const\s+isGroupsActive\s*=/);
    assert.match(topBar, /aria-current=\{isBridgeActive\s*\?\s*"page"\s*:\s*undefined\}/);
    assert.match(topBar, /aria-current=\{isOfflineActive\s*\?\s*"page"\s*:\s*undefined\}/);
    assert.match(topBar, /aria-current=\{isGroupsActive\s*\?\s*"page"\s*:\s*undefined\}/);
    // Bridge link must not hardcode font-medium text-arena-fg-secondary unconditionally
    assert.doesNotMatch(
      topBar,
      /href="\/bridge"\s+className="[^"]*font-medium\s+text-arena-fg-secondary/
    );
  });

  it("recovers transparently in fetchRouteSWR when a coalesced single-flight promise is aborted by an earlier caller", async () => {
    invalidateRouteCache();
    const key = "/api/users/alice?sort=updated&visibility=all&origin=all";
    const c1 = new AbortController();
    const c2 = new AbortController();

    let calls = 0;
    const abortableFetcher = (signal: AbortSignal) => () => {
      calls += 1;
      const attempt = calls;
      return new Promise<{ username: string; attempt: number }>(
        (resolve, reject) => {
          const onAbort = () => {
            reject(new DOMException("Aborted", "AbortError"));
          };
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
          setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve({ username: "alice", attempt });
          }, 15);
        }
      );
    };

    const p1 = fetchRouteSWR(key, abortableFetcher(c1.signal), {
      signal: c1.signal,
    }).catch((err: unknown) => err);

    const p2 = fetchRouteSWR(key, abortableFetcher(c2.signal), {
      signal: c2.signal,
    });

    // Simulate Effect 1 unmounting and aborting while Effect 2 is actively waiting
    c1.abort();

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.ok(r1 instanceof DOMException && r1.name === "AbortError");
    assert.deepEqual(r2, { username: "alice", attempt: 2 });
    assert.equal(calls, 2);
  });

  it("synchronizes cache hits in ProfileWorkspace & ChannelWorkspace effects and decouples shared fetchJsonRoute from effect aborts", () => {
    const profileWs = readSource("src/components/ProfileWorkspace.tsx");
    const channelWs = readSource("src/components/ChannelWorkspace.tsx");

    assert.match(profileWs, /queueMicrotask\(\(\)\s*=>\s*\{\s*applyProfile\(cached\.data\);/);
    assert.match(profileWs, /fetchJsonRoute<ProfileResponse>\(routeKey\);/);
    assert.doesNotMatch(
      profileWs,
      /fetchJsonRoute<ProfileResponse>\(routeKey,\s*\{\s*signal:\s*controller\.signal/
    );

    assert.match(channelWs, /queueMicrotask\(\(\)\s*=>\s*\{\s*applyPayload\(cached\.data\);/);
    assert.match(channelWs, /fetchJsonRoute<ChannelPayload>\(key\);/);
    assert.doesNotMatch(
      channelWs,
      /fetchJsonRoute<ChannelPayload>\(key,\s*\{\s*signal:\s*controller\.signal/
    );
  });

  it("commits session splash seen state inside the open callback so first-visit splash is not cancelled by effect re-runs", () => {
    const vaultOverlay = readSource("src/components/VaultOverlayProvider.tsx");
    assert.match(
      vaultOverlay,
      /window\.setTimeout\(\(\)\s*=>\s*\{\s*evaluatedHomeVisitRef\.current\s*=\s*true;\s*markSessionSplashSeen\(\);\s*setOpen\(true\);\s*\},\s*0\)/
    );
  });

  it("uses shared continuous infinite scroll across Discover, Home Feed, Channels, Profiles, Search, and Offline Vault with zero PaginationBar", () => {
    const sentinel = readSource("src/components/InfiniteScrollSentinel.tsx");
    assert.match(sentinel, /export function useInfiniteScrollBatch/);
    assert.match(sentinel, /export function InfiniteScrollSentinel/);
    assert.match(sentinel, /new IntersectionObserver/);

    const infiniteWorkspaces = [
      "src/components/DiscoveryFeedPanel.tsx",
      "src/components/HomeWorkspace.tsx",
      "src/components/ChannelWorkspace.tsx",
      "src/components/ProfileWorkspace.tsx",
      "src/components/SearchWorkspace.tsx",
      "src/components/OfflineVaultWorkspace.tsx",
    ];

    for (const relPath of infiniteWorkspaces) {
      const src = readSource(relPath);
      assert.match(
        src,
        /useInfiniteScrollBatch/,
        `${relPath} must use shared useInfiniteScrollBatch`
      );
      assert.match(
        src,
        /<InfiniteScrollSentinel\b/,
        `${relPath} must render <InfiniteScrollSentinel />`
      );
      assert.doesNotMatch(
        src,
        /PaginationBar/,
        `${relPath} must not import or render PaginationBar`
      );
    }
  });
});
