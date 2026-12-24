import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { canConnectToChannel, canViewChannel } from "./auth-policy";
import { detectArenaRemoteCollaboratorCanAdd } from "./channel-collaborators";
import { evaluateMediaAccessPolicy } from "./media-access";
import {
  buildPdfDocumentOptions,
  computeSafePdfCanvasDimensions,
  computeVisiblePageWindow,
  MAX_PDF_CANVAS_AREA,
  MAX_PDF_CANVAS_EDGE,
  PDF_RANGE_CHUNK_SIZE,
  safeDestroyPdfDocument,
} from "./pdf-viewer-utils";
import { parseSearchType } from "./search-query";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

test("Pass 76: collaborator authorization allows viewing & adding blocks on private mirrored channels without granting non-collaborator access", () => {
  const privateExternal = {
    visibility: "private" as const,
    ownerId: "external-owner",
    arenaChannelId: 998877,
  };

  assert.equal(canViewChannel(privateExternal, "viewer-1"), false);
  assert.equal(
    canViewChannel({ ...privateExternal, isCollaborator: true }, "viewer-1"),
    true
  );
  assert.equal(
    canViewChannel({ ...privateExternal, isCollaborator: true }, null),
    false
  );

  assert.equal(
    canConnectToChannel(privateExternal, { id: "viewer-1", role: "member" }),
    false
  );
  assert.equal(
    canConnectToChannel(
      { ...privateExternal, isCollaborator: true, canAddBlocks: true },
      { id: "viewer-1", role: "member" }
    ),
    true
  );
  assert.equal(
    canConnectToChannel(
      { ...privateExternal, isCollaborator: true, canAddBlocks: false },
      { id: "viewer-1", role: "member" }
    ),
    false
  );

  // Private media access allows explicit collaborators while denying unauthenticated & other users
  const privateMediaRefs = [
    {
      blockAuthorId: "external-owner",
      channelOwnerId: "external-owner",
      channelVisibility: "private" as const,
      collaboratorUserIds: ["viewer-1"],
    },
  ];
  assert.deepEqual(evaluateMediaAccessPolicy(privateMediaRefs, "viewer-1"), {
    allowed: true,
    isPrivateOnly: true,
  });
  assert.deepEqual(evaluateMediaAccessPolicy(privateMediaRefs, "other-user"), {
    allowed: false,
    isPrivateOnly: true,
  });
  assert.deepEqual(evaluateMediaAccessPolicy(privateMediaRefs, null), {
    allowed: false,
    isPrivateOnly: true,
  });
});

test("Pass 76: detectArenaRemoteCollaboratorCanAdd handles Are.na abilities, profile membership, and open channels", () => {
  assert.equal(
    detectArenaRemoteCollaboratorCanAdd({
      visibility: "private",
      abilities: { add_to: true },
    }),
    true
  );
  assert.equal(
    detectArenaRemoteCollaboratorCanAdd({
      visibility: "private",
      abilities: { add_to: false },
    }),
    false
  );
  assert.equal(
    detectArenaRemoteCollaboratorCanAdd(
      {
        visibility: "private",
        abilities: null,
      },
      { fromUserProfileContents: true }
    ),
    true
  );
  assert.equal(
    detectArenaRemoteCollaboratorCanAdd({
      visibility: "open",
      abilities: null,
    }),
    true
  );
});

test("Pass 76: collaborator schema, migration, self-heal route, and worker-safe boundary are intact", () => {
  const schemaSrc = readSrc("src/db/schema.ts");
  const migrateSrc = readSrc("src/db/migrate.ts");
  const collabSrc = readSrc("src/lib/channel-collaborators.ts");
  const channelRouteSrc = readSrc("src/app/api/channels/[slug]/route.ts");
  const mediaRouteSrc = readSrc("src/app/api/media/[...key]/route.ts");

  assert.match(schemaSrc, /channel_collaborators/);
  assert.match(migrateSrc, /CREATE TABLE IF NOT EXISTS channel_collaborators/);
  assert.doesNotMatch(collabSrc, /from ["']next\//);
  assert.doesNotMatch(collabSrc, /["']server-only["']/);
  assert.match(channelRouteSrc, /upsertChannelCollaborator/);
  assert.match(channelRouteSrc, /isCollaborator/);
  assert.match(mediaRouteSrc, /export async function HEAD\(/);
});

test("Pass 76: user search supports User filter and renders in both TopBar dropdown and SearchWorkspace", () => {
  assert.equal(parseSearchType("User"), "User");
  assert.equal(parseSearchType("users"), "User");
  assert.equal(parseSearchType("unknown"), "All");

  const searchApiSrc = readSrc("src/app/api/search/route.ts");
  const topBarSrc = readSrc("src/components/TopBar.tsx");
  const searchWsSrc = readSrc("src/components/SearchWorkspace.tsx");

  assert.match(searchApiSrc, /searchRemoteArenaUsers/);
  assert.match(searchApiSrc, /mergeSearchUsers/);
  assert.match(searchApiSrc, /type:\s*\["User"\]/);
  assert.match(searchApiSrc, /client\.users\.get\(/);

  assert.match(topBarSrc, /previewUsers/);
  assert.match(topBarSrc, />\s*Users\s*</);

  assert.match(searchWsSrc, /"User"/);
  assert.match(searchWsSrc, /aria-label="Matching users"/);
});

test("Pass 76: safeDestroyPdfDocument handles pdfjs-dist v6 documents without doc.destroy()", async () => {
  const calls: string[] = [];
  const loadingTask = {
    destroyed: false,
    destroy: async () => {
      calls.push("task.destroy");
    },
  };
  const v6Doc = {
    numPages: 120,
    cleanup: async () => {
      calls.push("doc.cleanup");
    },
    // Intentionally omit doc.destroy to simulate pdfjs-dist v6 PDFDocumentProxy
  };

  await safeDestroyPdfDocument(loadingTask, v6Doc);
  assert.deepEqual(calls, ["doc.cleanup", "task.destroy"]);

  // Does not throw when both are null or destroy throws
  await safeDestroyPdfDocument(
    {
      destroy: () => {
        throw new Error("already destroyed");
      },
    },
    { numPages: 1 }
  );
});

test("Pass 76: long-document PDF canvas dimensions clamp to GPU limits and page window stays bounded", () => {
  // Huge architectural sheet at 200% zoom and 2x DPR must stay within edge & area caps
  const huge = computeSafePdfCanvasDimensions({
    baseWidth: 2400,
    baseHeight: 3600,
    stageWidth: 1600,
    zoom: 2.0,
    dpr: 2,
  });
  assert.ok(huge.pixelWidth <= MAX_PDF_CANVAS_EDGE);
  assert.ok(huge.pixelHeight <= MAX_PDF_CANVAS_EDGE);
  assert.ok(huge.pixelWidth * huge.pixelHeight <= MAX_PDF_CANVAS_AREA);

  // Local media PDFs use byte-range streaming options
  const localOpts = buildPdfDocumentOptions("/api/media/blocks/abc.pdf");
  assert.equal(localOpts.withCredentials, true);
  assert.equal(localOpts.disableAutoFetch, true);
  assert.equal(localOpts.disableStream, false);
  assert.equal(localOpts.rangeChunkSize, PDF_RANGE_CHUNK_SIZE);

  // Remote URLs keep withCredentials=false and avoid forced range streaming
  const remoteOpts = buildPdfDocumentOptions("https://cdn.example.com/doc.pdf");
  assert.equal(remoteOpts.withCredentials, false);
  assert.equal(remoteOpts.rangeChunkSize, undefined);

  // 500-page document window stays bounded to <= 10 active canvases centered near current page
  const windowPages = computeVisiblePageWindow([248, 249, 250], 249, 500, 2, 10);
  assert.ok(windowPages.size <= 10);
  assert.ok(windowPages.has(249));
  assert.ok(windowPages.has(247));
  assert.ok(windowPages.has(251));
  assert.equal(windowPages.has(1), false);
  assert.equal(windowPages.has(500), false);

  // PresentationMode uses InlinePdfViewer instead of raw PDF iframe
  const presentationSrc = readSrc("src/components/PresentationMode.tsx");
  assert.match(presentationSrc, /<InlinePdfViewer\b/);
});
