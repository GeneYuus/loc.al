import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { blocks } from "@/db/schema";
import {
  arenaBridgeErrorResponse,
  ensureDbAndOwner,
  parseJsonBody,
} from "@/lib/api-helpers";
import {
  requireWriteActor,
  resolveArenaTokenForUser,
  visibleBlockSql,
} from "@/lib/auth";
import { enqueuePushToArena } from "@/lib/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pushBlockSchema = z.object({
  localBlockId: z.string().uuid("Select a valid local block UUID to push."),
  targetArenaChannel: z
    .string()
    .trim()
    .min(1, "Enter a destination Are.na channel URL, slug, or numeric ID.")
    .max(512),
});

export async function POST(request: NextRequest) {
  try {
    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const resolved = await resolveArenaTokenForUser(writeAuth.actor.id);
    if (!resolved.token || resolved.scope !== "write") {
      return NextResponse.json(
        {
          error:
            resolved.token && resolved.scope === "read"
              ? "Your connected Are.na token is read-only. Reconnect with write scope in /setup to push blocks to Are.na."
              : "Push to Are.na requires a write-scoped Are.na account connected in /setup or ARENA_ACCESS_TOKEN on the server.",
          writeEnabled: false,
        },
        { status: 403 }
      );
    }

    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = pushBlockSchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid push-to-arena payload.",
        },
        { status: 400 }
      );
    }

    const [visibleBlock] = await db
      .select({ id: blocks.id })
      .from(blocks)
      .where(
        and(
          eq(blocks.id, parsed.data.localBlockId),
          visibleBlockSql(writeAuth.actor.id)
        )
      )
      .limit(1);

    if (!visibleBlock) {
      return NextResponse.json(
        { error: "Local block not found." },
        { status: 404 }
      );
    }

    const job = await enqueuePushToArena({
      localBlockId: parsed.data.localBlockId,
      targetArenaChannel: parsed.data.targetArenaChannel,
      actorUserId: writeAuth.actor.id,
    });

    return NextResponse.json({ job }, { status: 202 });
  } catch (error) {
    return arenaBridgeErrorResponse(error);
  }
}
