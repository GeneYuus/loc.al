import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildChannelExportHtml,
  buildChannelExportJson,
  escapeHtml,
  sanitizeDownloadFilename,
  type ChannelExportPayload,
} from "./channel-export";
import {
  authorizeLocalApiRequest,
  buildLocalApiCorsHeaders,
  isSameOriginBrowserRequest,
  verifyLocalApiKey,
} from "./local-api-auth";
import {
  buildContainsLikePattern,
  escapeLikePattern,
  parseSearchParams,
  sanitizeSearchInput,
} from "./search-query";

describe("Pass 4 — Search query normalization & LIKE escaping", () => {
  it("handles empty and whitespace-only search queries safely", () => {
    const empty = parseSearchParams(new URLSearchParams(""));
    assert.equal(empty.q, "");
    assert.equal(empty.type, "All");
    assert.equal(empty.origin, "All");
    assert.equal(empty.limit, 24);

    const spaces = parseSearchParams(new URLSearchParams("q=   \t\n  "));
    assert.equal(spaces.q, "");
  });

  it("preserves special characters safely without throwing and escapes LIKE wildcards", () => {
    const sqlPayload = "'; DROP TABLE blocks; -- 100%_raw\\path & (a | !b):*";
    const parsed = parseSearchParams(
      new URLSearchParams({
        q: sqlPayload,
        type: "Image",
        origin: "arena_bridged",
        limit: "999",
      })
    );

    assert.equal(parsed.q, sqlPayload);
    assert.equal(parsed.type, "Image");
    assert.equal(parsed.origin, "arena_bridged");
    assert.equal(parsed.limit, 60);

    const escaped = escapeLikePattern("100%_test\\slash");
    assert.equal(escaped, "100\\%\\_test\\\\slash");
    assert.equal(
      buildContainsLikePattern("50%_off"),
      "%50\\%\\_off%"
    );
  });

  it("strips control characters and clamps overly long queries", () => {
    const dirty = "hello\u0000world\u0007" + "x".repeat(300);
    const cleaned = sanitizeSearchInput(dirty);
    assert.equal(cleaned.length, 200);
    assert.ok(!cleaned.includes("\u0000"));
    assert.ok(!cleaned.includes("\u0007"));
  });

  it("defaults unrecognized type and origin filters cleanly to All", () => {
    const parsed = parseSearchParams(
      new URLSearchParams({ type: "DROP TABLE", origin: "unknown", limit: "-5" })
    );
    assert.equal(parsed.type, "All");
    assert.equal(parsed.origin, "All");
    assert.equal(parsed.limit, 1);
  });
});

describe("Pass 4 — X-Local-Api-Key enforcement & extension CORS", () => {
  it("allows all requests when LOCAL_API_KEY is not configured", () => {
    const req = {
      url: "http://100.78.162.22:3080/api/blocks",
      headers: new Headers({
        origin: "chrome-extension://abcdefghijklmnop",
      }),
    };
    const result = authorizeLocalApiRequest(req, "");
    assert.equal(result.authorized, true);
    assert.equal(
      result.corsHeaders["Access-Control-Allow-Origin"],
      "chrome-extension://abcdefghijklmnop"
    );
  });

  it("enforces X-Local-Api-Key on extension, cross-origin, and external CLI calls", () => {
    const secret = "localna-super-secret-key-2026";

    // Missing key from Chrome extension -> 401
    const extMissing = authorizeLocalApiRequest(
      {
        url: "http://100.78.162.22:3080/api/blocks",
        headers: new Headers({
          host: "100.78.162.22:3080",
          origin: "chrome-extension://abcdefghijklmnop",
        }),
      },
      secret
    );
    assert.equal(extMissing.authorized, false);
    assert.equal(
      extMissing.corsHeaders["Access-Control-Allow-Origin"],
      "chrome-extension://abcdefghijklmnop"
    );

    // Wrong key from Firefox/Waterfox extension -> 401
    const extWrong = authorizeLocalApiRequest(
      {
        url: "http://100.78.162.22:3080/api/channels",
        headers: new Headers({
          host: "100.78.162.22:3080",
          origin: "moz-extension://1234-5678",
          "x-local-api-key": "wrong-key",
        }),
      },
      secret
    );
    assert.equal(extWrong.authorized, false);

    // Valid key from extension -> authorized
    const extValid = authorizeLocalApiRequest(
      {
        url: "http://100.78.162.22:3080/api/blocks",
        headers: new Headers({
          host: "100.78.162.22:3080",
          origin: "chrome-extension://abcdefghijklmnop",
          "x-local-api-key": secret,
        }),
      },
      secret
    );
    assert.equal(extValid.authorized, true);

    // External curl/CLI call without key -> 401
    const cliMissing = authorizeLocalApiRequest(
      {
        url: "http://100.78.162.22:3080/api/blocks",
        headers: new Headers({ host: "100.78.162.22:3080" }),
      },
      secret
    );
    assert.equal(cliMissing.authorized, false);
  });

  it("allows same-origin browser UI requests seamlessly without exposing the key", () => {
    const secret = "localna-super-secret-key-2026";
    const sameOriginPost = {
      url: "http://100.78.162.22:3080/api/blocks",
      headers: new Headers({
        host: "100.78.162.22:3080",
        origin: "http://100.78.162.22:3080",
        "sec-fetch-site": "same-origin",
      }),
    };

    assert.equal(
      isSameOriginBrowserRequest(sameOriginPost.headers, sameOriginPost.url),
      true
    );
    assert.equal(authorizeLocalApiRequest(sameOriginPost, secret).authorized, true);

    // Rejects explicitly supplied wrong key even on same-origin
    const badExplicit = {
      url: "http://100.78.162.22:3080/api/blocks",
      headers: new Headers({
        host: "100.78.162.22:3080",
        origin: "http://100.78.162.22:3080",
        "sec-fetch-site": "same-origin",
        "x-local-api-key": "wrong",
      }),
    };
    assert.equal(authorizeLocalApiRequest(badExplicit, secret).authorized, false);
  });

  it("never echoes untrusted third-party web origins in CORS headers", () => {
    const cors = buildLocalApiCorsHeaders(
      new Headers({
        host: "100.78.162.22:3080",
        origin: "https://evil.example.com",
      }),
      "http://100.78.162.22:3080/api/blocks"
    );
    assert.equal(cors["Access-Control-Allow-Origin"], undefined);
    assert.equal(verifyLocalApiKey("abc", "abc"), true);
    assert.equal(verifyLocalApiKey("abc", "abcd"), false);
  });
});

describe("Pass 4 — Channel export HTML escaping & ZIP archive mapping", () => {
  const samplePayload: ChannelExportPayload = {
    schemaVersion: "loc.al/channel-export/v1",
    exportedAt: "2026-12-11T12:00:00.000Z",
    channel: {
      id: "00000000-0000-4000-8000-000000000001",
      ownerId: "00000000-0000-4000-8000-000000000002",
      ownerUsername: "local",
      ownerFullName: "Local Owner",
      slug: "research-notes",
      title: 'Research <script>alert("xss")</script>',
      descriptionMd: "Notes & references",
      visibility: "closed",
      bridgeSyncMode: "none",
      lastSyncedAt: null,
      createdAt: "2026-12-11T10:00:00.000Z",
      updatedAt: "2026-12-11T11:00:00.000Z",
      blockCount: 1,
    },
    blocks: [
      {
        connectionId: "00000000-0000-4000-8000-000000000003",
        position: 1000,
        isPinned: true,
        connectedAt: "2026-12-11T11:00:00.000Z",
        block: {
          id: "00000000-0000-4000-8000-000000000004",
          authorId: "00000000-0000-4000-8000-000000000002",
          authorUsername: "local",
          authorFullName: "Local Owner",
          type: "Image",
          origin: "arena_bridged",
          title: 'Specimen <img src=x onerror="alert(1)">',
          descriptionMd: "Safe & sound",
          contentMd: null,
          sourceUrl: "javascript:alert(1)",
          embedHtml: null,
          altText: "Alt text",
          localFilePath: "sha256/ab/abcdef.png",
          thumbFilePath: "thumbs/ab/abcdef.webp",
          mimeType: "image/png",
          fileSizeBytes: 1024,
          width: 400,
          height: 300,
          linkedChannelId: null,
          linkedChannel: null,
          arenaBlockId: 12345,
          arenaSourceUrl: "https://www.are.na/block/12345",
          createdAt: "2026-12-11T11:00:00.000Z",
          updatedAt: "2026-12-11T11:00:00.000Z",
          connectionCount: 2,
          commentCount: 1,
        },
        comments: [
          {
            id: "00000000-0000-4000-8000-000000000005",
            blockId: "00000000-0000-4000-8000-000000000004",
            authorId: "00000000-0000-4000-8000-000000000002",
            authorUsername: "local",
            authorFullName: "Local Owner",
            bodyMd: "<b>Bold comment</b>",
            createdAt: "2026-12-11T11:30:00.000Z",
          },
        ],
      },
    ],
  };

  it("strictly escapes HTML entities and rejects javascript: links", () => {
    assert.equal(escapeHtml(`<script>'&"</script>`), "&lt;script&gt;&#39;&amp;&quot;&lt;/script&gt;");
    assert.equal(sanitizeDownloadFilename("../Weird Slug!?.zip"), "weird-slug-zip");

    const mediaMap = new Map<string, string>([
      ["sha256/ab/abcdef.png", "media/sha256/ab/abcdef.png"],
      ["thumbs/ab/abcdef.webp", "media/thumbs/ab/abcdef.webp"],
    ]);

    const html = buildChannelExportHtml(samplePayload, { mediaPathMap: mediaMap });
    assert.ok(!html.includes("<script>alert"));
    assert.ok(!html.includes("javascript:alert"));
    assert.ok(html.includes("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"));
    assert.ok(html.includes("&lt;b&gt;Bold comment&lt;/b&gt;"));
    assert.ok(html.includes('src="media/thumbs/ab/abcdef.webp"'));
    assert.ok(html.includes('href="media/sha256/ab/abcdef.png"'));
    assert.ok(html.includes("https://www.are.na/block/12345"));

    const json = JSON.parse(buildChannelExportJson(samplePayload, mediaMap)) as {
      blocks: Array<{ archiveFiles: { original: string; thumbnail: string } }>;
    };
    assert.equal(
      json.blocks[0].archiveFiles.original,
      "media/sha256/ab/abcdef.png"
    );
    assert.equal(
      json.blocks[0].archiveFiles.thumbnail,
      "media/thumbs/ab/abcdef.webp"
    );
  });
});
