import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { runAutoPruneForUser } from "@/lib/quota-pruner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pruneRunBodySchema = z.object({
  confirmedAfterDryRun: z.literal(true, {
    message:
      "Review the Dry-Run Preview before confirming online connection pruning.",
  }),
});

export async function POST(request: NextRequest) {
  try {
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin prune request blocked." },
        { status: 403 }
      );
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    if (!session) {
      return NextResponse.json(
        { error: "Sign in to run online block-space pruning." },
        { status: 401 }
      );
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = pruneRunBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Dry-run preview confirmation is required before running auto-prune.",
        },
        { status: 400 }
      );
    }

    const result = await runAutoPruneForUser({
      userId: session.user.id,
    });

    const status = result.executed ? 200 : 400;
    return NextResponse.json(result, { status });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
