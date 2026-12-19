import type { BlockType } from "@/lib/types";

/**
 * Defines Are.na's practical push upload limits so local-first high-resolution
 * masters (>15 MB) and specialized creative/technical formats stay lossless on
 * disk and are marked `local_only` for Are.na sync without stalling push queues.
 */
export const ARENA_MAX_PUSH_BYTES = 15 * 1024 * 1024; // 15 MB

const ARENA_PUSH_SUPPORTED_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/svg+xml",
  "application/pdf",
  "video/mp4",
  "video/quicktime",
  "audio/mpeg",
  "audio/mp4",
  "text/plain",
  "text/markdown",
]);

export interface ArenaPushEligibilityResult {
  eligible: boolean;
  reason: string | null;
}

/**
 * Evaluates whether a local file-backed block can be pushed cleanly to Are.na
 * or should be preserved solely as a lossless `local_only` master.
 */
export function evaluateArenaPushEligibility(params: {
  blockType: BlockType;
  fileSizeBytes?: number | null;
  mimeType?: string | null;
  localFilePath?: string | null;
}): ArenaPushEligibilityResult {
  if (!params.localFilePath) {
    return { eligible: true, reason: null };
  }

  // Only local disk files (not remote HTTP URLs) are subject to upload push limits
  if (/^https?:\/\//i.test(params.localFilePath)) {
    return { eligible: true, reason: null };
  }

  const size = params.fileSizeBytes ?? 0;
  if (size > ARENA_MAX_PUSH_BYTES) {
    const sizeMb = (size / (1024 * 1024)).toFixed(1);
    return {
      eligible: false,
      reason: `Exceeds Are.na 15 MB upload limit (${sizeMb} MB) — kept as lossless local master.`,
    };
  }

  const normalizedMime = params.mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalizedMime && !ARENA_PUSH_SUPPORTED_MIMES.has(normalizedMime)) {
    return {
      eligible: false,
      reason: `Format (${normalizedMime}) preserved locally beyond Are.na upload support.`,
    };
  }

  return { eligible: true, reason: null };
}
