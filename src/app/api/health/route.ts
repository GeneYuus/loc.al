import { NextResponse } from "next/server";
import { checkDatabaseHealth } from "@/db";
import { getDemoRuntimeStatus, isDemoModeEnabled } from "@/lib/demo-mode";
import { ensureDemoStoreLoaded } from "@/lib/demo-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sanitizeDbError(error: unknown): string {
  if (error instanceof Error) {
    const pgCode =
      "code" in error && typeof (error as { code?: unknown }).code === "string"
        ? (error as { code: string }).code
        : undefined;
    const cleanedMessage = error.message
      .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[redacted-url]")
      .trim();

    if (pgCode && cleanedMessage) {
      return `${pgCode}: ${cleanedMessage}`;
    }
    return pgCode ?? (cleanedMessage || "Database connection failed");
  }
  return "Database connection failed";
}

export async function GET() {
  if (isDemoModeEnabled()) {
    try {
      await ensureDemoStoreLoaded();
      const status = getDemoRuntimeStatus();
      return NextResponse.json(
        {
          status: "ok",
          mode: "demo",
          db: "demo-fallback",
          demoMediaFallback: status.demoMediaFallback,
          latencyMs: 0,
        },
        { status: 200 }
      );
    } catch (error) {
      return NextResponse.json(
        {
          status: "error",
          mode: "demo",
          db: "demo-fallback-error",
          error: sanitizeDbError(error),
        },
        { status: 500 }
      );
    }
  }

  try {
    const result = await checkDatabaseHealth();
    return NextResponse.json(
      {
        status: "ok",
        mode: "production",
        db: "connected",
        latencyMs: result.latencyMs,
      },
      { status: 200 }
    );
  } catch (error) {
    return NextResponse.json(
      {
        status: "error",
        db: "disconnected",
        error: sanitizeDbError(error),
      },
      { status: 503 }
    );
  }
}
