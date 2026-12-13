"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  isDarkArenaPalette,
  isValidArenaThemePreference,
  resolveArenaThemeMode,
  type ArenaThemeMode,
} from "@/lib/tokens";
import type { UserThemePreference } from "@/lib/types";

const THEME_STORAGE_KEY = "loc-al-theme";
const LEGACY_THEME_STORAGE_KEY = "localna-theme";
const THEME_CHANGE_EVENT = "loc-al-theme-change";

function readPreference(): UserThemePreference {
  if (typeof window === "undefined") {
    return "system";
  }
  const saved =
    window.localStorage.getItem(THEME_STORAGE_KEY) ??
    window.localStorage.getItem(LEGACY_THEME_STORAGE_KEY);
  if (isValidArenaThemePreference(saved)) {
    return saved;
  }
  return "system";
}

function readClientTheme(): ArenaThemeMode {
  if (typeof window === "undefined") {
    return "light";
  }
  const pref = readPreference();
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  return resolveArenaThemeMode(pref, { prefersDark });
}

function subscribeTheme(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => undefined;
  }
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  window.addEventListener("storage", onStoreChange);
  window.addEventListener(THEME_CHANGE_EVENT, onStoreChange);
  media.addEventListener("change", onStoreChange);
  return () => {
    window.removeEventListener("storage", onStoreChange);
    window.removeEventListener(THEME_CHANGE_EVENT, onStoreChange);
    media.removeEventListener("change", onStoreChange);
  };
}

export function applyDocumentTheme(resolved: ArenaThemeMode) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.classList.toggle("dark", isDarkArenaPalette(resolved));
}

export function applyThemePreference(next: UserThemePreference) {
  if (typeof window === "undefined") return;
  const normalized: UserThemePreference = isValidArenaThemePreference(next)
    ? next
    : "system";
  window.localStorage.setItem(THEME_STORAGE_KEY, normalized);
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyDocumentTheme(resolveArenaThemeMode(normalized, { prefersDark }));
  window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

export function useTheme() {
  const themePreference = useSyncExternalStore<UserThemePreference>(
    subscribeTheme,
    readPreference,
    () => "system"
  );

  const baseResolvedTheme = useSyncExternalStore<ArenaThemeMode>(
    subscribeTheme,
    readClientTheme,
    () => "light"
  );

  // Re-evaluate solar Twilight schedule every minute so Dawn/Light/Dusk/Dark shifts seamlessly
  const [twilightTick, setTwilightTick] = useState(0);

  useEffect(() => {
    if (themePreference !== "twilight") return;
    const timer = window.setInterval(() => {
      setTwilightTick((t) => t + 1);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [themePreference]);

  const theme: ArenaThemeMode =
    themePreference === "twilight"
      ? resolveArenaThemeMode("twilight", {
          now: twilightTick >= 0 ? new Date() : undefined,
        })
      : baseResolvedTheme;

  useEffect(() => {
    applyDocumentTheme(theme);
  }, [theme]);

  const setTheme = (next: UserThemePreference) => {
    applyThemePreference(next);
  };

  const toggleTheme = () => {
    // Quick toggle cycles cleanly between Light, Dawn, Dusk, Dark, and Twilight
    const cycle: readonly UserThemePreference[] = [
      "light",
      "dawn",
      "dusk",
      "dark",
      "twilight",
    ];
    const currentIdx = cycle.indexOf(themePreference);
    const nextPref =
      currentIdx >= 0
        ? cycle[(currentIdx + 1) % cycle.length]
        : isDarkArenaPalette(theme)
          ? "light"
          : "dark";
    setTheme(nextPref);
  };

  return {
    theme,
    themePreference,
    isDark: isDarkArenaPalette(theme),
    setTheme,
    toggleTheme,
  };
}
