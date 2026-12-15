import { NextResponse } from "next/server";

export { ensureDbAndOwner, isValidUuid, slugifyTitle } from "./db-bootstrap";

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
