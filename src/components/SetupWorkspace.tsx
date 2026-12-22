"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { applyThemePreference } from "@/hooks/use-theme";
import type {
  ArenaConnectionSummary,
  AuthMeResponse,
  DefaultChannelViewPreference,
  GridDensityPreference,
  UserPreferencesSummary,
  UserThemePreference,
} from "@/lib/types";
import { cn } from "@/lib/utils";

type SetupStep = "arena" | "preferences";

function parseStepParam(raw: string | null): SetupStep {
  if (raw === "3" || raw === "preferences") return "preferences";
  return "arena";
}

export function SetupWorkspace() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    loading: authLoading,
    authenticated,
    user,
    preferences,
    arenaConnection,
    capabilities,
    dbUnavailable,
    refreshAuth,
    applyAuthSnapshot,
    signOut,
  } = useAuth();

  const [step, setStep] = useState<SetupStep>(() =>
    parseStepParam(searchParams.get("step"))
  );

  // Step 1: Are.na connection / token sign-in state
  const [patInput, setPatInput] = useState("");
  const [showPat, setShowPat] = useState(false);
  const [patBusy, setPatBusy] = useState(false);
  const [readOnlyPrompt, setReadOnlyPrompt] = useState<string | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [disconnectBusy, setDisconnectBusy] = useState(false);
  const [arenaError, setArenaError] = useState<string | null>(() =>
    searchParams.get("arena_error")
  );
  const [arenaWarning, setArenaWarning] = useState<string | null>(null);
  const [arenaSuccess, setArenaSuccess] = useState<string | null>(() =>
    searchParams.get("arena") === "connected"
      ? "Are.na account connected via OAuth 2.0."
      : null
  );
  const oauthPopupRef = useRef<Window | null>(null);
  const oauthPollRef = useRef<number | null>(null);

  // Step 2: Preferences state (derived from loaded preferences + local user draft overrides)
  const [prefDraft, setPrefDraft] = useState<{
    theme?: UserThemePreference;
    defaultChannelView?: DefaultChannelViewPreference;
    gridDensity?: GridDensityPreference;
    autoPruneEnabled?: boolean;
    onlineBlockCap?: number;
    pruneHighWater?: number;
    pruneLowWater?: number;
  }>({});
  const themePref = prefDraft.theme ?? preferences.theme;
  const viewPref =
    prefDraft.defaultChannelView ?? preferences.defaultChannelView;
  const densityPref = prefDraft.gridDensity ?? preferences.gridDensity;
  const autoPrune = prefDraft.autoPruneEnabled ?? preferences.autoPruneEnabled;
  const onlineCap = prefDraft.onlineBlockCap ?? preferences.onlineBlockCap;
  const highWater = prefDraft.pruneHighWater ?? preferences.pruneHighWater;
  const lowWater = prefDraft.pruneLowWater ?? preferences.pruneLowWater;

  const setThemePref = (theme: UserThemePreference) =>
    setPrefDraft((prev) => ({ ...prev, theme }));
  const setViewPref = (defaultChannelView: DefaultChannelViewPreference) =>
    setPrefDraft((prev) => ({ ...prev, defaultChannelView }));
  const setDensityPref = (gridDensity: GridDensityPreference) =>
    setPrefDraft((prev) => ({ ...prev, gridDensity }));
  const setAutoPrune = (autoPruneEnabled: boolean) =>
    setPrefDraft((prev) => ({ ...prev, autoPruneEnabled }));
  const setOnlineCap = (onlineBlockCap: number) =>
    setPrefDraft((prev) => ({ ...prev, onlineBlockCap }));
  const setHighWater = (pruneHighWater: number) =>
    setPrefDraft((prev) => ({ ...prev, pruneHighWater }));
  const setLowWater = (pruneLowWater: number) =>
    setPrefDraft((prev) => ({ ...prev, pruneLowWater }));

  const [prefBusy, setPrefBusy] = useState(false);
  const [prefError, setPrefError] = useState<string | null>(null);
  const [prefSaved, setPrefSaved] = useState(false);

  const stopOAuthPolling = () => {
    if (oauthPollRef.current !== null) {
      window.clearInterval(oauthPollRef.current);
      oauthPollRef.current = null;
    }
  };

  // Listen for Are.na OAuth popup postMessage strictly on same origin
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) {
        return;
      }
      if (oauthPopupRef.current && event.source !== oauthPopupRef.current) {
        return;
      }
      const data = event.data as
        | {
            type?: string;
            connection?: ArenaConnectionSummary;
            signedIn?: boolean;
            error?: string;
          }
        | undefined;
      if (!data || typeof data !== "object") return;

      if (data.type === "ARENA_OAUTH_SUCCESS") {
        stopOAuthPolling();
        oauthPopupRef.current = null;
        setOauthBusy(false);
        setArenaError(null);
        setArenaSuccess(
          data.signedIn
            ? "Signed in and connected to Are.na via OAuth 2.0."
            : "Are.na account connected via OAuth 2.0."
        );
        if (data.connection) {
          applyAuthSnapshot({
            ...(data.signedIn ? { authenticated: true } : {}),
            arenaConnection: data.connection,
          });
          if (data.connection.scope === "read") {
            setArenaWarning(
              "Connected with read-only scope. Reconnect with write scope to push blocks to Are.na."
            );
          } else {
            setArenaWarning(null);
          }
        }
        void refreshAuth();
      } else if (data.type === "ARENA_OAUTH_ERROR") {
        stopOAuthPolling();
        oauthPopupRef.current = null;
        setOauthBusy(false);
        setArenaError(data.error || "Are.na authorization failed.");
      }
    };

    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
      stopOAuthPolling();
    };
  }, [applyAuthSnapshot, refreshAuth]);

  const handleStartOAuthPopup = async () => {
    setArenaError(null);
    setArenaSuccess(null);
    setOauthBusy(true);

    try {
      const res = await fetch("/api/auth/arena/start?mode=popup", {
        cache: "no-store",
        credentials: "include",
      });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        setOauthBusy(false);
        setArenaError(
          data.error || "Unable to initiate Are.na OAuth authorization."
        );
        return;
      }

      const popup = window.open(
        data.url,
        "loc-al-arena-oauth",
        "width=580,height=720,menubar=no,toolbar=no,status=no"
      );

      if (!popup) {
        setOauthBusy(false);
        setArenaError(
          "Popup was blocked by your browser. Allow popups for this site or paste a Personal Access Token below."
        );
        return;
      }

      oauthPopupRef.current = popup;
      stopOAuthPolling();
      oauthPollRef.current = window.setInterval(() => {
        if (!oauthPopupRef.current || oauthPopupRef.current.closed) {
          stopOAuthPolling();
          oauthPopupRef.current = null;
          setOauthBusy(false);
          void refreshAuth();
        }
      }, 600);
    } catch {
      setOauthBusy(false);
      setArenaError("Network error starting Are.na OAuth.");
    }
  };

  const submitArenaToken = async (allowReadOnly: boolean) => {
    const trimmed = patInput.trim();
    if (!trimmed) return;

    setArenaError(null);
    setArenaWarning(null);
    setArenaSuccess(null);
    if (!allowReadOnly) {
      setReadOnlyPrompt(null);
    }
    setPatBusy(true);

    try {
      // Unauthenticated users bootstrap/sign in directly via token-login;
      // authenticated users update their connected credential via /pat.
      const endpoint = authenticated
        ? "/api/auth/arena/pat"
        : "/api/auth/arena/token-login";

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          authenticated
            ? { token: trimmed }
            : { token: trimmed, allowReadOnly }
        ),
      });

      const data = (await res.json()) as Partial<AuthMeResponse> & {
        arenaConnection?: ArenaConnectionSummary;
        warning?: string | null;
        error?: string;
        code?: string;
      };

      if (!res.ok || !data.arenaConnection) {
        if (data.code === "READ_ONLY_TOKEN") {
          setReadOnlyPrompt(
            data.error ||
              "This token only has read access. Create a Read & Write Personal Access Token on Are.na for full two-way sync."
          );
          return;
        }
        setArenaError(data.error || "Could not verify Personal Access Token.");
        return;
      }

      setReadOnlyPrompt(null);
      if (authenticated) {
        applyAuthSnapshot({ arenaConnection: data.arenaConnection });
      } else {
        applyAuthSnapshot({
          authenticated: true,
          user: data.user ?? null,
          preferences: data.preferences,
          arenaConnection: data.arenaConnection,
          capabilities: data.capabilities,
        });
      }

      setPatInput("");
      setArenaWarning(data.warning ?? null);
      setArenaSuccess(
        `Connected @${data.arenaConnection.arenaUsername ?? "arena"} — syncing recent channels and feed...`
      );

      // Immediately pull recent channels and feed so the workspace populates right away
      try {
        const syncRes = await fetch("/api/sync/trigger", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ direction: "pull" }),
        });
        const syncData = (await syncRes.json().catch(() => null)) as {
          notice?: string;
          run?: { channelsSynced?: number; blocksPulled?: number } | null;
        } | null;
        if (syncRes.ok) {
          setArenaSuccess(
            syncData?.notice ??
              (syncData?.run
                ? `Connected @${data.arenaConnection.arenaUsername ?? "arena"} · synced ${syncData.run.channelsSynced ?? 0} channels (${syncData.run.blocksPulled ?? 0} blocks).`
                : `Connected @${data.arenaConnection.arenaUsername ?? "arena"} and queued initial sync.`)
          );
          await refreshAuth();
        }
      } catch {
        // Keep connected confirmation if initial background pull fails
      }
    } catch {
      setArenaError("Network error verifying Personal Access Token.");
    } finally {
      setPatBusy(false);
    }
  };

  const handlePatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitArenaToken(false);
  };

  const handleDisconnectArena = async () => {
    setDisconnectBusy(true);
    setArenaError(null);
    setArenaWarning(null);
    setArenaSuccess(null);

    try {
      const res = await fetch("/api/auth/arena", { method: "DELETE" });
      if (res.ok) {
        applyAuthSnapshot({ arenaConnection: null });
        setArenaSuccess("Are.na account disconnected.");
      } else {
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        setArenaError(data?.error || "Unable to disconnect Are.na account.");
      }
    } catch {
      setArenaError("Network error disconnecting Are.na account.");
    } finally {
      setDisconnectBusy(false);
    }
  };

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setPrefError(null);
    setPrefSaved(false);

    if (highWater > onlineCap) {
      setPrefError("Prune high-water mark cannot exceed the online block cap.");
      return;
    }
    if (lowWater >= highWater) {
      setPrefError("Prune low-water mark must be lower than high-water mark.");
      return;
    }

    // Always apply theme preference immediately in the browser
    applyThemePreference(themePref);

    if (!authenticated) {
      setPrefSaved(true);
      router.push("/");
      return;
    }

    setPrefBusy(true);
    try {
      const res = await fetch("/api/auth/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          theme: themePref,
          defaultChannelView: viewPref,
          gridDensity: densityPref,
          autoPruneEnabled: autoPrune,
          onlineBlockCap: onlineCap,
          pruneHighWater: highWater,
          pruneLowWater: lowWater,
        }),
      });

      const data = (await res.json()) as {
        preferences?: UserPreferencesSummary;
        error?: string;
      };

      if (!res.ok) {
        setPrefError(data.error || "Could not save preferences.");
        return;
      }

      if (data.preferences) {
        applyAuthSnapshot({ preferences: data.preferences });
      }
      setPrefSaved(true);
      router.push("/");
    } catch {
      setPrefError("Network error saving preferences.");
    } finally {
      setPrefBusy(false);
    }
  };

  const stepTabs: Array<{ id: SetupStep; code: string; label: string }> = [
    { id: "arena", code: "01", label: "Are.na" },
    { id: "preferences", code: "02", label: "Preferences" },
  ];

  const callbackUriHint =
    capabilities.oauthRedirectUri || "http://localhost:3080/api/auth/arena/callback";

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="mx-auto max-w-2xl px-6 pt-12 pb-[max(5.5rem,calc(4.25rem+env(safe-area-inset-bottom)))] min-[521px]:pb-12">
        <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-arena-border pb-6">
          <div>
            <p className="arena-mono-axis text-[11px] uppercase tracking-wider text-arena-fg-subtle">
              Setup
            </p>
            <h1 className="mt-1 text-2xl font-medium tracking-tight text-arena-fg">
              Connect Are.na &amp; Workspace
            </h1>
          </div>
          <Link
            href="/"
            className="text-xs font-medium text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            Continue browsing as guest
          </Link>
        </div>

        {dbUnavailable && (
          <div
            role="alert"
            className="mt-6 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg"
          >
            PostgreSQL 17 is currently offline. Are.na credential storage and
            saved preferences require a running database connection.
          </div>
        )}

        {/* Step Navigation Bar */}
        <nav
          aria-label="Setup steps"
          className="mt-8 grid grid-cols-2 border border-arena-border bg-arena-surface"
        >
          {stepTabs.map((tab, idx) => {
            const active = step === tab.id;
            const completed =
              tab.id === "arena" &&
              Boolean(authenticated && arenaConnection?.connected);
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStep(tab.id)}
                className={cn(
                  "flex cursor-pointer items-center justify-between px-4 py-3 text-left text-xs transition-colors",
                  idx > 0 && "border-l border-arena-border",
                  active
                    ? "bg-arena-bg font-medium text-arena-fg"
                    : "text-arena-fg-muted hover:bg-arena-bg/60 hover:text-arena-fg"
                )}
              >
                <span className="flex items-center gap-2">
                  <span className="arena-mono-axis text-[11px] text-arena-fg-subtle">
                    {tab.code}
                  </span>
                  <span>{tab.label}</span>
                </span>
                {completed && (
                  <Check
                    className="h-3.5 w-3.5 text-arena-open-fg"
                    aria-label="Completed"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* STEP 1: CONNECT ARE.NA (DIRECT TOKEN OR OAUTH SIGN-IN) */}
        {step === "arena" && (
          <section className="mt-8 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-6 sm:p-8">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <KeyRound
                  className="mt-0.5 h-4 w-4 shrink-0 text-arena-fg-muted"
                  aria-hidden="true"
                />
                <div>
                  <h2 className="text-base font-medium text-arena-fg">
                    Connect Are.na
                  </h2>
                  <p className="mt-0.5 text-xs text-arena-fg-muted">
                    Syncs your @username, avatar, bio, and channels automatically ·
                    AES-256-GCM encrypted
                  </p>
                </div>
              </div>

              {authenticated && user && (
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign out</span>
                </button>
              )}
            </div>

            {authLoading ? (
              <p className="mt-6 text-xs text-arena-fg-muted">
                Checking session...
              </p>
            ) : (
              <div className="mt-6 space-y-6">
                {/* Connected Account Summary */}
                {arenaConnection?.connected && (
                  <div className="rounded-[var(--arena-radius-1)] border border-arena-open-border bg-arena-open-bg/60 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <ShieldCheck
                          className="mt-0.5 h-4 w-4 shrink-0 text-arena-open-fg"
                          aria-hidden="true"
                        />
                        <div>
                          <p className="text-sm font-medium text-arena-fg">
                            Connected to Are.na as @
                            {arenaConnection.arenaUsername ||
                              user?.username ||
                              "account"}
                          </p>
                          <p className="arena-mono-axis mt-1 text-[11px] text-arena-fg-secondary">
                            Method:{" "}
                            {arenaConnection.authMethod === "oauth2"
                              ? "OAuth 2.0 PKCE"
                              : "Personal Access Token"}{" "}
                            · Scope: {arenaConnection.scope} · Tier:{" "}
                            {arenaConnection.arenaTier ?? "free"}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href="/settings#autopilot"
                          className="rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-3 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90"
                        >
                          Sync Settings
                        </Link>
                        <button
                          type="button"
                          disabled={disconnectBusy}
                          onClick={() => void handleDisconnectArena()}
                          className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary hover:border-arena-private-border hover:text-arena-private-fg disabled:opacity-50"
                        >
                          {disconnectBusy ? "Disconnecting..." : "Disconnect"}
                        </button>
                      </div>
                    </div>

                    {arenaConnection.scope === "read" && (
                      <div className="mt-3 flex items-start gap-2 border-t border-arena-open-border pt-3 text-xs text-arena-fg-secondary">
                        <AlertTriangle
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-arena-private-fg"
                          aria-hidden="true"
                        />
                        <span>
                          Read-only scope detected. Mirroring and private
                          channel reading work, but pushing blocks back to
                          Are.na requires a Read &amp; Write token.
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {arenaSuccess && (
                  <p className="rounded-[var(--arena-radius-1)] border border-arena-open-border bg-arena-open-bg px-3.5 py-2.5 text-xs text-arena-open-fg">
                    {arenaSuccess}
                  </p>
                )}

                {arenaWarning && (
                  <p className="rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-surface px-3.5 py-2.5 text-xs text-arena-fg-secondary">
                    {arenaWarning}
                  </p>
                )}

                {readOnlyPrompt && (
                  <div
                    role="alert"
                    className="space-y-3 rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-surface p-3.5 text-xs text-arena-fg-secondary"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-arena-private-fg"
                        aria-hidden="true"
                      />
                      <p className="leading-relaxed">{readOnlyPrompt}</p>
                    </div>
                    <button
                      type="button"
                      disabled={patBusy || dbUnavailable}
                      onClick={() => void submitArenaToken(true)}
                      className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-fg disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Continue read-only anyway
                    </button>
                  </div>
                )}

                {arenaError && (
                  <p
                    role="alert"
                    className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                  >
                    {arenaError}
                  </p>
                )}

                {/* Primary: Personal Access Token (Read & Write) */}
                <form
                  onSubmit={handlePatSubmit}
                  className="rounded-[var(--arena-radius-1)] border border-arena-border p-4"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <label
                      htmlFor="setup-arena-pat"
                      className="text-xs font-medium text-arena-fg"
                    >
                      Personal Access Token (Read &amp; Write)
                    </label>
                    <a
                      href="https://www.are.na/settings/personal-access-tokens"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-arena-fg-muted hover:text-arena-fg hover:underline"
                    >
                      <span>Create Read &amp; Write token on Are.na</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                  <p className="mt-1 text-xs text-arena-fg-muted">
                    Works immediately on localhost, LAN, and Tailscale with zero
                    OAuth app setup. Select{" "}
                    <span className="text-arena-fg">Read &amp; Write</span> on
                    Are.na so loc.al can sync both ways.
                  </p>
                  <div className="mt-3 flex flex-col gap-2.5 sm:flex-row">
                    <div className="relative min-w-0 flex-1">
                      <input
                        id="setup-arena-pat"
                        type={showPat ? "text" : "password"}
                        autoComplete="off"
                        spellCheck={false}
                        value={patInput}
                        onChange={(e) => {
                          setPatInput(e.target.value);
                          if (readOnlyPrompt) setReadOnlyPrompt(null);
                        }}
                        placeholder="Paste Are.na personal access token..."
                        className="w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface py-2 pl-3 pr-9 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPat((prev) => !prev)}
                        aria-label={showPat ? "Hide access token" : "Show access token"}
                        className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-2.5 text-arena-fg-muted transition-colors hover:text-arena-fg"
                      >
                        {showPat ? (
                          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    <button
                      type="submit"
                      disabled={patBusy || dbUnavailable || !patInput.trim()}
                      className="shrink-0 cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {patBusy
                        ? "Connecting & Syncing..."
                        : authenticated
                          ? "Connect & Sync"
                          : "Continue with token"}
                    </button>
                  </div>
                </form>

                {/* Optional: Are.na OAuth 2.0 (PKCE) */}
                {capabilities.arenaOAuthConfigured ? (
                  <div className="rounded-[var(--arena-radius-1)] border border-arena-border p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-xs font-medium text-arena-fg">
                          Sign in with Are.na (OAuth 2.0 PKCE)
                        </p>
                        <p className="mt-1 text-xs text-arena-fg-muted">
                          Opens an Are.na authorization popup with write scope.
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={oauthBusy || dbUnavailable}
                        onClick={() => void handleStartOAuthPopup()}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-surface px-3.5 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-fg hover:bg-arena-bg disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {oauthBusy
                            ? "Waiting for Are.na..."
                            : "Sign in with Are.na"}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <details className="group rounded-[var(--arena-radius-1)] border border-arena-border p-4 text-xs">
                    <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-arena-fg-secondary transition-colors hover:text-arena-fg">
                      <ChevronRight
                        className="h-3.5 w-3.5 shrink-0 text-arena-fg-subtle"
                        aria-hidden="true"
                      />
                      <span>Optional: Self-host with Are.na OAuth 2.0?</span>
                    </summary>
                    <div className="mt-3 space-y-2 text-[11px] leading-relaxed text-arena-fg-secondary">
                      <p>
                        Register an Are.na OAuth app with callback URL{" "}
                        <code className="arena-mono-axis text-arena-fg">
                          {callbackUriHint}
                        </code>{" "}
                        and set{" "}
                        <code className="arena-mono-axis text-arena-fg">
                          APP_URL
                        </code>
                        ,{" "}
                        <code className="arena-mono-axis text-arena-fg">
                          ARENA_OAUTH_CLIENT_ID
                        </code>
                        , and{" "}
                        <code className="arena-mono-axis text-arena-fg">
                          ARENA_OAUTH_CLIENT_SECRET
                        </code>{" "}
                        on the server.
                      </p>
                    </div>
                  </details>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-arena-border pt-5">
                  <Link
                    href="/login"
                    className="text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                  >
                    Back to Sign in
                  </Link>
                  <div className="flex items-center gap-2.5">
                    {authenticated && (
                      <Link
                        href="/"
                        className="rounded-[var(--arena-radius-1)] border border-arena-border px-3.5 py-2 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
                      >
                        Open Feed
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => setStep("preferences")}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90"
                    >
                      <span>
                        {arenaConnection?.connected
                          ? "Continue to Preferences"
                          : "Skip to Preferences"}
                      </span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>
        )}

        {/* STEP 2: WORKSPACE PREFERENCES */}
        {step === "preferences" && (
          <section className="mt-8 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-6 sm:p-8">
            <div className="flex items-start gap-3">
              <SlidersHorizontal
                className="mt-0.5 h-4 w-4 shrink-0 text-arena-fg-muted"
                aria-hidden="true"
              />
              <div>
                <h2 className="text-base font-medium text-arena-fg">
                  Preferences
                </h2>
                <p className="mt-0.5 text-xs text-arena-fg-muted">
                  Theme, layout &amp; auto-prune
                </p>
              </div>
            </div>

            <form onSubmit={handleSavePreferences} className="mt-6 space-y-6">
              {/* Theme */}
              <div>
                <p className="text-xs font-medium text-arena-fg">Theme</p>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {(["light", "dark", "system"] as UserThemePreference[]).map(
                    (opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => {
                          setThemePref(opt);
                          applyThemePreference(opt);
                        }}
                        className={cn(
                          "cursor-pointer rounded-[var(--arena-radius-1)] border px-3 py-2 text-xs font-medium capitalize transition-colors",
                          themePref === opt
                            ? "border-arena-fg bg-arena-fg text-arena-bg"
                            : "border-arena-border bg-arena-surface text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                        )}
                      >
                        {opt}
                      </button>
                    )
                  )}
                </div>
              </div>

              {/* Default Channel View & Grid Density */}
              <div className="grid gap-5 sm:grid-cols-2">
                <div className="flex flex-col justify-between gap-2">
                  <p className="text-xs font-medium text-arena-fg">
                    Default Channel View
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      ["grid", "table"] as DefaultChannelViewPreference[]
                    ).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setViewPref(opt)}
                        className={cn(
                          "cursor-pointer rounded-[var(--arena-radius-1)] border px-3 py-2 text-xs font-medium capitalize transition-colors",
                          viewPref === opt
                            ? "border-arena-fg bg-arena-fg text-arena-bg"
                            : "border-arena-border bg-arena-surface text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                        )}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col justify-between gap-2">
                  <p className="text-xs font-medium text-arena-fg">
                    Visual Spacing &amp; Density
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        "compact",
                        "comfortable",
                        "spacious",
                      ] as GridDensityPreference[]
                    ).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setDensityPref(opt)}
                        className={cn(
                          "cursor-pointer rounded-[var(--arena-radius-1)] border px-2.5 py-2 text-xs font-medium capitalize transition-colors",
                          densityPref === opt
                            ? "border-arena-fg bg-arena-fg text-arena-bg"
                            : "border-arena-border bg-arena-surface text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                        )}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Auto-Prune Thresholds */}
              <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface/60 p-4">
                <label className="flex cursor-pointer items-start justify-between gap-4">
                  <div>
                    <span className="block text-xs font-medium text-arena-fg">
                      Are.na Free-Tier Auto-Prune Defaults
                    </span>
                    <span className="mt-1 block text-xs text-arena-fg-muted">
                      Automatically free oldest online Are.na slots after verifying
                      every local block and SHA-256 media file is safely archived.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoPrune}
                    onChange={(e) => setAutoPrune(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[var(--arena-fg)]"
                  />
                </label>

                <div className="mt-4 grid grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="pref-cap"
                      className="block text-[11px] text-arena-fg-muted"
                    >
                      Online Cap
                    </label>
                    <input
                      id="pref-cap"
                      type="number"
                      min={20}
                      max={10000}
                      value={onlineCap}
                      onChange={(e) =>
                        setOnlineCap(Number.parseInt(e.target.value, 10) || 200)
                      }
                      className="arena-mono-axis mt-1 w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="pref-high"
                      className="block text-[11px] text-arena-fg-muted"
                    >
                      High-Water
                    </label>
                    <input
                      id="pref-high"
                      type="number"
                      min={10}
                      max={10000}
                      value={highWater}
                      onChange={(e) =>
                        setHighWater(Number.parseInt(e.target.value, 10) || 185)
                      }
                      className="arena-mono-axis mt-1 w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="pref-low"
                      className="block text-[11px] text-arena-fg-muted"
                    >
                      Low-Water
                    </label>
                    <input
                      id="pref-low"
                      type="number"
                      min={5}
                      max={10000}
                      value={lowWater}
                      onChange={(e) =>
                        setLowWater(Number.parseInt(e.target.value, 10) || 160)
                      }
                      className="arena-mono-axis mt-1 w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {!authenticated && (
                <p className="text-xs text-arena-fg-muted">
                  Theme is saved in this browser right away. Sign in with Are.na
                  to sync default channel view, grid density, and auto-prune
                  settings across devices.
                </p>
              )}

              {prefError && (
                <p
                  role="alert"
                  className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                >
                  {prefError}
                </p>
              )}

              {prefSaved && (
                <p className="rounded-[var(--arena-radius-1)] border border-arena-open-border bg-arena-open-bg px-3.5 py-2.5 text-xs text-arena-open-fg">
                  Preferences saved.
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-arena-border pt-5">
                <button
                  type="button"
                  onClick={() => setStep("arena")}
                  className="cursor-pointer text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                >
                  Back
                </button>
                <div className="flex items-center gap-2.5">
                  <Link
                    href="/"
                    className="rounded-[var(--arena-radius-1)] border border-arena-border px-3.5 py-2 text-xs font-medium text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                  >
                    Skip to Feed
                  </Link>
                  <button
                    type="submit"
                    disabled={prefBusy}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    <span>
                      {prefBusy
                        ? "Saving..."
                        : authenticated
                          ? "Save & Open Feed"
                          : "Apply & Open Feed"}
                    </span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </form>
          </section>
        )}
      </main>
    </div>
  );
}
