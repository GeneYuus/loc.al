import type { BridgeSyncMode } from "@/lib/types";

export function formatMirroredStatusLabel(
  mode?: BridgeSyncMode | null,
  compact = false
): string {
  if (compact) return "Mirrored";
  if (mode === "bidirectional") return "Mirrored · Bidirectional";
  if (mode === "pull_mirror") return "Mirrored · Pull";
  return "Mirrored";
}

export function getMirroredStatusTitle(mode?: BridgeSyncMode | null): string {
  if (mode === "bidirectional") {
    return "Mirrored locally · Bidirectional sync with Are.na";
  }
  if (mode === "pull_mirror") {
    return "Mirrored locally · Pull mirror from Are.na";
  }
  return "Mirrored locally from Are.na";
}
