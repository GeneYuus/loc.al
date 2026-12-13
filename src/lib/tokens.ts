import {
  ALIASES,
  BASE_FONT_SIZE_PX,
  BLURS,
  BREAKPOINTS,
  COLORS,
  FONTS,
  FONT_SIZES,
  RADII,
  SHADOWS,
  SPACE,
  type Colors,
} from "@aredotna/tokens";

export type ArenaThemeMode = "light" | "dark" | "dawn" | "dusk";
export type ArenaThemePreference = ArenaThemeMode | "twilight" | "system";
export type ChannelVisibility = "open" | "closed" | "private";

export {
  ALIASES,
  BASE_FONT_SIZE_PX,
  BLURS,
  BREAKPOINTS,
  COLORS,
  FONTS,
  FONT_SIZES,
  RADII,
  SHADOWS,
  SPACE,
  type Colors,
};

export const ARENA_PALETTE_MODES: readonly ArenaThemeMode[] = [
  "light",
  "dawn",
  "dusk",
  "dark",
] as const;

export const ARENA_THEME_PREFERENCES: readonly ArenaThemePreference[] = [
  "light",
  "dark",
  "dawn",
  "dusk",
  "twilight",
  "system",
] as const;

export interface ArenaThemeMeta {
  id: ArenaThemePreference;
  label: string;
  description: string;
  palettePreview: ArenaThemeMode;
}

export const ARENA_THEME_METADATA: readonly ArenaThemeMeta[] = [
  {
    id: "light",
    label: "Light",
    description: "Classic crisp white canvas with high-contrast black ink.",
    palettePreview: "light",
  },
  {
    id: "dark",
    label: "Dark",
    description: "Pure black canvas with crisp white typography and low glare.",
    palettePreview: "dark",
  },
  {
    id: "dawn",
    label: "Dawn",
    description: "Warm morning paper (#F5F1F0) with soft umber ink and rose private accents.",
    palettePreview: "dawn",
  },
  {
    id: "dusk",
    label: "Dusk",
    description: "Deep violet-slate (#16171E) with lavender-white ink for low-light focus.",
    palettePreview: "dusk",
  },
  {
    id: "twilight",
    label: "Twilight",
    description: "Follows the time of day across Dawn, Light, Dusk, and Dark automatically.",
    palettePreview: "dusk",
  },
  {
    id: "system",
    label: "System",
    description: "Matches your operating system Light or Dark appearance automatically.",
    palettePreview: "light",
  },
] as const;

export function isValidArenaThemePreference(
  value: unknown
): value is ArenaThemePreference {
  return (
    typeof value === "string" &&
    (ARENA_THEME_PREFERENCES as readonly string[]).includes(value)
  );
}

/**
 * Resolves Are.na's solar Twilight schedule based on local clock hour:
 * - 05:00–08:59 -> Dawn (#F5F1F0)
 * - 09:00–16:59 -> Light (#FFFFFF)
 * - 17:00–20:59 -> Dusk (#16171E)
 * - 21:00–04:59 -> Dark (#000000)
 */
export function resolveTwilightPalette(date: Date = new Date()): ArenaThemeMode {
  const hour = date.getHours();
  if (hour >= 5 && hour < 9) return "dawn";
  if (hour >= 9 && hour < 17) return "light";
  if (hour >= 17 && hour < 21) return "dusk";
  return "dark";
}

export function resolveArenaThemeMode(
  preference: ArenaThemePreference,
  options?: { prefersDark?: boolean; now?: Date }
): ArenaThemeMode {
  if (preference === "twilight") {
    return resolveTwilightPalette(options?.now);
  }
  if (preference === "system") {
    return options?.prefersDark ? "dark" : "light";
  }
  return preference;
}

export function isDarkArenaPalette(mode: ArenaThemeMode): boolean {
  return mode === "dark" || mode === "dusk";
}

/**
 * Resolve a Stitches-style alias value from @aredotna/tokens (e.g. "$green3")
 * against a specific theme palette in COLORS.
 */
export function resolveArenaAlias(
  aliasKey: keyof typeof ALIASES,
  mode: ArenaThemeMode
): string {
  const raw = ALIASES[aliasKey];
  const tokenName = raw.startsWith("$") ? raw.slice(1) : raw;
  const palette = COLORS[mode] as Record<string, string | number | boolean>;
  const resolved = palette[tokenName];
  return typeof resolved === "string" ? resolved : raw;
}

export interface SemanticVisibilityTokens {
  visibility: ChannelVisibility;
  label: string;
  description: string;
  bg: string;
  border: string;
  fg: string;
  aliasKeys: {
    bg: keyof typeof ALIASES;
    border: keyof typeof ALIASES;
    fg: keyof typeof ALIASES;
  };
}

export function getVisibilityTokens(
  mode: ArenaThemeMode
): Record<ChannelVisibility, SemanticVisibilityTokens> {
  return {
    open: {
      visibility: "open",
      label: "Open",
      description: "Anyone on the instance or bridge can view and connect blocks.",
      bg: resolveArenaAlias("channelPublic1", mode),
      border: resolveArenaAlias("channelPublic2", mode),
      fg: resolveArenaAlias("channelPublic3", mode),
      aliasKeys: {
        bg: "channelPublic1",
        border: "channelPublic2",
        fg: "channelPublic3",
      },
    },
    closed: {
      visibility: "closed",
      label: "Closed",
      description: "Visible to browse; only the owner can connect or edit blocks.",
      bg: resolveArenaAlias("channelClosed1", mode),
      border: resolveArenaAlias("channelClosed2", mode),
      fg: resolveArenaAlias("channelClosed3", mode),
      aliasKeys: {
        bg: "channelClosed1",
        border: "channelClosed2",
        fg: "channelClosed3",
      },
    },
    private: {
      visibility: "private",
      label: "Private",
      description: "Local-only workspace visible exclusively to the instance owner.",
      bg: resolveArenaAlias("channelPrivate1", mode),
      border: resolveArenaAlias("channelPrivate2", mode),
      fg: resolveArenaAlias("channelPrivate3", mode),
      aliasKeys: {
        bg: "channelPrivate1",
        border: "channelPrivate2",
        fg: "channelPrivate3",
      },
    },
  };
}

export const MONOCHROME_SCALE_KEYS = [
  "gray0",
  "gray1",
  "gray2",
  "gray3",
  "gray4",
  "gray5",
  "gray6",
  "gray7",
] as const;

export type MonochromeScaleKey = (typeof MONOCHROME_SCALE_KEYS)[number];
