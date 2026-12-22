import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { extractRemoteChannelsFromSnapshot } from "./arena-bridge-parser";
import { buildMediaResponseHeaders } from "./media-access";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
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

describe("Pass 61 — Unified Are.na Margins, Airy Settings, Smooth Crossfades, Native PDF, Hover-Copy Specs & Full-View Profiles/Connections", () => {
  it("locks outer page margins identically across compact, comfortable, and spacious densities while keeping airy grid spacing and 220px/860px Settings layout", () => {
    const css = readSrc("src/app/globals.css");
    const rootBlock = extractCssBlock(css, ':root,\n[data-theme="light"] {');
    const compactBlock = extractCssBlock(css, '[data-density="compact"] {');
    const spaciousBlock = extractCssBlock(css, '[data-density="spacious"] {');

    assert.match(rootBlock, /--arena-page-px:\s*clamp\(20px,\s*3vw,\s*48px\);/);
    assert.match(rootBlock, /--arena-grid-gap-x:\s*28px;/);
    assert.match(rootBlock, /--arena-grid-gap-y:\s*48px;/);
    assert.match(compactBlock, /--arena-page-px:\s*clamp\(16px,\s*2\.2vw,\s*32px\);/);
    assert.match(spaciousBlock, /--arena-page-px:\s*clamp\(24px,\s*4\.2vw,\s*68px\);/);

    assert.match(css, /grid-template-columns:\s*220px\s+minmax\(0,\s*1fr\);/);
    assert.match(css, /\.arena-settings-column\s*\{[\s\S]*?max-width:\s*860px;/);

    const appearance = readSrc("src/components/settings/AppearanceSplashSection.tsx");
    assert.doesNotMatch(appearance, />\s*NOW\s*</);
    assert.match(appearance, /whitespace-nowrap/);

    const arenaConn = readSrc("src/components/settings/ArenaConnectionSection.tsx");
    assert.match(arenaConn, /whitespace-nowrap/);

    const autopilot = readSrc("src/components/settings/AutopilotChannelsSection.tsx");
    assert.match(autopilot, /whitespace-nowrap/);
  });

  it("enforces stationary opacity-only crossfades on Settings tabs and BlockLightbox stepping without AnimatePresence mode='wait' or spatial transforms", () => {
    const motionLib = readSrc("src/lib/motion.ts");
    const settingsWs = readSrc("src/components/SettingsWorkspace.tsx");
    const lightbox = readSrc("src/components/BlockLightbox.tsx");

    assert.match(motionLib, /pointerEvents:\s*"none"/);
    assert.match(settingsWs, /col-start-1 row-start-1/);
    assert.doesNotMatch(settingsWs, /mode="wait"/);
    assert.match(lightbox, /<AnimatePresence initial=\{false\}>/);
    assert.match(lightbox, /variants=\{lightboxCrossfadeVariants\}/);
    assert.doesNotMatch(lightbox, /mode="wait"/);
  });

  it("wires pdfjs-dist canvas rendering, self-hosted PDF worker, PDF-safe CSP headers, and Link .pdf routing", () => {
    const workerPath = path.join(ROOT, "public", "pdf.worker.min.mjs");
    assert.equal(fs.existsSync(workerPath), true, "Expected /public/pdf.worker.min.mjs to exist");

    const nextConfig = readSrc("next.config.ts");
    assert.match(nextConfig, /worker-src 'self' blob:/);
    assert.match(nextConfig, /frame-src 'self' blob: https:/);

    const pdfHeaders = buildMediaResponseHeaders({
      ext: ".pdf",
      contentType: "application/pdf",
      etag: '"pdf-61"',
      isPrivateOnly: false,
    });
    assert.equal(pdfHeaders["Content-Disposition"], "inline");
    assert.match(pdfHeaders["Content-Security-Policy"] ?? "", /object-src 'self'/);
    assert.doesNotMatch(pdfHeaders["Content-Security-Policy"] ?? "", /sandbox/);

    const pdfViewer = readSrc("src/components/viewers/InlinePdfViewer.tsx");
    assert.match(pdfViewer, /import\("pdfjs-dist"\)/);
    assert.match(pdfViewer, /\/pdf\.worker\.min\.mjs/);
    assert.match(pdfViewer, /<canvas/);
    assert.doesNotMatch(pdfViewer, /isEvalSupported/);

    const lightbox = readSrc("src/components/BlockLightbox.tsx");
    assert.match(lightbox, /isLinkPdf/);
    assert.match(lightbox, /displayType === "Attachment" \|\| isLinkPdf/);
  });

  it("expands Block Info rail default width to 400px and provides portaled hover-reveal & click-to-copy spec values", () => {
    const copyable = readSrc("src/components/CopyableSpecValue.tsx");
    const lightbox = readSrc("src/components/BlockLightbox.tsx");

    assert.match(copyable, /createPortal/);
    assert.match(copyable, /arena-spec-surface arena-spec-popover/);
    assert.match(copyable, /navigator\.clipboard\.writeText/);
    assert.match(copyable, /Copied/);

    assert.match(lightbox, /DEFAULT_SIDEBAR_WIDTH\s*=\s*400/);
    assert.match(lightbox, /MIN_SIDEBAR_WIDTH\s*=\s*300/);
    assert.match(lightbox, /<CopyableSpecValue/);
    assert.match(lightbox, /label="Color profile"/);
  });

  it("preserves remote channel blockCount, removes /bridge?q= detours across primary workspaces, and supports full-view live profiles, channels, and mirrored connections", () => {
    const extracted = extractRemoteChannelsFromSnapshot({
      connections: [
        {
          id: 901,
          title: "Visual Systems",
          slug: "visual-systems",
          status: "public",
          length: 42,
          user: { slug: "alice" },
        },
      ],
    });
    assert.equal(extracted.length, 1);
    assert.equal(extracted[0]?.blockCount, 42);
    assert.equal(extracted[0]?.ownerUsername, "alice");

    // Zero /bridge?q= detours in primary discovery/browsing workspaces
    const primaryWorkspaces = [
      "src/components/ProfileWorkspace.tsx",
      "src/components/FollowingWorkspace.tsx",
      "src/components/HomeWorkspace.tsx",
      "src/components/GroupDetailWorkspace.tsx",
      "src/components/NotificationsWorkspace.tsx",
    ];
    for (const rel of primaryWorkspaces) {
      const src = readSrc(rel);
      assert.doesNotMatch(
        src,
        /\/bridge\?q=/,
        `${rel} must navigate directly in-app instead of routing through /bridge?q=`
      );
    }

    const usersRoute = readSrc("src/app/api/users/[username]/route.ts");
    assert.match(usersRoute, /hydrateRemoteChannelPreviews/);
    assert.match(usersRoute, /inspectRemoteUserBlocks/);
    assert.match(usersRoute, /mergedArenaRemote/);

    const channelRoute = readSrc("src/app/api/channels/[slug]/route.ts");
    assert.match(channelRoute, /resolveRemoteArenaChannelFallback/);
    assert.match(channelRoute, /source:\s*"arena_remote"/);

    const blocksRoute = readSrc("src/app/api/blocks/[id]/route.ts");
    assert.match(blocksRoute, /hydrateAndPersistRemoteBlockConnections/);

    const bridgeCore = readSrc("src/lib/arena-bridge-core.ts");
    assert.match(bridgeCore, /includeRemoteConnections:\s*true/);
    const bridgeLib = readSrc("src/lib/arena-bridge.ts");
    assert.match(bridgeLib, /hydrateAndPersistRemoteBlockConnections/);

    const channelHeader = readSrc("src/components/ChannelHeader.tsx");
    assert.match(channelHeader, /Mirror channel/);
    assert.match(channelHeader, /isRemoteArenaChannel/);
  });
});
