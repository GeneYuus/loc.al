"use client";

import React, { useState } from "react";
import { motion } from "motion/react";
import {
  Check,
  LayoutGrid,
  Moon,
  Palette,
  PanelTop,
  Sun,
  Sunrise,
  Sunset,
  Table2,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { QuietInfoPopover } from "@/components/QuietInfoPopover";
import { useVaultOverlay } from "@/components/VaultOverlayProvider";
import { useTheme } from "@/hooks/use-theme";
import { IOS_SPRING_SNAPPY } from "@/lib/motion";
import { safeReadJson } from "@/lib/route-cache";
import {
  ARENA_THEME_METADATA,
  COLORS,
  resolveTwilightPalette,
  type ArenaThemeMode,
} from "@/lib/tokens";
import type {
  DefaultChannelViewPreference,
  GridDensityPreference,
  UserPreferencesSummary,
  UserThemePreference,
} from "@/lib/types";
import { cn } from "@/lib/utils";

function renderThemeIcon(id: UserThemePreference) {
  switch (id) {
    case "light":
      return <Sun className="h-3.5 w-3.5" aria-hidden="true" />;
    case "dark":
      return <Moon className="h-3.5 w-3.5" aria-hidden="true" />;
    case "dawn":
      return <Sunrise className="h-3.5 w-3.5" aria-hidden="true" />;
    case "dusk":
    case "twilight":
      return <Sunset className="h-3.5 w-3.5" aria-hidden="true" />;
    default:
      return <Palette className="h-3.5 w-3.5" aria-hidden="true" />;
  }
}

function ThemeSwatchPreview({
  themeId,
  activeTwilightMode,
}: {
  themeId: UserThemePreference;
  activeTwilightMode: ArenaThemeMode;
}) {
  if (themeId === "twilight") {
    const phases: readonly { mode: ArenaThemeMode; label: string }[] = [
      { mode: "dawn", label: "Dawn" },
      { mode: "light", label: "Light" },
      { mode: "dusk", label: "Dusk" },
      { mode: "dark", label: "Dark" },
    ];
    return (
      <div className="grid h-14 w-full grid-cols-4 overflow-hidden rounded-[2px] border border-arena-border">
        {phases.map((phase) => {
          const p = COLORS[phase.mode];
          const isCurrent = phase.mode === activeTwilightMode;
          return (
            <div
              key={phase.mode}
              style={{
                backgroundColor: p.gray0,
                color: p.gray7,
                borderColor: p.gray3,
              }}
              className="flex flex-col justify-between border-r p-1.5 last:border-r-0"
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  style={{ backgroundColor: p.green3 }}
                  className="inline-block h-1.5 w-1.5 rounded-full"
                />
                {isCurrent && (
                  <span
                    style={{ color: p.blue2 }}
                    className="arena-mono-axis text-[9px] font-medium"
                  >
                    NOW
                  </span>
                )}
              </div>
              <span className="truncate text-[10px] font-medium leading-none">
                {phase.label}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  if (themeId === "system") {
    return (
      <div className="grid h-14 w-full grid-cols-2 overflow-hidden rounded-[2px] border border-arena-border">
        {(["light", "dark"] as const).map((mode) => {
          const p = COLORS[mode];
          return (
            <div
              key={mode}
              style={{
                backgroundColor: p.gray0,
                color: p.gray7,
                borderColor: p.gray3,
              }}
              className="flex flex-col justify-between border-r p-2 last:border-r-0"
            >
              <div className="flex items-center gap-1">
                <span
                  style={{ backgroundColor: p.gray1, borderColor: p.gray3 }}
                  className="h-2.5 w-6 rounded-[1px] border"
                />
                <span
                  style={{ backgroundColor: p.green3 }}
                  className="h-1.5 w-1.5 rounded-full"
                />
              </div>
              <span className="text-[10px] font-medium capitalize">{mode}</span>
            </div>
          );
        })}
      </div>
    );
  }

  const p = COLORS[themeId];
  return (
    <div
      style={{
        backgroundColor: p.gray0,
        color: p.gray7,
        borderColor: p.gray3,
      }}
      className="flex h-14 w-full flex-col justify-between overflow-hidden rounded-[2px] border p-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span
            style={{ backgroundColor: p.gray7 }}
            className="h-2 w-8 rounded-[1px]"
          />
          <span
            style={{ backgroundColor: p.gray4 }}
            className="h-2 w-5 rounded-[1px]"
          />
        </div>
        <div className="flex items-center gap-1">
          <span
            style={{ backgroundColor: p.green3 }}
            className="h-2 w-2 rounded-full"
            title="Open channel accent"
          />
          <span
            style={{ backgroundColor: p.red3 }}
            className="h-2 w-2 rounded-full"
            title="Private channel accent"
          />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        <div
          style={{ backgroundColor: p.gray1, borderColor: p.gray3 }}
          className="h-4 rounded-[1px] border"
        />
        <div
          style={{ backgroundColor: p.green1, borderColor: p.green2 }}
          className="h-4 rounded-[1px] border"
        />
        <div
          style={{ backgroundColor: p.red1, borderColor: p.red2 }}
          className="h-4 rounded-[1px] border"
        />
      </div>
    </div>
  );
}

export function AppearanceSplashSection() {
  const { authenticated, preferences, applyAuthSnapshot } = useAuth();
  const { theme, themePreference, setTheme } = useTheme();
  const {
    showLandingSplash,
    savingSplashPref,
    setShowLandingSplash,
    openSplash,
  } = useVaultOverlay();

  const [savingPref, setSavingPref] = useState(false);
  const [prefNotice, setPrefNotice] = useState<string | null>(null);
  const [prefError, setPrefError] = useState<string | null>(null);

  const activeTwilightMode = resolveTwilightPalette();

  const persistPreferences = async (
    patch: Partial<
      Pick<
        UserPreferencesSummary,
        "theme" | "defaultChannelView" | "gridDensity"
      >
    >
  ) => {
    setPrefError(null);
    setPrefNotice(null);

    if (patch.theme) {
      setTheme(patch.theme);
    }

    if (patch.gridDensity) {
      applyAuthSnapshot({
        preferences: {
          ...preferences,
          gridDensity: patch.gridDensity,
        },
      });
    }

    if (!authenticated) {
      if (patch.theme) {
        setPrefNotice(`Applied ${patch.theme} theme in this browser.`);
      } else if (patch.gridDensity) {
        setPrefNotice(`Applied ${patch.gridDensity} spacing in this browser.`);
      } else {
        setPrefNotice("Sign in to save layout preferences to your account.");
      }
      return;
    }

    setSavingPref(true);
    try {
      const res = await fetch("/api/auth/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await safeReadJson<{
        preferences?: UserPreferencesSummary;
        error?: string;
      }>(res);
      if (!res.ok || !data?.preferences) {
        setPrefError(data?.error ?? "Unable to save preferences.");
        return;
      }
      applyAuthSnapshot({
        authenticated: true,
        preferences: data.preferences,
      });
      setPrefNotice("Preferences saved.");
    } catch {
      setPrefError("Network error while saving preferences.");
    } finally {
      setSavingPref(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="arena-settings-heading">Appearance &amp; Splash</h2>
          <QuietInfoPopover
            label="Twilight solar schedule"
            title="Twilight"
            items={[
              "05:00 Dawn",
              "09:00 Light",
              "17:00 Dusk",
              "21:00 Dark",
            ]}
          />
        </div>
        <span className="arena-mono-axis text-xs capitalize text-arena-fg-muted">
          {theme}
          {themePreference === "twilight" ? " · Twilight" : ""}
        </span>
      </div>

      {/* Theme Swatches */}
      <div className="space-y-2.5">
        <span className="arena-settings-label">Theme</span>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {ARENA_THEME_METADATA.map((item) => {
            const selected = themePreference === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={savingPref}
                data-active={selected ? "true" : undefined}
                onClick={() => void persistPreferences({ theme: item.id })}
                aria-pressed={selected}
                className="arena-settings-card flex-col items-stretch justify-start gap-2.5 text-left hover:border-arena-border-strong"
              >
                <ThemeSwatchPreview
                  themeId={item.id}
                  activeTwilightMode={activeTwilightMode}
                />
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-arena-fg">
                      {renderThemeIcon(item.id)}
                      <span>{item.label}</span>
                    </span>
                    {selected && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-arena-open-fg">
                        <Check className="h-3 w-3" aria-hidden="true" />
                        <span>Active</span>
                      </span>
                    )}
                  </div>
                  <p className="arena-wrap-anywhere text-[11px] leading-relaxed text-arena-fg-muted">
                    {item.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Default Channel View & Grid Density */}
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <span className="arena-settings-label">Default Channel View</span>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { id: "grid", label: "Grid", icon: LayoutGrid },
                { id: "table", label: "Table", icon: Table2 },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = preferences.defaultChannelView === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={savingPref}
                  aria-pressed={active}
                  onClick={() =>
                    void persistPreferences({
                      defaultChannelView: opt.id as DefaultChannelViewPreference,
                    })
                  }
                  className={cn(
                    "inline-flex h-[40px] cursor-pointer items-center justify-center gap-2 rounded-[var(--arena-radius-1)] border px-3 text-xs font-medium transition-colors disabled:opacity-50",
                    active
                      ? "border-arena-fg bg-arena-fg text-arena-bg"
                      : "border-arena-border bg-arena-bg text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                  )}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <span className="arena-settings-label">Visual Spacing &amp; Density</span>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: "compact", label: "Compact" },
                { id: "comfortable", label: "Comfortable" },
                { id: "spacious", label: "Spacious" },
              ] as const
            ).map((opt) => {
              const active = preferences.gridDensity === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={savingPref}
                  aria-pressed={active}
                  onClick={() =>
                    void persistPreferences({
                      gridDensity: opt.id as GridDensityPreference,
                    })
                  }
                  className={cn(
                    "inline-flex h-[40px] cursor-pointer items-center justify-center rounded-[var(--arena-radius-1)] border px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
                    active
                      ? "border-arena-fg bg-arena-fg text-arena-bg"
                      : "border-arena-border bg-arena-bg text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Home Splash Card */}
      <div className="arena-settings-card flex-col items-start sm:flex-row sm:items-center">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <PanelTop
              className="h-4 w-4 text-arena-fg-secondary"
              aria-hidden="true"
            />
            <span className="text-sm font-medium text-arena-fg">
              Home Splash
            </span>
          </div>
          <p className="text-xs text-arena-fg-muted">
            Show vault cover once per browser session.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={openSplash}
            className="arena-settings-btn border border-arena-border bg-arena-bg text-arena-fg hover:border-arena-border-strong"
          >
            Preview
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={showLandingSplash}
            aria-label="Show splash screen on home visits"
            disabled={savingSplashPref}
            onClick={async () => {
              const next = !showLandingSplash;
              setPrefError(null);
              await setShowLandingSplash(next);
              setPrefNotice(
                authenticated
                  ? next
                    ? "Home splash enabled for your account."
                    : "Home splash disabled for your account."
                  : next
                    ? "Home splash enabled in this browser."
                    : "Home splash disabled in this browser."
              );
            }}
            className="inline-flex cursor-pointer items-center gap-2.5 disabled:opacity-60"
          >
            <span
              className={cn(
                "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border p-0.5 transition-colors",
                showLandingSplash
                  ? "border-arena-fg bg-arena-fg"
                  : "border-arena-border-strong bg-arena-bg"
              )}
            >
              <motion.span
                initial={false}
                animate={{ x: showLandingSplash ? 16 : 0 }}
                transition={IOS_SPRING_SNAPPY}
                className={cn(
                  "block h-3.5 w-3.5 rounded-full shadow-sm",
                  showLandingSplash ? "bg-arena-bg" : "bg-arena-fg-muted"
                )}
              />
            </span>
            <span className="arena-mono-axis min-w-[2rem] text-xs font-medium text-arena-fg">
              {showLandingSplash ? "On" : "Off"}
            </span>
          </button>
        </div>
      </div>

      {prefNotice && (
        <p className="text-xs text-arena-open-fg">{prefNotice}</p>
      )}
      {prefError && (
        <p role="alert" className="text-xs text-arena-private-fg">
          {prefError}
        </p>
      )}
    </div>
  );
}
