import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { apiErrorResponse, ensureDbAndOwner } from "@/lib/api-helpers";
import { getOptionalSession, requireWriteActor } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { ensureDemoStoreLoaded } from "@/lib/demo-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const updateProfileSchema = z.object({
  fullName: z.string().trim().min(1, "Display name is required.").max(120),
});

export async function GET(request: NextRequest) {
  try {
    if (isDemoModeEnabled()) {
      const store = await ensureDemoStoreLoaded();
      return NextResponse.json({
        authenticated: true,
        owner: {
          id: store.user.id,
          username: store.user.username,
          fullName: store.user.fullName,
          avatarPath: store.user.avatarPath,
          isLocalOwner: store.user.isLocalOwner,
          role: store.user.role,
          createdAt: store.user.createdAt,
        },
      });
    }

    const fallbackOwner = await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const target = session?.user ?? fallbackOwner;
    return NextResponse.json({
      authenticated: Boolean(session),
      owner: {
        id: target.id,
        username: target.username,
        fullName: target.fullName,
        avatarPath: target.avatarPath,
        isLocalOwner: target.isLocalOwner,
        role: target.role,
        createdAt: target.createdAt.toISOString(),
      },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const json = await request.json();
    const parsed = updateProfileSchema.safeParse(json);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid profile update." },
        { status: 400 }
      );
    }

    if (isDemoModeEnabled()) {
      const store = await ensureDemoStoreLoaded();
      store.user.fullName = parsed.data.fullName;
      return NextResponse.json({
        owner: {
          id: store.user.id,
          username: store.user.username,
          fullName: store.user.fullName,
          avatarPath: store.user.avatarPath,
          isLocalOwner: store.user.isLocalOwner,
          role: store.user.role,
          createdAt: store.user.createdAt,
        },
      });
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }

    const [updated] = await db
      .update(users)
      .set({ fullName: parsed.data.fullName })
      .where(eq(users.id, writeAuth.actor.id))
      .returning();

    return NextResponse.json({
      owner: {
        id: updated.id,
        username: updated.username,
        fullName: updated.fullName,
        avatarPath: updated.avatarPath,
        isLocalOwner: updated.isLocalOwner,
        role: updated.role,
        createdAt: updated.createdAt.toISOString(),
      },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
