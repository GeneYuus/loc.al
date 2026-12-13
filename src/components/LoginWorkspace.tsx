"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { TopBar } from "@/components/TopBar";
import type { AuthMeResponse } from "@/lib/types";

export function LoginWorkspace() {
  const router = useRouter();
  const {
    authenticated,
    user,
    capabilities,
    dbUnavailable,
    applyAuthSnapshot,
    signOut,
  } = useAuth();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);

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
        setError(data.error || "Invalid username or password.");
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
      setError("Network error signing in.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-arena-bg text-arena-fg">
      <TopBar />

      <main className="mx-auto max-w-md px-6 py-16">
        <div className="rounded-[3px] border border-arena-border bg-arena-bg p-6 sm:p-8">
          <p className="arena-mono-axis text-[11px] uppercase tracking-wider text-arena-fg-subtle">
            loc.al Account
          </p>
          <h1 className="mt-1 text-xl font-medium tracking-tight text-arena-fg">
            Sign in
          </h1>
          <p className="mt-1.5 text-sm text-arena-fg-secondary">
            Access your private channels, connected Are.na bridge credentials,
            and saved workspace preferences.
          </p>

          {dbUnavailable && (
            <p
              role="alert"
              className="mt-4 rounded-[3px] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
            >
              PostgreSQL 17 is currently offline. Sign-in requires an active
              database connection.
            </p>
          )}

          {authenticated && user ? (
            <div className="mt-6 space-y-4">
              <div className="rounded-[3px] border border-arena-border bg-arena-surface p-4 text-xs">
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
                  className="cursor-pointer rounded-[3px] border border-arena-border px-3.5 py-2 text-xs font-medium text-arena-fg-secondary hover:border-arena-border-strong hover:text-arena-fg"
                >
                  Sign out
                </button>
                <Link
                  href="/"
                  className="inline-flex items-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2 text-xs font-medium text-arena-bg"
                >
                  <span>Open Feed</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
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
                  className="mt-1.5 w-full rounded-[3px] border border-arena-border bg-arena-surface px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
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
                  className="mt-1.5 w-full rounded-[3px] border border-arena-border bg-arena-surface px-3 py-2 text-sm text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:bg-arena-bg focus:outline-none"
                />
              </div>

              {error && (
                <p
                  role="alert"
                  className="rounded-[3px] border border-arena-private-border bg-arena-private-bg px-3.5 py-2.5 text-xs text-arena-private-fg"
                >
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={busy || dbUnavailable}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[3px] border border-arena-fg bg-arena-fg px-4 py-2.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span>{busy ? "Signing in..." : "Sign in"}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </form>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-arena-border pt-4 text-xs">
            {capabilities.registrationOpen ? (
              <Link
                href="/setup"
                className="font-medium text-arena-fg hover:underline"
              >
                Create account &amp; Setup
              </Link>
            ) : (
              <Link
                href="/setup?step=3"
                className="text-arena-fg-muted hover:text-arena-fg hover:underline"
              >
                Workspace preferences
              </Link>
            )}
            <Link
              href="/"
              className="text-arena-fg-muted hover:text-arena-fg hover:underline"
            >
              Continue browsing as guest
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
