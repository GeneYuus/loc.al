"use client";

import React from "react";
import ArenaLogoIcon from "@aredotna/icons/ArenaLogoIcon";
import AsteriskIcon from "@aredotna/icons/AsteriskIcon";
import ClosedIcon from "@aredotna/icons/ClosedIcon";
import HamburgerIcon from "@aredotna/icons/HamburgerIcon";
import InvestorIcon from "@aredotna/icons/InvestorIcon";
import OpenIcon from "@aredotna/icons/OpenIcon";
import PinIcon from "@aredotna/icons/PinIcon";
import PremiumIcon from "@aredotna/icons/PremiumIcon";
import PrivateIcon from "@aredotna/icons/PrivateIcon";
import SupporterIcon from "@aredotna/icons/SupporterIcon";
import TeamIcon from "@aredotna/icons/TeamIcon";
import UnpinIcon from "@aredotna/icons/UnpinIcon";
import { cn } from "@/lib/utils";

/**
 * Re-export all 12 verified components from @aredotna/icons (v0.2.0).
 * Imported individually to avoid the dev warning in @aredotna/icons/allIcons.
 */
export {
  ArenaLogoIcon,
  AsteriskIcon,
  ClosedIcon,
  HamburgerIcon,
  InvestorIcon,
  OpenIcon,
  PinIcon,
  PremiumIcon,
  PrivateIcon,
  SupporterIcon,
  TeamIcon,
  UnpinIcon,
};

export interface ArenaIconMeta {
  name: ArenaIconName;
  componentName: string;
  importPath: string;
  intrinsicWidth: number;
  intrinsicHeight: number;
  category: "Brand" | "Visibility" | "Action" | "Membership";
}

const ICON_COMPONENTS = {
  ArenaLogo: ArenaLogoIcon,
  Asterisk: AsteriskIcon,
  Closed: ClosedIcon,
  Hamburger: HamburgerIcon,
  Investor: InvestorIcon,
  Open: OpenIcon,
  Pin: PinIcon,
  Premium: PremiumIcon,
  Private: PrivateIcon,
  Supporter: SupporterIcon,
  Team: TeamIcon,
  Unpin: UnpinIcon,
} as const;

export type ArenaIconName = keyof typeof ICON_COMPONENTS;

export const ARENA_ICON_METADATA: readonly ArenaIconMeta[] = [
  {
    name: "ArenaLogo",
    componentName: "ArenaLogoIcon",
    importPath: "@aredotna/icons/ArenaLogoIcon",
    intrinsicWidth: 13,
    intrinsicHeight: 8,
    category: "Brand",
  },
  {
    name: "Asterisk",
    componentName: "AsteriskIcon",
    importPath: "@aredotna/icons/AsteriskIcon",
    intrinsicWidth: 7,
    intrinsicHeight: 8,
    category: "Brand",
  },
  {
    name: "Open",
    componentName: "OpenIcon",
    importPath: "@aredotna/icons/OpenIcon",
    intrinsicWidth: 180,
    intrinsicHeight: 180,
    category: "Visibility",
  },
  {
    name: "Closed",
    componentName: "ClosedIcon",
    importPath: "@aredotna/icons/ClosedIcon",
    intrinsicWidth: 180,
    intrinsicHeight: 180,
    category: "Visibility",
  },
  {
    name: "Private",
    componentName: "PrivateIcon",
    importPath: "@aredotna/icons/PrivateIcon",
    intrinsicWidth: 180,
    intrinsicHeight: 180,
    category: "Visibility",
  },
  {
    name: "Pin",
    componentName: "PinIcon",
    importPath: "@aredotna/icons/PinIcon",
    intrinsicWidth: 15,
    intrinsicHeight: 15,
    category: "Action",
  },
  {
    name: "Unpin",
    componentName: "UnpinIcon",
    importPath: "@aredotna/icons/UnpinIcon",
    intrinsicWidth: 15,
    intrinsicHeight: 15,
    category: "Action",
  },
  {
    name: "Hamburger",
    componentName: "HamburgerIcon",
    importPath: "@aredotna/icons/HamburgerIcon",
    intrinsicWidth: 28,
    intrinsicHeight: 28,
    category: "Action",
  },
  {
    name: "Team",
    componentName: "TeamIcon",
    importPath: "@aredotna/icons/TeamIcon",
    intrinsicWidth: 180,
    intrinsicHeight: 180,
    category: "Membership",
  },
  {
    name: "Premium",
    componentName: "PremiumIcon",
    importPath: "@aredotna/icons/PremiumIcon",
    intrinsicWidth: 181,
    intrinsicHeight: 181,
    category: "Membership",
  },
  {
    name: "Supporter",
    componentName: "SupporterIcon",
    importPath: "@aredotna/icons/SupporterIcon",
    intrinsicWidth: 180,
    intrinsicHeight: 181,
    category: "Membership",
  },
  {
    name: "Investor",
    componentName: "InvestorIcon",
    importPath: "@aredotna/icons/InvestorIcon",
    intrinsicWidth: 180,
    intrinsicHeight: 180,
    category: "Membership",
  },
] as const;

const META_BY_NAME: Record<ArenaIconName, ArenaIconMeta> = Object.fromEntries(
  ARENA_ICON_METADATA.map((item) => [item.name, item])
) as Record<ArenaIconName, ArenaIconMeta>;

export interface ArenaIconProps {
  name: ArenaIconName;
  /** Height in pixels; width scales proportionally to the icon's intrinsic viewBox. */
  size?: number;
  className?: string;
  label?: string;
}

/**
 * Typed wrapper around @aredotna/icons.
 * Every @aredotna/icons SVG uses `position: absolute; inset: 0; width: 100%; height: 100%`,
 * so this wrapper provides an aspect-ratio-locked `position: relative` container.
 */
export function ArenaIcon({
  name,
  size = 16,
  className,
  label,
}: ArenaIconProps) {
  const IconComponent = ICON_COMPONENTS[name];
  const meta = META_BY_NAME[name];
  const aspectRatio = meta.intrinsicWidth / meta.intrinsicHeight;
  const computedWidth = Math.round(size * aspectRatio * 100) / 100;

  return (
    <span
      className={cn("relative inline-block shrink-0 align-middle", className)}
      style={{ width: `${computedWidth}px`, height: `${size}px` }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <IconComponent />
    </span>
  );
}
