"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  Lock,
} from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import type { ArenaConnectionSummary, AuthMeResponse } from "@/lib/types";

export function LoginWorkspace() {
  const router = useRouter();
  const {
    authenticated,
    user,
    capabilities,
    dbUnavailable,
    refreshAuth,
    applyAuthSnapshot,
    signOut,
  } = useAuth();

  // Primary Are.na Personal Access Token sign-in state
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [readOnlyPrompt, setReadOnlyPrompt] = useState<string | null>(null);

  // Are.na OAuth 2.0 popup sign-in state
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  // Tucked-away legacy local password fallback state
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [legacyBusy, setLegacyBusy] = useState(false);
  const [legacyError, setLegacyError] = useState<string | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) {
        return;
      }
      if (popupRef.current && event.source !== popupRef.current) {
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
        stopPolling();
        popupRef.current = null;
        setOauthBusy(false);
        setOauthError(null);
        void refreshAuth().then(() => {
          router.push("/");
        });
      } else if (data.type === "ARENA_OAUTH_ERROR") {
        stopPolling();
        popupRef.current = null;
        setOauthBusy(false);
        setOauthError(data.error || "Are.na authorization failed.");
      }
    };

    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
      stopPolling();
    };
  }, [refreshAuth, router]);

  const submitTokenLogin = async (allowReadOnly: boolean) => {
    const trimmed = token.trim();
    if (!trimmed) {
      setTokenError("Paste your Are.na Personal Access Token to continue.");
      return;
    }

    setTokenError(null);
    if (!allowReadOnly) {
      setReadOnlyPrompt(null);
    }
    setTokenBusy(true);

    try {
      const res = await fetch("/api/auth/arena/token-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: trimmed,
          allowReadOnly,
        }),
      });

      const data = (await res.json()) as Partial<AuthMeResponse> & {
        error?: string;
        code?: string;
      };

      if (!res.ok) {
        if (data.code === "READ_ONLY_TOKEN") {
          setReadOnlyPrompt(
            data.error ||
              "This token only has read access. Create a Read & Write Personal Access Token on Are.na for two-way sync."
          );
          return;
        }
        setTokenError(
          data.error || "Could not verify Personal Access Token with Are.na."
        );
        return;
      }

      setReadOnlyPrompt(null);
      setToken("");
      applyAuthSnapshot({
        authenticated: true,
        user: data.user ?? null,
        preferences: data.preferences,
        arenaConnection: data.arenaConnection ?? null,
        capabilities: data.capabilities,
      });

      // Kick off an initial background pull sync without blocking navigation
      void fetch("/api/sync/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: "pull" }),
      }).catch(() => {});

      router.push("/");
    } catch {
      setTokenError("Network error verifying token with Are.na.");
    } finally {
      setTokenBusy(false);
    }
  };

  const handleTokenSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitTokenLogin(false);
  };

  const handleStartOAuth = async () => {
    setOauthError(null);
    setOauthBusy(true);

    try {
      const res = await fetch("/api/auth/arena/start?mode=popup", {
        cache: "no-store",
        credentials: "include",
      });
      const data = (await res.json()) as { url?: string; error?: string };

      if (!res.ok || !data.url) {
        setOauthBusy(false);
        setOauthError(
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
        setOauthError(
          "Popup was blocked by your browser. Allow popups for this site or sign in with a Personal Access Token above."
        );
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(() => {
        if (!popupRef.current || popupRef.current.closed) {
          stopPolling();
          popupRef.current = null;
          setOauthBusy(false);
          void refreshAuth().then((snapshot) => {
            if (snapshot?.authenticated) {
              router.push("/");
            }
          });
        }
      }, 600);
    } catch {
      setOauthBusy(false);
      setOauthError("Network error starting Are.na OAuth.");
    }
  };

  const handleLegacyPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLegacyError(null);
    setLegacyBusy(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim().toLowerCase(),
          password,
        }),
      });

      const data = (await res.json()) as Partial<AuthMeResponse> & {
        error?: string;
      };

      if (!res.ok) {
        setLegacyError(data.error || "Invalid username or password.");
        return;
      }

      applyAuthSnapshot({
        authenticated: true,
        user: data.user ?? null,
        preferences: data.preferences,
        arenaConnection: data.arenaConnection ?? null,
        capabilities: data.capabilities,
      });

      router.push("/");
    } catch {
      setLegacyError("Network error signing in.");
    } finally {
      setLegacyBusy(false);
    }
  };

  const callbackUriHint =
    capabilities.oauthRedirectUri || "http://localhost:3080/api/auth/arena/callback";

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <main className="mx-auto max-w-md px-6 py-16">
        <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg p-6 sm:p-8">
          <p className="arena-mono-axis text-[11px] uppercase tracking-wider text-arena-fg-subtle">
            loc.al
          </p>
          <h1 className="mt-1 text-xl font-medium tracking-tight text-arena-fg">
            Sign in with Are.na
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-arena-fg-secondary">
            Paste a Personal Access Token with Read &amp; Write access. Your
            username, profile photo, and channels sync automatically from Are.na.
          </p>

          {dbUnavailable && (
            <p
              role="alert"
              className="mt-4 rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
            >
              PostgreSQL 17 is currently offline. Sign-in requires an active
              database connection.
            </p>
          )}

          {authenticated && user ? (
            <div className="mt-6 space-y-4">
              <div className="rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-4 text-xs">
                <p className="font-medium text-arena-fg">
                  Signed in as {user.fullName || `@${user.username}`}
                </p>
                <p className="arena-mono-axis mt-1 text-arena-fg-muted">
                  @{user.username} · {user.role ?? "member"}
                </p>
              </div>
              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border px-3.5 py-2 text-xs font-medium text-arena-fg-secondary transition-colors hover:border-arena-border-strong hover:text-arena-fg"
                >
                  Sign out
                </button>
                <Link
                  href="/"
                  className="inline-flex items-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90"
                >
                  <span>Open Feed</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </div>
          ) : (
            <div className="mt-6 space-y-5">
              {/* Primary Token Sign-In Form */}
              <form onSubmit={handleTokenSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="login-arena-token"
                    className="block text-xs font-medium text-arena-fg"
                  >
                    Are.na Access Token (Read &amp; Write)
                  </label>
                  <a
                    href="https://www.are.na/settings/personal-access-tokens"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
                  >
                    <span>Get a Read &amp; Write token on Are.na</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>

                  <div className="relative mt-2">
                    <input
                      id="login-arena-token"
                      type={showToken ? "text" : "password"}
                      required
                      autoComplete="off"
                      spellCheck={false}
                      value={token}
                      onChange={(e) => {
                        setToken(e.target.value);
                        if (readOnlyPrompt) setReadOnlyPrompt(null);
                      }}
                      placeholder="Paste Personal Access Token..."
                      className="w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface py-2 pl-3 pr-9 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowToken((prev) => !prev)}
                      aria-label={showToken ? "Hide access token" : "Show access token"}
                      className="absolute inset-y-0 right-0 flex cursor-pointer items-center px-2.5 text-arena-fg-muted transition-colors hover:text-arena-fg"
                    >
                      {showToken ? (
                        <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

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
                      disabled={tokenBusy || dbUnavailable}
                      onClick={() => void submitTokenLogin(true)}
                      className="cursor-pointer rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-bg px-3 py-1.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-fg disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Continue read-only anyway
                    </button>
                  </div>
                )}

                {tokenError && (
                  <p
                    role="alert"
                    className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                  >
                    {tokenError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={tokenBusy || dbUnavailable || !token.trim()}
                  className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-fg bg-arena-fg px-4 py-2.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span>
                    {tokenBusy ? "Verifying token..." : "Continue with token"}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </form>

              {/* Real Are.na OAuth 2.0 Sign-In or Self-Hosting Setup Disclosure */}
              {capabilities.arenaOAuthConfigured ? (
                <div className="space-y-2.5 border-t border-arena-border pt-4">
                  <button
                    type="button"
                    disabled={oauthBusy || dbUnavailable}
                    onClick={() => void handleStartOAuth()}
                    className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-surface px-4 py-2.5 text-xs font-medium text-arena-fg transition-colors hover:border-arena-fg hover:bg-arena-bg disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {oauthBusy
                        ? "Waiting for Are.na..."
                        : "Sign in with Are.na (OAuth 2.0)"}
                    </span>
                  </button>
                  {oauthError && (
                    <p
                      role="alert"
                      className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                    >
                      {oauthError}
                    </p>
                  )}
                </div>
              ) : (
                <details className="group border-t border-arena-border pt-4 text-xs">
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-arena-fg-secondary transition-colors hover:text-arena-fg">
                    <ChevronRight
                      className="h-3.5 w-3.5 shrink-0 text-arena-fg-subtle"
                      aria-hidden="true"
                    />
                    <span>Self-host with Are.na OAuth 2.0?</span>
                  </summary>
                  <div className="mt-3 space-y-2.5 rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface p-3.5 text-[11px] leading-relaxed text-arena-fg-secondary">
                    <p>
                      Register an OAuth application on Are.na using this exact
                      callback URL:
                    </p>
                    <code className="arena-mono-axis block overflow-x-auto rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-bg px-2.5 py-1.5 text-[11px] text-arena-fg">
                      {callbackUriHint}
                    </code>
                    <p>
                      Then set these variables in{" "}
                      <code className="arena-mono-axis text-arena-fg">.env</code>{" "}
                      or{" "}
                      <code className="arena-mono-axis text-arena-fg">
                        docker-compose.yml
                      </code>
                      :
                    </p>
                    <ul className="arena-mono-axis space-y-1 text-[11px] text-arena-fg">
                      <li>APP_URL</li>
                      <li>ARENA_OAUTH_CLIENT_ID</li>
                      <li>ARENA_OAUTH_CLIENT_SECRET</li>
                    </ul>
                  </div>
                </details>
              )}

              {/* Legacy Local Password Fallback */}
              <details className="group border-t border-arena-border pt-4 text-xs">
                <summary className="flex cursor-pointer list-none items-center gap-1.5 text-arena-fg-muted transition-colors hover:text-arena-fg">
                  <ChevronRight
                    className="h-3.5 w-3.5 shrink-0 text-arena-fg-subtle"
                    aria-hidden="true"
                  />
                  <span>Local password sign-in</span>
                </summary>
                <form
                  onSubmit={handleLegacyPasswordSubmit}
                  className="mt-3 space-y-3"
                >
                  <div>
                    <label
                      htmlFor="login-username"
                      className="block text-xs font-medium text-arena-fg"
                    >
                      Username
                    </label>
                    <input
                      id="login-username"
                      type="text"
                      required
                      autoComplete="username"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="your-handle"
                      className="mt-1.5 w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="login-password"
                      className="block text-xs font-medium text-arena-fg"
                    >
                      Password
                    </label>
                    <input
                      id="login-password"
                      type="password"
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter password"
                      className="mt-1.5 w-full rounded-[var(--arena-radius-1)] border border-arena-border bg-arena-surface px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
                    />
                  </div>

                  {legacyError && (
                    <p
                      role="alert"
                      className="rounded-[var(--arena-radius-1)] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                    >
                      {legacyError}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={legacyBusy || dbUnavailable}
                    className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[var(--arena-radius-1)] border border-arena-border-strong bg-arena-surface px-4 py-2 text-xs font-medium text-arena-fg transition-colors hover:border-arena-fg hover:bg-arena-bg disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span>{legacyBusy ? "Signing in..." : "Sign in with password"}</span>
                  </button>
                </form>
              </details>
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-arena-border pt-4 text-xs">
            <Link
              href="/setup?step=3"
              className="text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
            >
              Workspace preferences
            </Link>
            <Link
              href="/"
              className="text-arena-fg-muted transition-colors hover:text-arena-fg hover:underline"
            >
              Continue browsing as guest
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
