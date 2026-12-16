import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  parseJsonBody,
} from "@/lib/api-helpers";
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

    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;

    const parsed = pruneRunBodySchema.safeParse(body.data);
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

    if (!result.executed) {
      return NextResponse.json(
        {
          ...result,
          error:
            result.notice ||
            "Auto-prune did not execute because preconditions were not met.",
        },
        { status: 400 }
      );
    }

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
