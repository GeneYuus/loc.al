import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildArenaBlockUrl,
  buildArenaChannelUrl,
  extractRemoteChannelsFromSnapshot,
  mapArenaBlockType,
  mapArenaVisibility,
  parseArenaInput,
} from "./arena-bridge-parser";
import { InMemoryTokenBucket } from "./arena-bridge-core";

describe("parseArenaInput", () => {
  it("parses full Are.na channel URLs", () => {
    assert.deepEqual(
      parseArenaInput("https://www.are.na/charles-broskoski/arena-influences"),
      {
        kind: "channel",
        ownerSlug: "charles-broskoski",
        slug: "arena-influences",
        raw: "https://www.are.na/charles-broskoski/arena-influences",
      }
    );

    assert.deepEqual(parseArenaInput("are.na/damon-zucconi/web-brutalism/"), {
      kind: "channel",
      ownerSlug: "damon-zucconi",
      slug: "web-brutalism",
      raw: "are.na/damon-zucconi/web-brutalism/",
    });
  });

  it("parses full Are.na block URLs and API v3 URLs", () => {
    assert.deepEqual(parseArenaInput("https://www.are.na/block/12345678"), {
      kind: "block",
      blockId: 12345678,
      raw: "https://www.are.na/block/12345678",
    });

    assert.deepEqual(parseArenaInput("are.na/block/98765"), {
      kind: "block",
      blockId: 98765,
      raw: "are.na/block/98765",
    });

    assert.deepEqual(parseArenaInput("https://api.are.na/v3/blocks/424242"), {
      kind: "block",
      blockId: 424242,
      raw: "https://api.are.na/v3/blocks/424242",
    });

    assert.deepEqual(
      parseArenaInput("https://api.are.na/v3/channels/arena-influences"),
      {
        kind: "channel",
        slug: "arena-influences",
        raw: "https://api.are.na/v3/channels/arena-influences",
      }
    );
  });

  it("parses bare numeric IDs, channel slugs, and shorthand", () => {
    assert.deepEqual(parseArenaInput("334455"), {
      kind: "numeric",
      id: 334455,
      raw: "334455",
    });

    assert.deepEqual(parseArenaInput("arena-influences"), {
      kind: "channel",
      slug: "arena-influences",
      raw: "arena-influences",
    });

    assert.deepEqual(parseArenaInput("block/551122"), {
      kind: "block",
      blockId: 551122,
      raw: "block/551122",
    });

    assert.deepEqual(parseArenaInput("owner-name/research-archive"), {
      kind: "channel",
      ownerSlug: "owner-name",
      slug: "research-archive",
      raw: "owner-name/research-archive",
    });
  });

  it("routes free-text multi-word queries to search", () => {
    assert.deepEqual(parseArenaInput("swiss brutalist typography"), {
      kind: "search",
      query: "swiss brutalist typography",
      raw: "swiss brutalist typography",
    });
  });
});

describe("Are.na mapping & snapshot helpers", () => {
  it("maps Are.na v3 channel visibility and block types cleanly", () => {
    assert.equal(mapArenaVisibility("public"), "open");
    assert.equal(mapArenaVisibility("closed"), "closed");
    assert.equal(mapArenaVisibility("private"), "private");

    assert.equal(mapArenaBlockType("Embed"), "Media");
    assert.equal(mapArenaBlockType("Image"), "Image");
    assert.equal(mapArenaBlockType("Text"), "Text");
    assert.equal(mapArenaBlockType("Link"), "Link");
    assert.equal(mapArenaBlockType("Attachment"), "Attachment");
  });

  it("extracts safe remote connections from arena_snapshot_json", () => {
    const refs = extractRemoteChannelsFromSnapshot({
      remoteConnections: [
        {
          id: 101,
          slug: "arena-influences",
          title: "Are.na Influences",
          ownerUsername: "charles-broskoski",
          visibility: "open",
          url: "https://www.are.na/charles-broskoski/arena-influences",
        },
        {
          id: 102,
          slug: "unsafe-url-test",
          title: "Unsafe URL Fallback",
          ownerUsername: "tester",
          visibility: "closed",
          url: "javascript:alert(1)",
        },
      ],
    });

    assert.equal(refs.length, 2);
    assert.equal(
      refs[0].url,
      "https://www.are.na/charles-broskoski/arena-influences"
    );
    assert.equal(refs[1].url, buildArenaChannelUrl("unsafe-url-test", "tester"));
    assert.equal(buildArenaBlockUrl(999), "https://www.are.na/block/999");
  });
});

describe("InMemoryTokenBucket rate limiter", () => {
  it("enforces 30 req/min floor and honors Retry-After pause windows", () => {
    const bucket = new InMemoryTokenBucket(30, 60_000);
    const start = 1_700_000_000_000;

    for (let i = 0; i < 30; i++) {
      assert.equal(bucket.tryAcquire(start), 0);
    }

    const waitMs = bucket.tryAcquire(start);
    assert.ok(waitMs >= 1900 && waitMs <= 2100);

    assert.equal(bucket.tryAcquire(start + 2000), 0);

    bucket.setPauseUntil(start + 15_000);
    assert.equal(bucket.tryAcquire(start + 5000), 10_000);
    assert.equal(bucket.tryAcquire(start + 15_000), 0);
  });
});
