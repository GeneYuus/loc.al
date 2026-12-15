import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  extractChannelRouteFromPathname,
  orderOwnedChannelsForPicker,
  resolveCurrentOwnedChannel,
} from "./create-flow";
import type { ChannelSummary } from "./types";

function makeChannel(overrides: Partial<ChannelSummary>): ChannelSummary {
  return {
    id: overrides.id ?? "ch-1",
    slug: overrides.slug ?? "my-channel",
    title: overrides.title ?? "My Channel",
    descriptionMd: null,
    visibility: overrides.visibility ?? "closed",
    ownerId: overrides.ownerId ?? "u-1",
    ownerUsername: overrides.ownerUsername ?? "local",
    ownerFullName: overrides.ownerFullName ?? "Local User",
    arenaChannelId: overrides.arenaChannelId ?? null,
    bridgeSyncMode: overrides.bridgeSyncMode ?? "none",
    lastSyncedAt: null,
    protectFromPrune: false,
    isOwnChannel: overrides.isOwnChannel ?? true,
    blockCount: overrides.blockCount ?? 3,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
}

describe("Create Flow — Route-aware channel detection & picker ordering", () => {
  it("extracts username and slug from channel routes and ignores reserved routes", () => {
    assert.deepEqual(extractChannelRouteFromPathname("/local/archival-grids"), {
      username: "local",
      slug: "archival-grids",
    });
    assert.deepEqual(
      extractChannelRouteFromPathname("/local/archival-grids?page=2#top"),
      {
        username: "local",
        slug: "archival-grids",
      }
    );

    assert.equal(extractChannelRouteFromPathname("/"), null);
    assert.equal(extractChannelRouteFromPathname("/local"), null);
    assert.equal(extractChannelRouteFromPathname("/local/following"), null);
    assert.equal(
      extractChannelRouteFromPathname("/groups/design-systems"),
      null
    );
    assert.equal(extractChannelRouteFromPathname("/block/arena-12345"), null);
    assert.equal(extractChannelRouteFromPathname("/settings/sync"), null);
    assert.equal(extractChannelRouteFromPathname("/bridge/inspect"), null);
  });

  it("auto-selects currently viewed owned channel and rejects external mirrored channels", () => {
    const owned = makeChannel({
      id: "ch-owned",
      ownerUsername: "local",
      slug: "research-notes",
      isOwnChannel: true,
    });
    const externalMirrored = makeChannel({
      id: "ch-external",
      ownerUsername: "other-curator",
      slug: "type-specimens",
      isOwnChannel: false,
    });

    assert.equal(
      resolveCurrentOwnedChannel("/local/research-notes", [
        externalMirrored,
        owned,
      ])?.id,
      "ch-owned"
    );

    assert.equal(
      resolveCurrentOwnedChannel("/LOCAL/research-notes", [owned])?.id,
      "ch-owned"
    );

    assert.equal(
      resolveCurrentOwnedChannel("/other-curator/type-specimens", [
        externalMirrored,
        owned,
      ]),
      null
    );
  });

  it("filters picker to owned channels and pins current channel first", () => {
    const ch1 = makeChannel({ id: "ch-1", title: "Alpha", isOwnChannel: true });
    const ch2 = makeChannel({
      id: "ch-2",
      title: "External Mirror",
      isOwnChannel: false,
    });
    const ch3 = makeChannel({ id: "ch-3", title: "Beta", isOwnChannel: true });

    const ordered = orderOwnedChannelsForPicker([ch1, ch2, ch3], "ch-3");
    assert.deepEqual(
      ordered.map((c) => c.id),
      ["ch-3", "ch-1"]
    );
  });
});
