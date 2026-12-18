import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  detectCanonicalMediaFromUrl,
  extractStandaloneUrlFromText,
  inferCanonicalBlockClassification,
  isAllowedEmbedUrl,
  isPlaceholderBookmarkText,
  resolveBlockPresentation,
} from "./block-media";
import {
  ensureDemoStoreLoaded,
  listDemoSocialConnections,
  lookupDemoLocalImports,
  repairDemoBlocks,
  replaceDemoSocialConnections,
  upsertDemoArenaChannelAndBlocks,
} from "./demo-store";
import type { BlockSummary } from "./types";

function makeBaseBlock(overrides: Partial<BlockSummary> = {}): BlockSummary {
  const now = new Date().toISOString();
  return {
    id: "block-test-1",
    authorId: "user-1",
    authorUsername: "local",
    authorFullName: "Local Archivist",
    type: "Text",
    origin: "local",
    title: null,
    descriptionMd: null,
    contentMd: null,
    sourceUrl: null,
    embedHtml: null,
    altText: null,
    localFilePath: null,
    thumbFilePath: null,
    mimeType: null,
    fileSizeBytes: null,
    width: null,
    height: null,
    linkedChannelId: null,
    linkedChannel: null,
    arenaBlockId: null,
    arenaSourceUrl: null,
    syncState: "local_only",
    localVerifiedSha256: null,
    onlinePrunedAt: null,
    protectFromPrune: false,
    createdAt: now,
    updatedAt: now,
    connectionCount: 1,
    commentCount: 0,
    ownership: "mine",
    canEdit: true,
    canDelete: true,
    canShield: true,
    canPushToArena: true,
    ...overrides,
  };
}

describe("Pass 49: Canonical block media classification & view presentation", () => {
  it("reclassifies Text blocks holding a standalone YouTube URL into Media with an allowlisted iframe", () => {
    const res = inferCanonicalBlockClassification({
      type: "Text",
      title: "Ambient Study",
      contentMd: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      sourceUrl: null,
      embedHtml: null,
    });

    assert.equal(res.type, "Media");
    assert.equal(res.sourceUrl, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    assert.ok(
      res.embedHtml?.includes("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"),
      "expected youtube-nocookie embed iframe"
    );
    assert.equal(res.contentMd, null);
  });

  it("supports Spotify and Loom URLs as canonical Media providers", () => {
    const spotify = detectCanonicalMediaFromUrl(
      "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT"
    );
    assert.ok(spotify);
    assert.equal(spotify.providerName, "Spotify");
    assert.ok(
      spotify.embedHtml?.includes("https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT")
    );

    const loom = detectCanonicalMediaFromUrl(
      "https://www.loom.com/share/1234567890abcdef1234567890abcdef"
    );
    assert.ok(loom);
    assert.equal(loom.providerName, "Loom");
    assert.ok(
      loom.embedHtml?.includes(
        "https://www.loom.com/embed/1234567890abcdef1234567890abcdef"
      )
    );
  });

  it("reclassifies Text blocks with a web sourceUrl into Link and strips legacy bookmark placeholders", () => {
    const res = inferCanonicalBlockClassification({
      type: "Text",
      title: "example.com",
      sourceUrl: "https://example.com/essays/quiet-grids",
      descriptionMd: "Saved bookmark: https://example.com/essays/quiet-grids",
      contentMd: "Saved bookmark: https://example.com/essays/quiet-grids",
      embedHtml: null,
      thumbFilePath: null,
    });

    assert.equal(res.type, "Link");
    assert.equal(res.descriptionMd, null);
    assert.equal(res.contentMd, null);
    assert.equal(res.needsWebEnrichment, true);
    assert.equal(
      isPlaceholderBookmarkText("Saved bookmark: https://example.com/foo"),
      true
    );
  });

  it("recovers Media type, sourceUrl, and allowlisted embed from arenaSnapshotJson", () => {
    const res = inferCanonicalBlockClassification({
      type: "Text",
      title: "Vimeo Reel",
      sourceUrl: null,
      embedHtml: null,
      arenaSnapshotJson: {
        type: "Media",
        source: { url: "https://vimeo.com/123456789" },
        embed: {
          html: '<iframe src="https://player.vimeo.com/video/123456789" width="640" height="360"></iframe>',
        },
      },
    });

    assert.equal(res.type, "Media");
    assert.equal(res.sourceUrl, "https://vimeo.com/123456789");
    assert.ok(res.embedHtml?.includes("https://player.vimeo.com/video/123456789"));
  });

  it("preserves genuine Text notes that contain prose around a URL", () => {
    assert.equal(
      extractStandaloneUrlFromText("Read this essay at https://example.com/post soon."),
      null
    );
    const res = inferCanonicalBlockClassification({
      type: "Text",
      title: "Reading note",
      contentMd: "Read this essay at https://example.com/post soon.",
      sourceUrl: null,
      embedHtml: null,
    });
    assert.equal(res.type, "Text");
    assert.equal(res.contentMd, "Read this essay at https://example.com/post soon.");
  });

  it("blocks non-allowlisted iframe embed hosts", () => {
    assert.equal(isAllowedEmbedUrl("https://evil.example.com/embed/123"), null);
    assert.equal(isAllowedEmbedUrl("javascript:alert(1)"), null);
    assert.ok(
      isAllowedEmbedUrl("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ")
    );

    const presentation = resolveBlockPresentation(
      makeBaseBlock({
        type: "Media",
        sourceUrl: "https://evil.example.com/video",
        embedHtml: '<iframe src="https://evil.example.com/embed/123"></iframe>',
      })
    );
    assert.equal(presentation.safeIframe, null);
  });

  it("keeps effectiveType, webSnippet, and media flags consistent across views without leaking video/PDF into previewImageUrl", () => {
    const linkPresentation = resolveBlockPresentation(
      makeBaseBlock({
        type: "Text",
        title: "Local-First Software",
        sourceUrl: "https://www.inkandswitch.com/local-first/",
        descriptionMd: "You own your data, in spite of the cloud.",
      })
    );
    assert.equal(linkPresentation.effectiveType, "Link");
    assert.equal(linkPresentation.hostname, "inkandswitch.com");
    assert.equal(
      linkPresentation.webSnippet,
      "You own your data, in spite of the cloud."
    );

    const pdfPresentation = resolveBlockPresentation(
      makeBaseBlock({
        type: "Attachment",
        title: "Specimen Manual.pdf",
        localFilePath: "sha256/ab/abcdef.pdf",
        thumbFilePath: null,
        mimeType: "application/pdf",
      })
    );
    assert.equal(pdfPresentation.effectiveType, "Attachment");
    assert.equal(pdfPresentation.isPdfFile, true);
    assert.equal(pdfPresentation.attachmentChip, "PDF");
    assert.equal(pdfPresentation.previewImageUrl, null);
    assert.equal(pdfPresentation.originalMediaUrl, "/api/media/sha256/ab/abcdef.pdf");
  });
});

describe("Pass 49: Demo store block auto-repair, social graph persistence & local import lookup", () => {
  it("repairs misclassified demo blocks, stores following/followers snapshots, and resolves imported channels/blocks", async () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "loc-al-pass49-"));
    const prevDemoDir = process.env.LOC_AL_DEMO_DIR;
    const prevDemoMode = process.env.LOCAL_DEMO_MODE;
    process.env.LOC_AL_DEMO_DIR = tempDir;
    process.env.LOCAL_DEMO_MODE = "1";

    try {
      const store = await ensureDemoStoreLoaded();

      // Inject a misclassified Text block with a bare Vimeo URL
      store.blocks.push({
        id: "20000000-0000-4000-8000-000000009999",
        authorId: store.user.id,
        type: "Text",
        origin: "local",
        title: "Broken Vimeo Block",
        descriptionMd: "Saved bookmark: https://vimeo.com/76979871",
        contentMd: "https://vimeo.com/76979871",
        sourceUrl: null,
        embedHtml: null,
        altText: null,
        localFilePath: null,
        thumbFilePath: null,
        mimeType: null,
        fileSizeBytes: null,
        width: null,
        height: null,
        linkedChannelId: null,
        discoveryLastShownAt: null,
        discoverySeenCount: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      const repairRes = await repairDemoBlocks();
      assert.ok(repairRes.fixed >= 1, "expected misclassified Vimeo block to be repaired");
      const repairedBlock = store.blocks.find(
        (b) => b.id === "20000000-0000-4000-8000-000000009999"
      );
      assert.equal(repairedBlock?.type, "Media");
      assert.equal(repairedBlock?.sourceUrl, "https://vimeo.com/76979871");
      assert.ok(repairedBlock?.embedHtml?.includes("player.vimeo.com/video/76979871"));
      assert.equal(repairedBlock?.descriptionMd, null);

      // Persist Following & Followers social graph locally
      const syncedAt = new Date().toISOString();
      await replaceDemoSocialConnections(
        "following",
        [
          {
            relation: "following",
            targetType: "User",
            arenaEntityId: 401,
            slug: "ada-curates",
            name: "Ada Curates",
            avatarUrl: null,
            bioPlain: "Editorial indexing",
            channelCount: 12,
            followerCount: 84,
            followingCount: 30,
            blockCount: 0,
            memberCount: 0,
            visibility: null,
            ownerSlug: null,
            ownerName: null,
            arenaUrl: "https://www.are.na/ada-curates",
            syncedAt,
          },
          {
            relation: "following",
            targetType: "Channel",
            arenaEntityId: 8801,
            slug: "editorial-grids",
            name: "Editorial Grids",
            avatarUrl: null,
            bioPlain: "Swiss typography references",
            channelCount: 0,
            followerCount: 0,
            followingCount: 0,
            blockCount: 18,
            memberCount: 0,
            visibility: "open",
            ownerSlug: "ada-curates",
            ownerName: "Ada Curates",
            arenaUrl: "https://www.are.na/ada-curates/editorial-grids",
            syncedAt,
          },
        ],
        syncedAt
      );

      await replaceDemoSocialConnections(
        "followers",
        [
          {
            relation: "followers",
            targetType: "User",
            arenaEntityId: 501,
            slug: "milo-reads",
            name: "Milo Reads",
            avatarUrl: null,
            bioPlain: "Archival reader",
            channelCount: 5,
            followerCount: 19,
            followingCount: 44,
            blockCount: 0,
            memberCount: 0,
            visibility: null,
            ownerSlug: null,
            ownerName: null,
            arenaUrl: "https://www.are.na/milo-reads",
            syncedAt,
          },
        ],
        syncedAt
      );

      const followingPage = await listDemoSocialConnections({
        relation: "following",
        page: 1,
        per: 24,
      });
      assert.equal(followingPage.hasSnapshot, true);
      assert.equal(followingPage.counts.following, 2);
      assert.equal(followingPage.counts.followers, 1);
      assert.equal(followingPage.users.length, 1);
      assert.equal(followingPage.channels.length, 1);

      const followersPage = await listDemoSocialConnections({
        relation: "followers",
        filterType: "User",
        page: 1,
        per: 24,
      });
      assert.equal(followersPage.users.length, 1);
      assert.equal(followersPage.users[0]?.slug, "milo-reads");

      // Mirror one channel & block into demo store and verify localImport lookup
      await upsertDemoArenaChannelAndBlocks({
        channel: {
          arenaChannelId: 8801,
          slug: "editorial-grids",
          title: "Editorial Grids",
          descriptionMd: "Swiss typography references",
          visibility: "open",
          ownerSlug: "ada-curates",
          ownerName: "Ada Curates",
          ownerArenaUserId: 401,
          blockCount: 1,
          totalContents: 1,
          arenaUrl: "https://www.are.na/ada-curates/editorial-grids",
          updatedAt: syncedAt,
        },
        blocks: [
          {
            arenaBlockId: 77001,
            type: "Link",
            rawArenaType: "Link",
            title: "Grid Systems",
            descriptionMd: "Classic monograph",
            contentMd: null,
            sourceUrl: "https://example.com/grid-systems",
            previewImageUrl: null,
            thumbnailUrl: null,
            attachmentFilename: null,
            attachmentContentType: null,
            attachmentFileSize: null,
            embedHtml: null,
            authorName: "Ada Curates",
            authorSlug: "ada-curates",
            arenaAuthorId: 401,
            arenaUrl: "https://www.are.na/block/77001",
            state: "available",
            position: 0,
            pinned: false,
            updatedAt: syncedAt,
          },
        ],
      });

      const lookup = await lookupDemoLocalImports({
        arenaChannelIds: [8801, 99999],
        arenaBlockIds: [77001, 77002],
      });

      const chStatus = lookup.channelsByArenaId.get(8801);
      assert.ok(chStatus?.imported);
      assert.equal(chStatus?.localChannelSlug, "editorial-grids");
      assert.equal(chStatus?.importedBlockCount, 1);
      assert.equal(lookup.channelsByArenaId.get(99999), undefined);

      const blkStatus = lookup.blocksByArenaId.get(77001);
      assert.ok(blkStatus?.imported);
      assert.equal(lookup.blocksByArenaId.get(77002), undefined);
    } finally {
      if (prevDemoDir === undefined) delete process.env.LOC_AL_DEMO_DIR;
      else process.env.LOC_AL_DEMO_DIR = prevDemoDir;
      if (prevDemoMode === undefined) delete process.env.LOCAL_DEMO_MODE;
      else process.env.LOCAL_DEMO_MODE = prevDemoMode;
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
