"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { GuestAuthPromptModal } from "@/components/GuestAuthPromptModal";
import { applyThemePreference } from "@/hooks/use-theme";
import type {
  ArenaConnectionSummary,
  AuthMeResponse,
  UserPreferencesSummary,
  UserSummary,
} from "@/lib/types";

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

  const applyAuthSnapshot = useCallback((snapshot: Partial<AuthMeResponse>) => {
    if (snapshot.authenticated !== undefined) {
      setAuthenticated(snapshot.authenticated);
    }
    if (snapshot.user !== undefined) {
      setUser(snapshot.user);
    }
    if (snapshot.preferences !== undefined) {
      setPreferences(snapshot.preferences);
      if (snapshot.authenticated) {
        applyThemePreference(snapshot.preferences.theme);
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
      const data = (await res.json()) as AuthMeResponse & {
        dbUnavailable?: boolean;
      };
      setDbUnavailable(Boolean(res.status === 503 || data.dbUnavailable));
      applyAuthSnapshot({
        authenticated: Boolean(data.authenticated),
        user: data.user ?? null,
        preferences: data.preferences ?? DEFAULT_PREFERENCES,
        arenaConnection: data.arenaConnection ?? null,
        capabilities: data.capabilities ?? DEFAULT_CAPABILITIES,
      });
      return data;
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
        const data = (await res.json()) as AuthMeResponse & {
          dbUnavailable?: boolean;
        };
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
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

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
    setAuthenticated(false);
    setUser(null);
    setArenaConnection(null);
    setPreferences(DEFAULT_PREFERENCES);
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
