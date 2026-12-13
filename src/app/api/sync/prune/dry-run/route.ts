import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { runPruneDryRunForUser } from "@/lib/quota-pruner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin dry-run request blocked." },
        { status: 403 }
      );
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to preview auto-prune candidates." },
        { status: 401 }
      );
    }

    const dryRun = await runPruneDryRunForUser(session.user.id);
    return NextResponse.json(dryRun);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
