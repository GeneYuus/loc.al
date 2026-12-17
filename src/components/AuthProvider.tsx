"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { GuestAuthPromptModal } from "@/components/GuestAuthPromptModal";
import { applyThemePreference } from "@/hooks/use-theme";
import { invalidateRouteCache, safeReadJson } from "@/lib/route-cache";
import type {
  ArenaConnectionSummary,
  AuthMeResponse,
  GridDensityPreference,
  UserPreferencesSummary,
  UserSummary,
} from "@/lib/types";

const DENSITY_STORAGE_KEY = "loc-al-density";

function isGridDensity(value: unknown): value is GridDensityPreference {
  return value === "compact" || value === "comfortable" || value === "spacious";
}

function readStoredDensity(): GridDensityPreference | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(DENSITY_STORAGE_KEY);
    return isGridDensity(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function applyDensityPreference(
  density: GridDensityPreference,
  persistLocal = true
): void {
  const safeDensity: GridDensityPreference = isGridDensity(density)
    ? density
    : "comfortable";
  if (typeof document !== "undefined") {
    document.documentElement.dataset.density = safeDensity;
  }
  if (persistLocal && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, safeDensity);
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }
}

const DEFAULT_PREFERENCES: UserPreferencesSummary = {
  theme: "system",
  defaultChannelView: "grid",
  gridDensity: "comfortable",
  showLandingSplash: true,
  autoPruneEnabled: false,
  onlineBlockCap: 200,
  pruneHighWater: 185,
  pruneLowWater: 160,
  syncIntervalMinutes: 15,
  pruneIntervalMinutes: 15,
  autoSyncNewChannels: false,
  discoveryHalfLifeDays: 14,
  discoveryCacheMaxGb: 10,
  minifluxEnabled: false,
};

const DEFAULT_CAPABILITIES: AuthMeResponse["capabilities"] = {
  registrationOpen: true,
  hasRegisteredUsers: false,
  arenaOAuthConfigured: false,
  serverArenaTokenConfigured: false,
};

export interface AuthContextValue {
  loading: boolean;
  authenticated: boolean;
  user: UserSummary | null;
  preferences: UserPreferencesSummary;
  arenaConnection: ArenaConnectionSummary | null;
  capabilities: AuthMeResponse["capabilities"];
  dbUnavailable: boolean;
  refreshAuth: () => Promise<AuthMeResponse | null>;
  applyAuthSnapshot: (snapshot: Partial<AuthMeResponse>) => void;
  signOut: () => Promise<void>;
  promptSignIn: (actionLabel?: string) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [user, setUser] = useState<UserSummary | null>(null);
  const [preferences, setPreferences] =
    useState<UserPreferencesSummary>(DEFAULT_PREFERENCES);
  const [arenaConnection, setArenaConnection] =
    useState<ArenaConnectionSummary | null>(null);
  const [capabilities, setCapabilities] =
    useState<AuthMeResponse["capabilities"]>(DEFAULT_CAPABILITIES);
  const [dbUnavailable, setDbUnavailable] = useState(false);

  const [promptState, setPromptState] = useState<{
    open: boolean;
    actionLabel: string;
  }>({ open: false, actionLabel: "make changes" });

  // Track last committed auth identity so login / register / account switch clear routeCache
  const authIdentityRef = useRef<{
    initialized: boolean;
    authenticated: boolean;
    userId: string | null;
  }>({
    initialized: false,
    authenticated: false,
    userId: null,
  });

  const applyAuthSnapshot = useCallback((snapshot: Partial<AuthMeResponse>) => {
    const prev = authIdentityRef.current;
    const nextAuth =
      snapshot.authenticated !== undefined
        ? snapshot.authenticated
        : prev.authenticated;
    const nextUserId =
      snapshot.user !== undefined ? (snapshot.user?.id ?? null) : prev.userId;

    if (
      prev.initialized &&
      (nextAuth !== prev.authenticated || nextUserId !== prev.userId)
    ) {
      invalidateRouteCache();
    }
    authIdentityRef.current = {
      initialized: true,
      authenticated: nextAuth,
      userId: nextUserId,
    };

    if (snapshot.authenticated !== undefined) {
      setAuthenticated(snapshot.authenticated);
    }
    if (snapshot.user !== undefined) {
      setUser(snapshot.user);
    }
    if (snapshot.preferences !== undefined) {
      const guestStoredDensity =
        !nextAuth && snapshot.authenticated !== undefined
          ? readStoredDensity()
          : null;
      const nextDensity = isGridDensity(
        guestStoredDensity ?? snapshot.preferences.gridDensity
      )
        ? (guestStoredDensity ?? snapshot.preferences.gridDensity)
        : "comfortable";
      const resolvedPreferences: UserPreferencesSummary = {
        ...snapshot.preferences,
        gridDensity: nextDensity,
      };
      setPreferences(resolvedPreferences);
      applyDensityPreference(resolvedPreferences.gridDensity, true);
      if (snapshot.authenticated) {
        applyThemePreference(resolvedPreferences.theme);
      }
    }
    if (snapshot.arenaConnection !== undefined) {
      setArenaConnection(snapshot.arenaConnection);
    }
    if (snapshot.capabilities !== undefined) {
      setCapabilities(snapshot.capabilities);
    }
  }, []);

  const refreshAuth = useCallback(async (): Promise<AuthMeResponse | null> => {
    try {
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      const data = await safeReadJson<
        AuthMeResponse & { dbUnavailable?: boolean }
      >(res);
      setDbUnavailable(Boolean(res.status === 503 || data.dbUnavailable));
      const normalized: AuthMeResponse = {
        authenticated: Boolean(data.authenticated),
        user: data.user ?? null,
        preferences: data.preferences ?? DEFAULT_PREFERENCES,
        arenaConnection: data.arenaConnection ?? null,
        capabilities: data.capabilities ?? DEFAULT_CAPABILITIES,
      };
      applyAuthSnapshot(normalized);
      return normalized;
    } catch {
      setAuthenticated(false);
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [applyAuthSnapshot]);

  useEffect(() => {
    let cancelled = false;

    async function loadInitialAuth() {
      try {
        const res = await fetch("/api/auth/me", { cache: "no-store" });
        const data = await safeReadJson<
          AuthMeResponse & { dbUnavailable?: boolean }
        >(res);
        if (cancelled) return;
        setDbUnavailable(Boolean(res.status === 503 || data.dbUnavailable));
        applyAuthSnapshot({
          authenticated: Boolean(data.authenticated),
          user: data.user ?? null,
          preferences: data.preferences ?? DEFAULT_PREFERENCES,
          arenaConnection: data.arenaConnection ?? null,
          capabilities: data.capabilities ?? DEFAULT_CAPABILITIES,
        });
      } catch {
        if (cancelled) return;
        setAuthenticated(false);
        setUser(null);
        const fallbackDensity = readStoredDensity();
        if (fallbackDensity) {
          setPreferences((prev) =>
            prev.gridDensity === fallbackDensity
              ? prev
              : { ...prev, gridDensity: fallbackDensity }
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    applyDensityPreference(readStoredDensity() ?? "comfortable", false);

    void loadInitialAuth();
    return () => {
      cancelled = true;
    };
  }, [applyAuthSnapshot]);

  const signOut = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Ignore network errors and still clear local state
    }
    invalidateRouteCache();
    authIdentityRef.current = {
      initialized: true,
      authenticated: false,
      userId: null,
    };
    setAuthenticated(false);
    setUser(null);
    setArenaConnection(null);
    const guestDensity = readStoredDensity() ?? DEFAULT_PREFERENCES.gridDensity;
    setPreferences({ ...DEFAULT_PREFERENCES, gridDensity: guestDensity });
    applyDensityPreference(guestDensity, false);
    void refreshAuth();
  }, [refreshAuth]);

  const promptSignIn = useCallback((actionLabel = "make changes") => {
    setPromptState({ open: true, actionLabel });
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      loading,
      authenticated,
      user,
      preferences,
      arenaConnection,
      capabilities,
      dbUnavailable,
      refreshAuth,
      applyAuthSnapshot,
      signOut,
      promptSignIn,
    }),
    [
      loading,
      authenticated,
      user,
      preferences,
      arenaConnection,
      capabilities,
      dbUnavailable,
      refreshAuth,
      applyAuthSnapshot,
      signOut,
      promptSignIn,
    ]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      <GuestAuthPromptModal
        open={promptState.open}
        actionLabel={promptState.actionLabel}
        onClose={() => setPromptState((prev) => ({ ...prev, open: false }))}
      />
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within AuthProvider.");
  }
  return ctx;
}
