import { NextRequest, NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { blocks, comments, users } from "@/db/schema";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isValidUuid,
  parseJsonBody,
} from "@/lib/api-helpers";
import {
  canEditOwnedResource,
  getOptionalSession,
  requireWriteActor,
  visibleBlockSql,
} from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  createDemoComment,
  deleteDemoComment,
  getDemoBlockDetail,
} from "@/lib/demo-store";
import { scheduleDebouncedUserPush } from "@/lib/queue";
import { isBlockInBidirectionalChannel } from "@/lib/sync-engine";
import type { CommentWithAuthor } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createCommentSchema = z.object({
  blockId: z.string().uuid(),
  bodyMd: z.string().trim().min(1, "Comment cannot be empty.").max(5_000),
});

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const blockId = searchParams.get("blockId");

    if (!blockId || !isValidUuid(blockId)) {
      return NextResponse.json(
        { error: "Valid blockId query parameter is required." },
        { status: 400 }
      );
    }

    if (isDemoModeEnabled()) {
      const detail = await getDemoBlockDetail(blockId);
      if (!detail) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      return NextResponse.json({ comments: detail.comments });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;

    const [visibleBlock] = await db
      .select({ id: blocks.id })
      .from(blocks)
      .where(and(eq(blocks.id, blockId), visibleBlockSql(viewerId)))
      .limit(1);

    if (!visibleBlock) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    const rows = await db
      .select({
        id: comments.id,
        blockId: comments.blockId,
        authorId: comments.authorId,
        authorUsername: users.username,
        authorFullName: users.fullName,
        bodyMd: comments.bodyMd,
        createdAt: comments.createdAt,
      })
      .from(comments)
      .innerJoin(users, eq(comments.authorId, users.id))
      .where(eq(comments.blockId, blockId))
      .orderBy(asc(comments.createdAt));

    const result: CommentWithAuthor[] = rows.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
    }));

    return NextResponse.json({ comments: result });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const body = await parseJsonBody(request);
      if (!body.ok) return body.response;
      const parsed = createCommentSchema.safeParse(body.data);
      if (!parsed.success) {
        return NextResponse.json(
          {
            error: parsed.error.issues[0]?.message ?? "Invalid comment payload.",
          },
          { status: 400 }
        );
      }
      const created = await createDemoComment({
        blockId: parsed.data.blockId,
        bodyMd: parsed.data.bodyMd,
      });
      return NextResponse.json({ comment: created }, { status: 201 });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }
    const owner = writeAuth.actor;

    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = createCommentSchema.safeParse(body.data);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid comment payload." },
        { status: 400 }
      );
    }

    const [targetBlock] = await db
      .select({ id: blocks.id })
      .from(blocks)
      .where(
        and(eq(blocks.id, parsed.data.blockId), visibleBlockSql(owner.id))
      )
      .limit(1);

    if (!targetBlock) {
      return NextResponse.json({ error: "Block not found." }, { status: 404 });
    }

    const inBidirectional = await isBlockInBidirectionalChannel(
      parsed.data.blockId,
      owner.id
    );

    const [created] = await db
      .insert(comments)
      .values({
        blockId: parsed.data.blockId,
        authorId: owner.id,
        bodyMd: parsed.data.bodyMd,
        syncState: inBidirectional ? "pending_push" : "local_only",
      })
      .returning();

    if (inBidirectional) {
      void scheduleDebouncedUserPush(owner.id);
    }

    const result: CommentWithAuthor = {
      id: created.id,
      blockId: created.blockId,
      authorId: created.authorId,
      authorUsername: owner.username,
      authorFullName: owner.fullName,
      bodyMd: created.bodyMd,
      createdAt: created.createdAt.toISOString(),
    };

    return NextResponse.json({ comment: result }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    let id = searchParams.get("id");

    if (!id) {
      try {
        const body = (await request.json()) as { id?: string };
        id = body.id ?? null;
      } catch {
        // No body
      }
    }

    if (!id || !isValidUuid(id)) {
      return NextResponse.json(
        { error: "Valid comment id is required." },
        { status: 400 }
      );
    }

    if (isDemoModeEnabled()) {
      const deleted = await deleteDemoComment(id);
      if (!deleted) {
        return NextResponse.json(
          { error: "Comment not found." },
          { status: 404 }
        );
      }
      return NextResponse.json({ deleted: true, id });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const [existing] = await db
      .select({ id: comments.id, authorId: comments.authorId })
      .from(comments)
      .where(eq(comments.id, id))
      .limit(1);

    if (!existing) {
      return NextResponse.json(
        { error: "Comment not found." },
        { status: 404 }
      );
    }

    if (!canEditOwnedResource(existing.authorId, writeAuth.actor)) {
      return NextResponse.json(
        { error: "Only the comment author can delete this comment." },
        { status: 403 }
      );
    }

    const [deleted] = await db
      .delete(comments)
      .where(eq(comments.id, id))
      .returning({ id: comments.id });

    if (!deleted) {
      return NextResponse.json(
        { error: "Comment not found." },
        { status: 404 }
      );
    }

    return NextResponse.json({ deleted: true, id: deleted.id });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
