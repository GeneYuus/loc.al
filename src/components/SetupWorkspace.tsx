"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ExternalLink,
  KeyRound,
  Lock,
  LogOut,
  ShieldCheck,
  SlidersHorizontal,
  UserPlus,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { TopBar } from "@/components/TopBar";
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

type SetupStep = 1 | 2 | 3;

function parseStepParam(raw: string | null): SetupStep {
  if (raw === "2") return 2;
  if (raw === "3") return 3;
  return 1;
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

  // Step 1: Account creation state
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [registerBusy, setRegisterBusy] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [claimedLegacyMessage, setClaimedLegacyMessage] = useState<
    string | null
  >(null);

  // Step 2: Are.na connection state
  const [patInput, setPatInput] = useState("");
  const [patBusy, setPatBusy] = useState(false);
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

  // Step 3: Preferences state (derived from loaded preferences + local user draft overrides)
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

  // Listen for Are.na OAuth popup postMessage strictly on same origin
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) {
        return;
      }
      const data = event.data as
        | { type?: string; connection?: ArenaConnectionSummary; error?: string }
        | undefined;
      if (!data || typeof data !== "object") return;

      if (data.type === "ARENA_OAUTH_SUCCESS") {
        setOauthBusy(false);
        setArenaError(null);
        setArenaSuccess("Are.na account connected via OAuth 2.0.");
        if (data.connection) {
          applyAuthSnapshot({ arenaConnection: data.connection });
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
        setOauthBusy(false);
        setArenaError(data.error || "Are.na authorization failed.");
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [applyAuthSnapshot, refreshAuth]);

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegisterError(null);

    if (password !== confirmPassword) {
      setRegisterError("Passwords do not match.");
      return;
    }

    setRegisterBusy(true);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim().toLowerCase(),
          fullName: fullName.trim() || undefined,
          password,
        }),
      });

      const data = (await res.json()) as Partial<AuthMeResponse> & {
        error?: string;
        claimedLegacyOwner?: boolean;
      };

      if (!res.ok) {
        setRegisterError(data.error || "Could not create account.");
        return;
      }

      applyAuthSnapshot({
        authenticated: true,
        user: data.user ?? null,
        preferences: data.preferences,
        arenaConnection: data.arenaConnection ?? null,
        capabilities: data.capabilities,
      });

      if (data.claimedLegacyOwner) {
        setClaimedLegacyMessage(
          "Admin account created and existing local channels and blocks have been linked to your profile."
        );
      }
      setPassword("");
      setConfirmPassword("");
      setStep(2);
    } catch {
      setRegisterError("Network error creating account.");
    } finally {
      setRegisterBusy(false);
    }
  };

  const handleStartOAuthPopup = async () => {
    setArenaError(null);
    setArenaSuccess(null);
    setOauthBusy(true);

    try {
      const res = await fetch("/api/auth/arena/start?mode=popup", {
        cache: "no-store",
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

      // Fallback polling if popup closes without postMessage
      const pollTimer = window.setInterval(() => {
        if (!oauthPopupRef.current || oauthPopupRef.current.closed) {
          window.clearInterval(pollTimer);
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

  const handlePatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setArenaError(null);
    setArenaWarning(null);
    setArenaSuccess(null);
    setPatBusy(true);

    try {
      const res = await fetch("/api/auth/arena/pat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: patInput.trim() }),
      });

      const data = (await res.json()) as {
        arenaConnection?: ArenaConnectionSummary;
        warning?: string | null;
        error?: string;
      };

      if (!res.ok || !data.arenaConnection) {
        setArenaError(data.error || "Could not verify Personal Access Token.");
        return;
      }

      applyAuthSnapshot({ arenaConnection: data.arenaConnection });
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
    { id: 1, code: "01", label: "Account" },
    { id: 2, code: "02", label: "Are.na" },
    { id: 3, code: "03", label: "Preferences" },
  ];

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <TopBar />

      <main className="mx-auto max-w-2xl px-6 pt-12 pb-[max(5.5rem,calc(4.25rem+env(safe-area-inset-bottom)))] min-[521px]:pb-12">
        <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-arena-border pb-6">
          <div>
            <p className="arena-mono-axis text-[11px] uppercase tracking-wider text-arena-fg-subtle">
              Optional Setup
            </p>
            <h1 className="mt-1 text-2xl font-medium tracking-tight text-arena-fg">
              Account, Are.na &amp; Workspace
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
            className="mt-6 rounded-[3px] border border-arena-private-border bg-arena-private-bg px-4 py-3 text-xs text-arena-private-fg"
          >
            PostgreSQL 17 is currently offline. Account creation, Are.na
            credential storage, and saved preferences require a running database
            connection.
          </div>
        )}

        {/* Step Navigation Bar */}
        <nav
          aria-label="Setup steps"
          className="mt-8 grid grid-cols-3 border border-arena-border bg-arena-surface"
        >
          {stepTabs.map((tab, idx) => {
            const active = step === tab.id;
            const completed =
              (tab.id === 1 && authenticated) ||
              (tab.id === 2 && Boolean(arenaConnection?.connected));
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

        {/* STEP 1: LOCAL ACCOUNT */}
        {step === 1 && (
          <section className="mt-8 rounded-[3px] border border-arena-border bg-arena-bg p-6 sm:p-8">
            <div className="flex items-start gap-3">
              <UserPlus
                className="mt-0.5 h-4 w-4 shrink-0 text-arena-fg-muted"
                aria-hidden="true"
              />
              <div>
                <h2 className="text-base font-medium text-arena-fg">
                  loc.al Account
                </h2>
                <p className="mt-1 text-sm text-arena-fg-secondary">
                  Optional. Create a local account to own private channels, save
                  your Are.na credentials encrypted at rest, and sync workspace
                  preferences across devices.
                </p>
              </div>
            </div>

            {authLoading ? (
              <p className="mt-6 text-xs text-arena-fg-muted">
                Checking session...
              </p>
            ) : authenticated && user ? (
              <div className="mt-6 space-y-5">
                <div className="rounded-[3px] border border-arena-border bg-arena-surface p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium text-arena-fg">
                        {user.fullName || `@${user.username}`}
                      </p>
                      <p className="arena-mono-axis mt-0.5 text-xs text-arena-fg-muted">
                        @{user.username} · {user.role ?? "member"}
                      </p>
                    </div>
                    <span className="arena-mono-axis rounded-[3px] border border-arena-open-border bg-arena-open-bg px-2 py-0.5 text-[11px] text-arena-open-fg">
                      Signed in
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => void signOut()}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-border bg-arena-bg px-3.5 py-2 text-xs font-medium text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                  >
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Sign out</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg hover:opacity-90"
                  >
                    <span>Continue to Are.na</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ) : !capabilities.registrationOpen ? (
              <div className="mt-6 space-y-4">
                <div className="rounded-[3px] border border-arena-border bg-arena-surface p-4 text-xs text-arena-fg-secondary">
                  Public registration is disabled on this loc.al instance
                  (<code className="arena-mono-axis">ALLOW_PUBLIC_REGISTRATION=false</code>).
                  Sign in with an existing account or continue browsing public
                  channels as a guest.
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Link
                    href="/login"
                    className="inline-flex items-center rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
                  >
                    Sign in
                  </Link>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="cursor-pointer rounded-[3px] border border-arena-border px-4 py-2 text-xs font-medium text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                  >
                    Skip to Preferences
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleRegisterSubmit} className="mt-6 space-y-4">
                {!capabilities.hasRegisteredUsers && (
                  <div className="rounded-[3px] border border-arena-border bg-arena-surface px-4 py-3 text-xs text-arena-fg-secondary">
                    <span className="font-medium text-arena-fg">
                      First account bootstrap:
                    </span>{" "}
                    This account will receive{" "}
                    <span className="arena-mono-axis">admin</span> privileges
                    and automatically adopt any existing local channels and
                    blocks.
                  </div>
                )}

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="setup-username"
                      className="block text-xs font-medium text-arena-fg"
                    >
                      Username
                    </label>
                    <input
                      id="setup-username"
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="your-handle"
                      className="mt-1.5 w-full rounded-[3px] border border-arena-border bg-arena-surface px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
                    />
                    <p className="mt-1 text-[11px] text-arena-fg-subtle">
                      Lowercase letters, numbers, hyphens, or underscores.
                    </p>
                  </div>

                  <div>
                    <label
                      htmlFor="setup-fullname"
                      className="block text-xs font-medium text-arena-fg"
                    >
                      Display Name{" "}
                      <span className="font-normal text-arena-fg-subtle">
                        (optional)
                      </span>
                    </label>
                    <input
                      id="setup-fullname"
                      type="text"
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Your Name"
                      className="mt-1.5 w-full rounded-[3px] border border-arena-border bg-arena-surface px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="setup-password"
                      className="block text-xs font-medium text-arena-fg"
                    >
                      Password
                    </label>
                    <input
                      id="setup-password"
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="At least 8 characters"
                      className="mt-1.5 w-full rounded-[3px] border border-arena-border bg-arena-surface px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="setup-confirm-password"
                      className="block text-xs font-medium text-arena-fg"
                    >
                      Confirm Password
                    </label>
                    <input
                      id="setup-confirm-password"
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repeat password"
                      className="mt-1.5 w-full rounded-[3px] border border-arena-border bg-arena-surface px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
                    />
                  </div>
                </div>

                {registerError && (
                  <p
                    role="alert"
                    className="rounded-[3px] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                  >
                    {registerError}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-arena-border pt-5">
                  <div className="flex items-center gap-4 text-xs">
                    <Link
                      href="/login"
                      className="font-medium text-arena-fg hover:underline"
                    >
                      Already have an account? Sign in
                    </Link>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setStep(2)}
                      className="cursor-pointer rounded-[3px] border border-arena-border px-3.5 py-2 text-xs font-medium text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                    >
                      Skip
                    </button>
                    <button
                      type="submit"
                      disabled={registerBusy || dbUnavailable}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span>
                        {registerBusy ? "Creating..." : "Create account"}
                      </span>
                      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </form>
            )}
          </section>
        )}

        {/* STEP 2: CONNECT ARE.NA */}
        {step === 2 && (
          <section className="mt-8 rounded-[3px] border border-arena-border bg-arena-bg p-6 sm:p-8">
            <div className="flex items-start gap-3">
              <KeyRound
                className="mt-0.5 h-4 w-4 shrink-0 text-arena-fg-muted"
                aria-hidden="true"
              />
              <div>
                <h2 className="text-base font-medium text-arena-fg">
                  Connect Are.na Account
                </h2>
                <p className="mt-1 text-sm text-arena-fg-secondary">
                  Optional. Connect your Are.na account to inspect private
                  channels, mirror your boards into loc.al, and push local
                  blocks back to Are.na. Tokens are encrypted with AES-256-GCM
                  at rest and never leave the server.
                </p>
              </div>
            </div>

            {claimedLegacyMessage && (
              <p className="mt-4 rounded-[3px] border border-arena-open-border bg-arena-open-bg px-3.5 py-2.5 text-xs text-arena-open-fg">
                {claimedLegacyMessage}
              </p>
            )}

            {!authenticated ? (
              <div className="mt-6 space-y-4">
                <div className="rounded-[3px] border border-arena-border bg-arena-surface p-4 text-xs leading-relaxed text-arena-fg-secondary">
                  Sign in or create a local account first to store personal
                  Are.na credentials. You can still browse public Are.na
                  channels in the{" "}
                  <Link href="/bridge" className="text-arena-fg underline">
                    Bridge
                  </Link>{" "}
                  as a guest.
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setStep(1)}
                      className="cursor-pointer rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
                    >
                      Back to Account
                    </button>
                    <Link
                      href="/login"
                      className="rounded-[3px] border border-arena-border px-4 py-2 text-xs font-medium text-arena-fg hover:border-arena-border-strong"
                    >
                      Sign in
                    </Link>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="cursor-pointer rounded-[3px] border border-arena-border px-3.5 py-2 text-xs font-medium text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                  >
                    Skip
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-6 space-y-6">
                {/* Connected Account Summary */}
                {arenaConnection?.connected && (
                  <div className="rounded-[3px] border border-arena-open-border bg-arena-open-bg/60 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5">
                        <ShieldCheck
                          className="mt-0.5 h-4 w-4 shrink-0 text-arena-open-fg"
                          aria-hidden="true"
                        />
                        <div>
                          <p className="text-sm font-medium text-arena-fg">
                            Connected to Are.na as @
                            {arenaConnection.arenaUsername || "account"}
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
                          href="/settings/sync"
                          className="rounded-[3px] border border-arena-fg bg-arena-fg px-3 py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90"
                        >
                          Open Sync Dashboard
                        </Link>
                        <button
                          type="button"
                          disabled={disconnectBusy}
                          onClick={() => void handleDisconnectArena()}
                          className="cursor-pointer rounded-[3px] border border-arena-border bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg-secondary hover:border-arena-private-border hover:text-arena-private-fg disabled:opacity-50"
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
                          Are.na requires a write-scoped token.
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {arenaSuccess && (
                  <p className="rounded-[3px] border border-arena-open-border bg-arena-open-bg px-3.5 py-2.5 text-xs text-arena-open-fg">
                    {arenaSuccess}
                  </p>
                )}

                {arenaWarning && (
                  <p className="rounded-[3px] border border-arena-border-strong bg-arena-surface px-3.5 py-2.5 text-xs text-arena-fg-secondary">
                    {arenaWarning}
                  </p>
                )}

                {arenaError && (
                  <p
                    role="alert"
                    className="rounded-[3px] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                  >
                    {arenaError}
                  </p>
                )}

                {/* Option A: OAuth 2.0 PKCE */}
                <div className="rounded-[3px] border border-arena-border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-medium text-arena-fg">
                        Option A · Connect with Are.na OAuth 2.0 (PKCE)
                      </p>
                      <p className="mt-1 text-xs text-arena-fg-muted">
                        {capabilities.arenaOAuthConfigured
                          ? "Opens an Are.na authorization popup with write scope."
                          : "Available when ARENA_OAUTH_CLIENT_ID is set on the server. Use a Personal Access Token below anytime."}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={
                        !capabilities.arenaOAuthConfigured || oauthBusy
                      }
                      onClick={() => void handleStartOAuthPopup()}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-3.5 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:border-arena-border disabled:bg-arena-surface disabled:text-arena-fg-subtle"
                    >
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {oauthBusy
                          ? "Waiting for Are.na..."
                          : "Connect with Are.na"}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Option B: Personal Access Token */}
                <form
                  onSubmit={handlePatSubmit}
                  className="rounded-[3px] border border-arena-border p-4"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <label
                      htmlFor="setup-arena-pat"
                      className="text-xs font-medium text-arena-fg"
                    >
                      Option B · Personal Access Token (PAT)
                    </label>
                    <a
                      href="https://www.are.na/settings/personal-access-tokens"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-arena-fg-muted hover:text-arena-fg hover:underline"
                    >
                      <span>Create token on Are.na</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </div>
                  <p className="mt-1 text-xs text-arena-fg-muted">
                    Works immediately on LAN and Tailscale without registering
                    an OAuth app. Select <span className="text-arena-fg">write</span>{" "}
                    permission on Are.na if you want to push blocks back.
                  </p>
                  <div className="mt-3 flex flex-col gap-2.5 sm:flex-row">
                    <input
                      id="setup-arena-pat"
                      type="password"
                      autoComplete="off"
                      value={patInput}
                      onChange={(e) => setPatInput(e.target.value)}
                      placeholder="Paste Are.na personal access token..."
                      className="min-w-0 flex-1 rounded-[3px] border border-arena-border bg-arena-surface px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={patBusy || !patInput.trim()}
                      className="shrink-0 cursor-pointer rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {patBusy ? "Connecting & Syncing..." : "Connect & Sync"}
                    </button>
                  </div>
                </form>

                <div className="flex items-center justify-between border-t border-arena-border pt-5">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="cursor-pointer text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg hover:opacity-90"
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
            )}
          </section>
        )}

        {/* STEP 3: WORKSPACE PREFERENCES */}
        {step === 3 && (
          <section className="mt-8 rounded-[3px] border border-arena-border bg-arena-bg p-6 sm:p-8">
            <div className="flex items-start gap-3">
              <SlidersHorizontal
                className="mt-0.5 h-4 w-4 shrink-0 text-arena-fg-muted"
                aria-hidden="true"
              />
              <div>
                <h2 className="text-base font-medium text-arena-fg">
                  Workspace Preferences
                </h2>
                <p className="mt-1 text-sm text-arena-fg-secondary">
                  Choose your default appearance, channel layout, and optional
                  auto-prune thresholds for Are.na free-tier block caps.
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
                          "cursor-pointer rounded-[3px] border px-3 py-2 text-xs font-medium capitalize transition-colors",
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
                          "cursor-pointer rounded-[3px] border px-3 py-2 text-xs font-medium capitalize transition-colors",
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
                    Grid Density
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {(["comfortable", "compact"] as GridDensityPreference[]).map(
                      (opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setDensityPref(opt)}
                          className={cn(
                            "cursor-pointer rounded-[3px] border px-3 py-2 text-xs font-medium capitalize transition-colors",
                            densityPref === opt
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
              </div>

              {/* Auto-Prune Thresholds */}
              <div className="rounded-[3px] border border-arena-border bg-arena-surface/60 p-4">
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
                    className="mt-0.5 h-4 w-4 accent-black"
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
                      className="arena-mono-axis mt-1 w-full rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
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
                      className="arena-mono-axis mt-1 w-full rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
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
                      className="arena-mono-axis mt-1 w-full rounded-[3px] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-xs text-arena-fg focus:border-arena-focus focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {!authenticated && (
                <p className="text-xs text-arena-fg-muted">
                  Theme is saved in this browser right away. Sign in to sync
                  default channel view, grid density, and auto-prune settings
                  across devices.
                </p>
              )}

              {prefError && (
                <p
                  role="alert"
                  className="rounded-[3px] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                >
                  {prefError}
                </p>
              )}

              {prefSaved && (
                <p className="rounded-[3px] border border-arena-open-border bg-arena-open-bg px-3.5 py-2.5 text-xs text-arena-open-fg">
                  Preferences saved.
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-arena-border pt-5">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="cursor-pointer text-xs text-arena-fg-muted hover:text-arena-fg hover:underline"
                >
                  Back
                </button>
                <div className="flex items-center gap-2.5">
                  <Link
                    href="/"
                    className="rounded-[3px] border border-arena-border px-3.5 py-2 text-xs font-medium text-arena-fg-muted hover:border-arena-border-strong hover:text-arena-fg"
                  >
                    Skip to Feed
                  </Link>
                  <button
                    type="submit"
                    disabled={prefBusy}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:opacity-50"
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
