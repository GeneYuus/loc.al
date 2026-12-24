import { inArray } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { channels } from "@/db/schema";
import {
  arenaBridgeErrorResponse,
  ensureDbAndOwner,
  parseJsonBody,
} from "@/lib/api-helpers";
import { normalizeRemoteBlock } from "@/lib/arena-bridge";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import {
  canConnectToChannel,
  canViewChannel,
  requireWriteActor,
} from "@/lib/auth";
import { getCollaboratorAccessMapForChannels } from "@/lib/channel-collaborators";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import {
  connectDemoBridgedBlock,
  connectExistingDemoArenaBlock,
} from "@/lib/demo-store";
import { enqueueBridgeBlock } from "@/lib/queue";
import { writeThroughBridgeConnectToArena } from "@/lib/sync-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const connectRemoteBlockSchema = z.object({
  arenaBlockId: z.coerce.number().int().positive("A valid Are.na block ID is required."),
  localChannelIds: z
    .array(z.string().uuid("Each local channel ID must be a valid UUID."))
    .min(1, "Select at least one local channel to connect."),
});

export async function POST(request: NextRequest) {
  try {
    const body = await parseJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = connectRemoteBlockSchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ??
            "Invalid bridge connect payload.",
        },
        { status: 400 }
      );
    }

    const uniqueChannelIds = Array.from(new Set(parsed.data.localChannelIds));

    if (isDemoModeEnabled()) {
      const existingConnected = await connectExistingDemoArenaBlock(
        parsed.data.arenaBlockId,
        uniqueChannelIds
      );
      if (existingConnected) {
        return NextResponse.json(
          {
            block: existingConnected.block,
            connectedChannelIds: existingConnected.connectedChannelIds,
            servedFromLocalCache: true,
            job: null,
          },
          { status: 200 }
        );
      }

      const client = await createArenaV3ClientForUser(null, {
        mode: "interactive",
      });
      const remote = await client.blocks.get(parsed.data.arenaBlockId);
      const normalized = normalizeRemoteBlock(remote);
      const result = await connectDemoBridgedBlock({
        block: normalized,
        channelIds: uniqueChannelIds,
      });
      return NextResponse.json(
        {
          block: result.block,
          connectedChannelIds: result.connectedChannelIds,
          servedFromLocalCache: false,
          job: null,
        },
        { status: 200 }
      );
    }

    await ensureDbAndOwner();
    const writeAuth = await requireWriteActor(request);
    if (!writeAuth.ok) {
      return writeAuth.response;
    }
    const targetChannels = await db
      .select({
        id: channels.id,
        ownerId: channels.ownerId,
        title: channels.title,
        visibility: channels.visibility,
        bridgeSyncMode: channels.bridgeSyncMode,
        arenaChannelId: channels.arenaChannelId,
      })
      .from(channels)
      .where(inArray(channels.id, uniqueChannelIds));

    if (targetChannels.length !== uniqueChannelIds.length) {
      return NextResponse.json(
        { error: "One or more selected local channels do not exist." },
        { status: 404 }
      );
    }

    const collabMap = await getCollaboratorAccessMapForChannels(
      targetChannels.map((ch) => ch.id),
      writeAuth.actor.id
    );
    const enrichedTargetChannels = targetChannels.map((ch) => {
      const collab = collabMap.get(ch.id);
      return {
        ...ch,
        isCollaborator: Boolean(collab?.isCollaborator),
        canAddBlocks:
          ch.ownerId === writeAuth.actor.id || Boolean(collab?.canAddBlocks),
      };
    });

    for (const ch of enrichedTargetChannels) {
      if (!canViewChannel(ch, writeAuth.actor.id)) {
        return NextResponse.json(
          { error: "One or more selected local channels do not exist." },
          { status: 404 }
        );
      }
      if (!canConnectToChannel(ch, writeAuth.actor)) {
        return NextResponse.json(
          { error: "You do not have permission to connect blocks to one of the selected channels." },
          { status: 403 }
        );
      }
    }

    const { feedback: arenaSync, preSyncedConnections } =
      await writeThroughBridgeConnectToArena({
        userId: writeAuth.actor.id,
        arenaBlockId: parsed.data.arenaBlockId,
        targetChannels: enrichedTargetChannels,
      });

    const job = await enqueueBridgeBlock({
      arenaBlockId: parsed.data.arenaBlockId,
      localChannelIds: uniqueChannelIds,
      actorUserId: writeAuth.actor.id,
      ...(Object.keys(preSyncedConnections).length > 0
        ? { preSyncedConnections }
        : {}),
    });

    return NextResponse.json(
      { job, ...(arenaSync ? { arenaSync } : {}) },
      { status: 202 }
    );
  } catch (error) {
    return arenaBridgeErrorResponse(error);
  }
}
