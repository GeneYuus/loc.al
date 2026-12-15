import { NextRequest, NextResponse } from "next/server";
import {
  formatArenaBridgeError,
  inspectArenaTarget,
  isArenaWriteEnabled,
} from "@/lib/arena-bridge";
import { getOptionalSession, resolveArenaTokenForUser } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function safeGetViewerWriteStatus(request: NextRequest): Promise<{
  actorUserId: string | null;
  writeEnabled: boolean;
}> {
  try {
    const actorUserId = isDemoModeEnabled()
      ? null
      : (await getOptionalSession(request))?.user.id ?? null;
    const resolved = await resolveArenaTokenForUser(actorUserId);
    return {
      actorUserId,
      writeEnabled: Boolean(resolved.token && resolved.scope === "write"),
    };
  } catch {
    return {
      actorUserId: null,
      writeEnabled: isArenaWriteEnabled(),
    };
  }
}

export async function GET(request: NextRequest) {
  const { actorUserId, writeEnabled } = await safeGetViewerWriteStatus(request);
  try {
    const { searchParams } = new URL(request.url);
    const q = searchParams.get("q")?.trim() ?? "";

    if (!q) {
      return NextResponse.json({
        kind: "search",
        query: "",
        writeEnabled,
        channel: null,
        blocks: [],
        channels: [],
      });
    }

    if (q.length > 512) {
      return NextResponse.json(
        { error: "Query is too long (max 512 characters)." },
        { status: 400 }
      );
    }

    const page = Math.max(1, Number(searchParams.get("page") ?? 1) || 1);
    const per = Math.min(
      Math.max(1, Number(searchParams.get("per") ?? 24) || 24),
      50
    );
    const refreshParam = searchParams.get("refresh");
    const refresh = refreshParam === "1" || refreshParam === "true";

    const result = await inspectArenaTarget(q, {
      page,
      per,
      actorUserId,
      refresh,
    });
    return NextResponse.json(result);
  } catch (error) {
    const formatted = formatArenaBridgeError(error);
    return NextResponse.json(
      {
        error: formatted.message,
        writeEnabled,
        ...(formatted.retryAfterSeconds
          ? { retryAfterSeconds: formatted.retryAfterSeconds }
          : {}),
      },
      {
        status: formatted.status,
        ...(formatted.retryAfterSeconds
          ? { headers: { "Retry-After": String(formatted.retryAfterSeconds) } }
          : {}),
      }
    );
  }
}
