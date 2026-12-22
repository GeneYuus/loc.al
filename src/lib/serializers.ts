import { blocks, type Block } from "@/db/schema";

/**
 * Shared Drizzle column projection for block list / feed / search / export
 * hot paths. Explicitly omits heavyweight `searchTsv` and `arenaSnapshotJson`
 * columns so Postgres avoids detoasting multi-KB JSONB and tsvector payloads
 * on every row.
 */
export const BLOCK_SUMMARY_COLUMNS = {
  id: blocks.id,
  authorId: blocks.authorId,
  type: blocks.type,
  origin: blocks.origin,
  title: blocks.title,
  descriptionMd: blocks.descriptionMd,
  contentMd: blocks.contentMd,
  sourceUrl: blocks.sourceUrl,
  embedHtml: blocks.embedHtml,
  altText: blocks.altText,
  localFilePath: blocks.localFilePath,
  thumbFilePath: blocks.thumbFilePath,
  blurDataUrl: blocks.blurDataUrl,
  mimeType: blocks.mimeType,
  fileSizeBytes: blocks.fileSizeBytes,
  width: blocks.width,
  height: blocks.height,
  linkedChannelId: blocks.linkedChannelId,
  arenaBlockId: blocks.arenaBlockId,
  arenaSourceUrl: blocks.arenaSourceUrl,
  syncState: blocks.syncState,
  localVerifiedSha256: blocks.localVerifiedSha256,
  onlinePrunedAt: blocks.onlinePrunedAt,
  protectFromPrune: blocks.protectFromPrune,
  discoveryLastShownAt: blocks.discoveryLastShownAt,
  discoverySeenCount: blocks.discoverySeenCount,
  localAddedAt: blocks.localAddedAt,
  createdAt: blocks.createdAt,
  updatedAt: blocks.updatedAt,
} as const;

export type BlockSummaryRow = Omit<Block, "searchTsv" | "arenaSnapshotJson">;
