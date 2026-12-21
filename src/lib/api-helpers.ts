import { NextResponse } from "next/server";
import { formatArenaBridgeError } from "./arena-bridge-core";

export { ensureDbAndOwner, isValidUuid, slugifyTitle } from "./db-bootstrap";

/**
 * Safely parses a JSON request body, returning a clean HTTP 400 response
 * on malformed JSON instead of throwing an unhandled SyntaxError (500).
 */
export async function parseJsonBody<T = unknown>(
  request: Request
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  try {
    const data = (await request.json()) as T;
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      ),
    };
  }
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

    if (/^Failed query:/i.test(rawMsg)) {
      console.error("[loc.al] Database query error:", rawMsg);
      return {
        message: "A database error occurred while processing this request.",
        status: 500,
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

/**
 * Standardized error formatter for Are.na & Bridge API routes.
 * Always forwards `retryAfterSeconds` and the `Retry-After` HTTP header on 429,
 * surfaces Redis/DB unavailability as HTTP 503, and maps Are.na SDK errors cleanly.
 */
export function arenaBridgeErrorResponse(error: unknown): NextResponse {
  if (
    error instanceof Error &&
    "code" in error &&
    (error as { code?: unknown }).code === "REDIS_UNAVAILABLE"
  ) {
    return NextResponse.json(
      {
        error: error.message,
        redisUnavailable: true,
      },
      { status: 503 }
    );
  }

  const sanitized = sanitizeServerError(error);
  if (sanitized.isDbUnavailable) {
    return NextResponse.json(
      {
        error: sanitized.message,
        dbUnavailable: true,
      },
      { status: 503 }
    );
  }

  const formatted = formatArenaBridgeError(error);
  const headers: Record<string, string> = {};
  const body: Record<string, unknown> = {
    error: formatted.message,
  };

  if (formatted.status === 429) {
    const retryAfterSeconds = Math.max(1, formatted.retryAfterSeconds ?? 60);
    body.retryAfterSeconds = retryAfterSeconds;
    headers["Retry-After"] = String(retryAfterSeconds);
  } else if (formatted.retryAfterSeconds !== undefined) {
    body.retryAfterSeconds = formatted.retryAfterSeconds;
  }

  return NextResponse.json(body, {
    status: formatted.status,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  });
}

export { isSafeHttpUrl, toMediaUrl } from "./media-url";

