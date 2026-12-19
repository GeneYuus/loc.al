import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  apiErrorResponse,
  ensureDbAndOwner,
  isValidUuid,
  parseJsonBody,
} from "@/lib/api-helpers";
import { getOptionalSession, isAllowedCookieOrigin } from "@/lib/auth";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  healDiscoveryItemMedia,
  healVaultBlockMedia,
} from "@/lib/media-heal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const healMediaRequestSchema = z
  .object({
    blockId: z.string().trim().min(1).max(120).optional(),
    discoveryItemId: z.string().trim().min(1).max(120).optional(),
    arenaBlockId: z.number().int().positive().max(9_999_999_999).optional(),
    mode: z.enum(["image", "asset"]).optional(),
  })
  .refine(
    (v) =>
      Boolean(v.blockId) ||
      Boolean(v.discoveryItemId) ||
      typeof v.arenaBlockId === "number",
    { message: "Provide blockId, discoveryItemId, or arenaBlockId." }
  );

export async function POST(request: NextRequest) {
  try {
    // Enforce same-origin CSRF protection on this cache-healing mutation route
    if (!isAllowedCookieOrigin(request)) {
      return NextResponse.json(
        { error: "Cross-origin requests are not permitted." },
        { status: 403 }
      );
    }

    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;

    const parsed = healMediaRequestSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid heal request." },
        { status: 400 }
      );
    }

    if (isDemoModeEnabled()) {
      return NextResponse.json({
        healed: false,
        localMediaUrl: null,
        thumbMediaUrl: null,
        mimeType: null,
        fileSizeBytes: null,
        fallbackMediaUrls: [],
      });
    }

    await ensureDbAndOwner();
    const session = await getOptionalSession(request);
    const viewerId = session?.user.id ?? null;
    const mode = parsed.data.mode ?? "image";

    if (parsed.data.blockId && isValidUuid(parsed.data.blockId)) {
      const result = await healVaultBlockMedia({
        blockId: parsed.data.blockId,
        viewerId,
        mode,
      });
      if (!result) {
        return NextResponse.json({ error: "Block not found." }, { status: 404 });
      }
      return NextResponse.json(result);
    }

    const discoveryId =
      parsed.data.discoveryItemId && isValidUuid(parsed.data.discoveryItemId)
        ? parsed.data.discoveryItemId
        : null;
    const result = await healDiscoveryItemMedia({
      discoveryItemId: discoveryId,
      arenaBlockId: parsed.data.arenaBlockId ?? null,
      viewerId,
      mode,
    });
    if (!result) {
      return NextResponse.json(
        { error: "Media item not found." },
        { status: 404 }
      );
    }
    return NextResponse.json(result);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
