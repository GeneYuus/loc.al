"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { motion } from "motion/react";
import {
  ArrowRight,
  Check,
  LayoutGrid,
  Moon,
  Palette,
  PanelTop,
  Sun,
  Sunrise,
  Sunset,
  Table2,
  User,
} from "lucide-react";
import { ArenaIcon } from "@/components/ArenaIcon";
import { useAuth } from "@/components/AuthProvider";
import { TopBar } from "@/components/TopBar";
import { useVaultOverlay } from "@/components/VaultOverlayProvider";
import { useTheme } from "@/hooks/use-theme";
import { IOS_SPRING_SNAPPY } from "@/lib/motion";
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
  UserSummary,
  UserThemePreference,
} from "@/lib/types";
import { cn } from "@/lib/utils";

type SettingsTab = "appearance" | "profile";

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
    const phases: readonly { mode: ArenaThemeMode; label: string; range: string }[] = [
      { mode: "dawn", label: "Dawn", range: "05:00" },
      { mode: "light", label: "Light", range: "09:00" },
      { mode: "dusk", label: "Dusk", range: "17:00" },
      { mode: "dark", label: "Dark", range: "21:00" },
    ];
    return (
      <div className="grid h-16 grid-cols-4 overflow-hidden rounded-[2px] border border-arena-border">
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
      <div className="grid h-16 grid-cols-2 overflow-hidden rounded-[2px] border border-arena-border">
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
      className="flex h-16 flex-col justify-between overflow-hidden rounded-[2px] border p-2.5"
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
          className="h-5 rounded-[1px] border"
        />
        <div
          style={{ backgroundColor: p.green1, borderColor: p.green2 }}
          className="h-5 rounded-[1px] border"
        />
        <div
          style={{ backgroundColor: p.red1, borderColor: p.red2 }}
          className="h-5 rounded-[1px] border"
        />
      </div>
    </div>
  );
}

export function SettingsWorkspace() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const activeTab: SettingsTab =
    searchParams.get("tab") === "profile" ? "profile" : "appearance";

  const handleTabChange = (nextTab: SettingsTab) => {
    const params = new URLSearchParams(searchParams.toString());
    if (nextTab === "appearance") {
      params.delete("tab");
    } else {
      params.set("tab", nextTab);
    }
    const query = params.toString();
    router.push(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  const {
    authenticated,
    user,
    preferences,
    applyAuthSnapshot,
  } = useAuth();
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

  // Profile form state (draft overrides fall back to user profile)
  const [fullNameDraft, setFullNameDraft] = useState<string | null>(null);
  const [avatarPathDraft, setAvatarPathDraft] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  const fullName = fullNameDraft ?? user?.fullName ?? "";
  const avatarPath = avatarPathDraft ?? user?.avatarPath ?? "";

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

    if (!authenticated) {
      setPrefNotice(
        patch.theme
          ? `Applied ${patch.theme} theme in this browser. Sign in to sync preferences across devices.`
          : "Sign in to save layout preferences to your account."
      );
      return;
    }

    setSavingPref(true);
    try {
      const res = await fetch("/api/auth/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as {
        preferences?: UserPreferencesSummary;
        error?: string;
      };
      if (!res.ok || !data.preferences) {
        setPrefError(data.error ?? "Unable to save preferences.");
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

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authenticated) return;
    setSavingProfile(true);
    setProfileError(null);
    setProfileNotice(null);

    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: fullName.trim() || null,
          avatarPath: avatarPath.trim() || null,
        }),
      });
      const data = (await res.json()) as {
        user?: UserSummary;
        error?: string;
      };
      if (!res.ok || !data.user) {
        setProfileError(data.error ?? "Unable to update profile.");
        return;
      }
      applyAuthSnapshot({ user: data.user });
      setFullNameDraft(null);
      setAvatarPathDraft(null);
      setProfileNotice("Profile updated.");
    } catch {
      setProfileError("Network error while saving profile.");
    } finally {
      setSavingProfile(false);
    }
  };

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <TopBar />

      <main className="mx-auto max-w-[1160px] space-y-8 px-4 pt-8 pb-[max(5.5rem,calc(4.25rem+env(safe-area-inset-bottom)))] sm:px-6 sm:pt-10 min-[521px]:pb-12">
        {/* Settings Header */}
        <section className="flex flex-col justify-between gap-4 border-b border-arena-border pb-6 md:flex-row md:items-end">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-arena-fg-muted">
              <ArenaIcon name="ArenaLogo" size={12} />
              <span>Settings</span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">
                Active palette: {theme}
                {themePreference === "twilight" ? " (Twilight)" : ""}
              </span>
            </div>
            <h1 className="text-balance text-2xl font-medium tracking-tight text-arena-fg md:text-3xl">
              Settings &amp; Appearance
            </h1>
            <p className="max-w-2xl text-xs leading-relaxed text-arena-fg-secondary sm:text-sm">
              Customize loc.al with Are.na&apos;s official Light, Dark, Dawn,
              Dusk, and solar Twilight themes, layout defaults, and your local
              profile.
            </p>
          </div>

          {/* Section Tabs */}
          <div
            role="tablist"
            aria-label="Settings sections"
            className="inline-flex shrink-0 items-center gap-1 self-start rounded-[3px] border border-arena-border bg-arena-surface p-1 md:self-auto"
          >
            {(
              [
                { id: "appearance", label: "Appearance" },
                { id: "profile", label: "Profile" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => handleTabChange(tab.id)}
                className={cn(
                  "cursor-pointer whitespace-nowrap rounded-[2px] px-3 py-1.5 text-xs font-medium transition-colors",
                  activeTab === tab.id
                    ? "border border-arena-border bg-arena-bg text-arena-fg"
                    : "border border-transparent text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </section>

        {/* TAB 1: APPEARANCE (1:1 ARE.NA THEMES + TWILIGHT) */}
        {activeTab === "appearance" && (
          <div className="space-y-10">
            <section className="space-y-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-base font-medium text-arena-fg">Theme</h2>
                  <p className="mt-1 text-xs text-arena-fg-muted">
                    Exact color tokens from{" "}
                    <span className="arena-mono-axis">@aredotna/tokens</span>.
                    Twilight automatically shifts through Dawn (05:00), Light
                    (09:00), Dusk (17:00), and Dark (21:00) using your local
                    clock.
                  </p>
                </div>
                <Link
                  href="/tokens"
                  className="inline-flex shrink-0 items-center gap-1 text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                >
                  <span>Inspect token specimen</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {ARENA_THEME_METADATA.map((item) => {
                  const selected = themePreference === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={savingPref}
                      onClick={() => void persistPreferences({ theme: item.id })}
                      aria-pressed={selected}
                      className={cn(
                        "group flex min-w-0 cursor-pointer flex-col gap-3 rounded-[3px] border p-4 text-left transition-colors",
                        selected
                          ? "border-arena-fg bg-arena-surface"
                          : "border-arena-border bg-arena-bg hover:border-arena-border-strong hover:bg-arena-surface/60"
                      )}
                    >
                      <ThemeSwatchPreview
                        themeId={item.id}
                        activeTwilightMode={activeTwilightMode}
                      />

                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-sm font-medium text-arena-fg">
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
                        <p className="arena-wrap-anywhere text-xs leading-relaxed text-arena-fg-muted">
                          {item.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              {prefNotice && (
                <p className="text-xs text-arena-open-fg">{prefNotice}</p>
              )}
              {prefError && (
                <p role="alert" className="text-xs text-arena-private-fg">
                  {prefError}
                </p>
              )}
            </section>

            {/* Layout Preferences */}
            <section className="grid gap-6 border-t border-arena-border pt-8 md:grid-cols-2">
              <div className="flex flex-col justify-between gap-3">
                <div>
                  <h2 className="text-sm font-medium text-arena-fg">
                    Default Channel View
                  </h2>
                  <p className="mt-1 text-xs text-arena-fg-muted">
                    Choose whether channels open in the 1:1 block grid or
                    sortable table view by default.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {(
                    [
                      {
                        id: "grid",
                        label: "Grid",
                        icon: LayoutGrid,
                      },
                      {
                        id: "table",
                        label: "Table",
                        icon: Table2,
                      },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = preferences.defaultChannelView === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={savingPref}
                        onClick={() =>
                          void persistPreferences({
                            defaultChannelView:
                              opt.id as DefaultChannelViewPreference,
                          })
                        }
                        className={cn(
                          "inline-flex cursor-pointer items-center justify-center gap-2 rounded-[3px] border px-3 py-2.5 text-xs font-medium transition-colors",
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

              <div className="flex flex-col justify-between gap-3">
                <div>
                  <h2 className="text-sm font-medium text-arena-fg">
                    Grid Density
                  </h2>
                  <p className="mt-1 text-xs text-arena-fg-muted">
                    Adjust spacing and tile density across channel and profile
                    grids.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {(
                    [
                      { id: "comfortable", label: "Comfortable" },
                      { id: "compact", label: "Compact" },
                    ] as const
                  ).map((opt) => {
                    const active = preferences.gridDensity === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={savingPref}
                        onClick={() =>
                          void persistPreferences({
                            gridDensity: opt.id as GridDensityPreference,
                          })
                        }
                        className={cn(
                          "inline-flex cursor-pointer items-center justify-center rounded-[3px] border px-3 py-2.5 text-xs font-medium transition-colors",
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
            </section>

            {/* Home Splash Screen Preference */}
            <section className="flex flex-col gap-4 rounded-[3px] border border-arena-border bg-arena-surface p-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <PanelTop
                    className="h-4 w-4 text-arena-fg-secondary"
                    aria-hidden="true"
                  />
                  <h2 className="text-sm font-medium text-arena-fg">
                    Home Splash Screen
                  </h2>
                </div>
                <p className="text-xs leading-relaxed text-arena-fg-muted">
                  Show the Liquid Glass vault overview (Pruned Files, Sync Bridge,
                  and Offline View) once per browser session when you visit the
                  home page. You can always open it manually from your profile
                  menu or Offline View.
                </p>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={openSplash}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
                >
                  <span>Preview</span>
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
                          ? "Home splash screen enabled for your account."
                          : "Home splash screen disabled for your account."
                        : next
                          ? "Home splash screen enabled in this browser."
                          : "Home splash screen disabled in this browser."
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
                        showLandingSplash
                          ? "bg-arena-bg"
                          : "bg-arena-fg-muted"
                      )}
                    />
                  </span>
                  <span className="arena-mono-axis min-w-[2.25rem] text-xs font-medium text-arena-fg">
                    {showLandingSplash ? "On" : "Off"}
                  </span>
                </button>
              </div>
            </section>
          </div>
        )}

        {/* TAB 2: PROFILE */}
        {activeTab === "profile" && (
          <section className="max-w-xl space-y-6">
            {!authenticated || !user ? (
              <div className="rounded-[3px] border border-arena-border bg-arena-surface p-6 space-y-3">
                <h2 className="text-sm font-medium text-arena-fg">
                  Sign in to edit your profile
                </h2>
                <p className="text-xs leading-relaxed text-arena-fg-secondary">
                  Guest visitors can browse public channels and switch local
                  themes anytime. Sign in or complete setup to customize your
                  local profile and sync settings.
                </p>
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <Link
                    href="/login"
                    className="inline-flex items-center rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
                  >
                    Sign in
                  </Link>
                  <Link
                    href="/setup"
                    className="inline-flex items-center rounded-[3px] border border-arena-border bg-arena-bg px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
                  >
                    Account Setup
                  </Link>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSaveProfile}
                className="space-y-5 rounded-[3px] border border-arena-border bg-arena-surface p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-arena-border pb-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-arena-fg">
                      {user.fullName || `@${user.username}`}
                    </p>
                    <p className="arena-mono-axis text-xs text-arena-fg-muted">
                      @{user.username}
                      {user.role === "admin" ? " · admin" : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <Link
                      href={`/${encodeURIComponent(user.username)}`}
                      className="text-arena-fg-secondary hover:text-arena-fg hover:underline"
                    >
                      Profile
                    </Link>
                    <Link
                      href={`/${encodeURIComponent(user.username)}/following`}
                      className="text-arena-fg-secondary hover:text-arena-fg hover:underline"
                    >
                      Following
                    </Link>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="settings-full-name"
                    className="block text-xs font-medium text-arena-fg-secondary"
                  >
                    Display Name
                  </label>
                  <input
                    id="settings-full-name"
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullNameDraft(e.target.value)}
                    placeholder="Your display name"
                    className="w-full rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg focus:border-arena-focus focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="settings-avatar-url"
                    className="block text-xs font-medium text-arena-fg-secondary"
                  >
                    Avatar URL (optional)
                  </label>
                  <input
                    id="settings-avatar-url"
                    type="url"
                    value={avatarPath}
                    onChange={(e) => setAvatarPathDraft(e.target.value)}
                    placeholder="https://..."
                    className="w-full rounded-[3px] border border-arena-border bg-arena-bg px-3 py-2 text-sm text-arena-fg focus:border-arena-focus focus:outline-none"
                  />
                </div>

                {profileNotice && (
                  <p className="text-xs text-arena-open-fg">{profileNotice}</p>
                )}
                {profileError && (
                  <p role="alert" className="text-xs text-arena-private-fg">
                    {profileError}
                  </p>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg disabled:opacity-50"
                  >
                    <User className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{savingProfile ? "Saving..." : "Save Profile"}</span>
                  </button>
                </div>
              </form>
            )}
          </section>
        )}

      </main>
    </div>
  );
}
