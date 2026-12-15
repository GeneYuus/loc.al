import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { blocks, channels, pruneAuditLog, syncRuns } from "@/db/schema";
import { ensureDbAndOwner } from "@/lib/api-helpers";
import { formatArenaBridgeError } from "@/lib/arena-bridge";
import { normalizeArenaNotification } from "@/lib/arena-mirror";
import { createArenaV3ClientForUser } from "@/lib/arena-v3-client";
import { getOptionalSession } from "@/lib/auth";
import { getDemoArenaConnectionSummary } from "@/lib/demo-arena-cred";
import { getDemoSyncRuns } from "@/lib/demo-arena-sync";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { READ_ONLY_PUSH_SKIP_NOTICE } from "@/lib/sync-engine";
import type {
  ArenaNotificationItem,
  LocalSystemNotificationItem,
  NotificationsResponse,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const limit = Math.min(
    Math.max(1, Number(searchParams.get("limit") ?? 24) || 24),
    50
  );
  const next = searchParams.get("next")?.trim() || undefined;
  const prev = searchParams.get("prev")?.trim() || undefined;
  const unreadParam = searchParams.get("unread");
  const unread =
    unreadParam === "true" || unreadParam === "1" ? true : undefined;

  if (isDemoModeEnabled()) {
    try {
      const demoCred = getDemoArenaConnectionSummary();
      const systemNotifications: LocalSystemNotificationItem[] = getDemoSyncRuns()
        .slice(0, 5)
        .map((run) => ({
          id: `sync:${run.id}`,
          category: "sync",
          severity: run.status === "failed" ? "error" : "info",
          title:
            run.status === "failed"
              ? `Sync failed (${run.direction})`
              : `Synced ${run.channelsSynced} channels · ${run.blocksPulled} blocks`,
          detail: run.errorSummary || "Completed Are.na pull sync into preview archive.",
          createdAt: run.finishedAt ?? run.startedAt,
          href: "/bridge?tab=sync",
        }));

      const client = await createArenaV3ClientForUser(null);
      if (!client.isAuthenticated) {
        const empty: NotificationsResponse = {
          connected: false,
          writeEnabled: false,
          readOnlyNotice: null,
          unreadCount: 0,
          arenaUnreadCount: 0,
          arenaNotifications: [],
          systemNotifications,
          meta: { limit, nextCursor: null, prevCursor: null, hasMore: false },
          notice: "Connect your Are.na Personal Access Token to view live Are.na notifications.",
        };
        return NextResponse.json(empty);
      }

      const [notifRes, meRes] = await Promise.all([
        client.me.notifications({ limit, next, prev, unread }),
        client.me.get().catch(() => null),
      ]);
      const arenaNotifications: ArenaNotificationItem[] = (notifRes.data ?? []).map(
        (item) => normalizeArenaNotification(item)
      );
      const meCount = meRes?.counts?.notifications;
      const arenaUnreadCount =
        typeof meCount === "number" && Number.isFinite(meCount)
          ? meCount
          : arenaNotifications.filter((item) => !item.isRead).length;

      const payload: NotificationsResponse = {
        connected: true,
        writeEnabled: client.writeEnabled,
        readOnlyNotice:
          demoCred?.scope === "read" ? READ_ONLY_PUSH_SKIP_NOTICE : null,
        unreadCount: arenaUnreadCount,
        arenaUnreadCount,
        arenaNotifications,
        systemNotifications,
        meta: {
          limit,
          nextCursor: notifRes.meta?.next_cursor ?? null,
          prevCursor: notifRes.meta?.prev_cursor ?? null,
          hasMore: Boolean(notifRes.meta?.has_more),
        },
        notice: null,
      };
      return NextResponse.json(payload);
    } catch (error) {
      const formatted = formatArenaBridgeError(error);
      return NextResponse.json(
        { error: formatted.message },
        { status: formatted.status }
      );
    }
  }

  try {
    await ensureDbAndOwner();
    const session = await getOptionalSession(request);

    if (!session) {
      const guestPayload: NotificationsResponse = {
        connected: false,
        writeEnabled: false,
        readOnlyNotice: null,
        unreadCount: 0,
        arenaUnreadCount: 0,
        arenaNotifications: [],
        systemNotifications: [],
        meta: {
          limit,
          nextCursor: null,
          prevCursor: null,
          hasMore: false,
        },
        notice: "Sign in to view Are.na notifications and local sync activity.",
      };
      return NextResponse.json(guestPayload);
    }

    const userId = session.user.id;
    const systemNotifications: LocalSystemNotificationItem[] = [];

    const readOnlyNotice =
      session.arenaConnection?.connected &&
      session.arenaConnection.scope === "read"
        ? READ_ONLY_PUSH_SKIP_NOTICE
        : null;

    if (readOnlyNotice) {
      systemNotifications.push({
        id: "sys:read-only-token",
        category: "token",
        severity: "warning",
        title: "Read-only Are.na token active",
        detail:
          "Pull sync and browsing work normally. Upgrade to a Write token to push local edits or enable auto-pruning.",
        createdAt:
          session.arenaConnection?.lastVerifiedAt ?? new Date().toISOString(),
        href: "/bridge?tab=sync",
      });
    }

    const [recentRuns, recentPrunes] = await Promise.all([
      db
        .select()
        .from(syncRuns)
        .where(eq(syncRuns.userId, userId))
        .orderBy(desc(syncRuns.startedAt))
        .limit(5),
      db
        .select({
          id: pruneAuditLog.id,
          prunedAt: pruneAuditLog.prunedAt,
          restoredAt: pruneAuditLog.restoredAt,
          onlineCountBefore: pruneAuditLog.onlineCountBefore,
          onlineCountAfter: pruneAuditLog.onlineCountAfter,
          blockTitle: blocks.title,
          channelTitle: channels.title,
        })
        .from(pruneAuditLog)
        .innerJoin(blocks, eq(pruneAuditLog.blockId, blocks.id))
        .innerJoin(channels, eq(pruneAuditLog.channelId, channels.id))
        .where(eq(pruneAuditLog.userId, userId))
        .orderBy(desc(pruneAuditLog.prunedAt))
        .limit(5),
    ]);

    for (const run of recentRuns) {
      const finished = (run.finishedAt ?? run.startedAt).toISOString();
      if (run.status === "failed") {
        systemNotifications.push({
          id: `sync:${run.id}`,
          category: "sync",
          severity: "error",
          title: `Sync run failed (${run.direction})`,
          detail:
            run.errorSummary?.trim() ||
            "A scheduled or manual sync run encountered an error.",
          createdAt: finished,
          href: "/bridge?tab=sync",
        });
      } else if (run.status === "completed") {
        systemNotifications.push({
          id: `sync:${run.id}`,
          category: "sync",
          severity: "info",
          title: `Sync completed (${run.direction})`,
          detail: `${run.channelsSynced} ch · ${run.blocksPulled} pulled · ${run.blocksPushed} pushed · ${run.mediaArchived} media verified`,
          createdAt: finished,
          href: "/bridge?tab=sync",
        });
      }
    }

    for (const entry of recentPrunes) {
      systemNotifications.push({
        id: `prune:${entry.id}`,
        category: "prune",
        severity: "info",
        title: entry.restoredAt
          ? `Restored archived block to ${entry.channelTitle}`
          : `Archived block locally & freed online slot`,
        detail: `${entry.blockTitle || "Untitled block"} in ${entry.channelTitle} (${entry.onlineCountBefore} → ${entry.onlineCountAfter} online)`,
        createdAt: (entry.restoredAt ?? entry.prunedAt).toISOString(),
        href: "/bridge?tab=storage",
      });
    }

    systemNotifications.sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    const client = await createArenaV3ClientForUser(userId);
    if (!client.isAuthenticated) {
      const payload: NotificationsResponse = {
        connected: false,
        writeEnabled: false,
        readOnlyNotice,
        unreadCount: 0,
        arenaUnreadCount: 0,
        arenaNotifications: [],
        systemNotifications,
        meta: {
          limit,
          nextCursor: null,
          prevCursor: null,
          hasMore: false,
        },
        notice:
          "Connect your Are.na account to see live Are.na notifications alongside local sync events.",
      };
      return NextResponse.json(payload);
    }

    let arenaNotifications: ArenaNotificationItem[] = [];
    let arenaUnreadCount = 0;
    let nextCursor: string | null = null;
    let prevCursor: string | null = null;
    let hasMore = false;
    let notice: string | null = null;

    try {
      const [notifRes, meRes] = await Promise.all([
        client.me.notifications({ limit, next, prev, unread }),
        client.me.get().catch(() => null),
      ]);

      arenaNotifications = (notifRes.data ?? []).map((item) =>
        normalizeArenaNotification(item)
      );
      nextCursor = notifRes.meta?.next_cursor ?? null;
      prevCursor = notifRes.meta?.prev_cursor ?? null;
      hasMore = Boolean(notifRes.meta?.has_more);

      const meCount = meRes?.counts?.notifications;
      arenaUnreadCount =
        typeof meCount === "number" && Number.isFinite(meCount)
          ? meCount
          : arenaNotifications.filter((item) => !item.isRead).length;
    } catch (arenaErr) {
      const formatted = formatArenaBridgeError(arenaErr);
      notice = formatted.message;
    }

    const payload: NotificationsResponse = {
      connected: true,
      writeEnabled: client.writeEnabled,
      readOnlyNotice,
      unreadCount: arenaUnreadCount,
      arenaUnreadCount,
      arenaNotifications,
      systemNotifications,
      meta: {
        limit,
        nextCursor,
        prevCursor,
        hasMore,
      },
      notice,
    };

    return NextResponse.json(payload);
  } catch (error) {
    const formatted = formatArenaBridgeError(error);
    return NextResponse.json(
      { error: formatted.message },
      { status: formatted.status }
    );
  }
}
