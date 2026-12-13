import { NextResponse } from "next/server";
import { runStartupMigration } from "@/db/migrate";
import type { User } from "@/db/schema";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

/**
 * Generates a clean URL slug from a channel title.
 */
export function slugifyTitle(input: string): string {
  const base = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);

  return base || "channel";
}

/**
 * Runs idempotent startup migration + default local owner seed once per process.
 */
export async function ensureDbAndOwner(): Promise<User> {
  return runStartupMigration();
}

/**
 * Redacts connection strings and credentials from runtime error messages.
 */
export function sanitizeServerError(error: unknown): {
  message: string;
  status: number;
  isDbUnavailable: boolean;
} {
  if (error instanceof Error) {
    const code =
      "code" in error && typeof (error as { code?: unknown }).code === "string"
        ? (error as { code: string }).code
        : undefined;

    const dbUnavailableCodes = new Set([
      "ECONNREFUSED",
      "ENOTFOUND",
      "EHOSTUNREACH",
      "ETIMEDOUT",
      "57P01",
      "57P02",
      "57P03",
      "08001",
      "08006",
    ]);

    const rawMsg = error.message
      .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[redacted-url]")
      .trim();

    const isDbUnavailable =
      (code !== undefined && dbUnavailableCodes.has(code)) ||
      /ECONNREFUSED|connect\s+ECONNREFUSED|timeout\s+expired|Connection\s+terminated/i.test(
        rawMsg
      );

    if (isDbUnavailable) {
      return {
        message:
          "PostgreSQL 17 is not reachable. Verify your Docker Compose database is running and DATABASE_URL / PG* variables are configured.",
        status: 503,
        isDbUnavailable: true,
      };
    }

    if (code === "23505") {
      return {
        message: "A record with that unique identifier already exists.",
        status: 409,
        isDbUnavailable: false,
      };
    }

    if (code === "22P02") {
      return {
        message: "Invalid identifier format.",
        status: 400,
        isDbUnavailable: false,
      };
    }

    return {
      message: rawMsg || "Internal server error",
      status: 500,
      isDbUnavailable: false,
    };
  }

  return {
    message: "Internal server error",
    status: 500,
    isDbUnavailable: false,
  };
}

export function apiErrorResponse(error: unknown, fallbackStatus?: number) {
  const sanitized = sanitizeServerError(error);
  return NextResponse.json(
    {
      error: sanitized.message,
      dbUnavailable: sanitized.isDbUnavailable,
    },
    { status: sanitized.isDbUnavailable ? 503 : (fallbackStatus ?? sanitized.status) }
  );
}

export { isSafeHttpUrl, toMediaUrl } from "./media-url";
