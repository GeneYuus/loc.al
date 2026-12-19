import type {
  Activity as ArenaActivity,
  Block as ArenaBlock,
  Channel as ArenaChannel,
  Group as ArenaGroup,
  GroupInvite as ArenaGroupInvite,
  GroupMember as ArenaGroupMember,
  Notification as ArenaNotification,
  User as ArenaUser,
} from "@aredotna/sdk";
import { buildArenaChannelUrl } from "@/lib/arena-bridge-parser";
import {
  normalizeRemoteBlock,
  normalizeRemoteChannel,
} from "@/lib/arena-bridge-core";
import { isSafeHttpUrl } from "@/lib/media-url";
import type {
  ArenaActivityActor,
  ArenaFeedActivityItem,
  ArenaGroupInviteSummary,
  ArenaGroupMemberSummary,
  ArenaGroupSummary,
  ArenaNotificationItem,
  ArenaRemoteUserProfile,
  BridgeRemoteBlockPreview,
  BridgeRemoteChannelPreview,
} from "@/lib/types";
export {
  ARENA_ACTIVITY_GROUP_WINDOW_MS,
  groupArenaActivities,
  mergeUnifiedFeedItems,
  type ArenaActivityGroup,
  type UnifiedFeedEntry,
} from "@/lib/unified-feed";

export function buildArenaUserUrl(slug: string): string {
  return `https://www.are.na/${encodeURIComponent(slug)}`;
}

export function buildArenaGroupUrl(slug: string): string {
  return `https://www.are.na/group/${encodeURIComponent(slug)}`;
}

export function normalizeArenaUser(user: ArenaUser): ArenaRemoteUserProfile {
  const slug = user.slug || String(user.id);
  const avatarUrl = isSafeHttpUrl(user.avatar) ? user.avatar : null;
  const bioMd =
    user.bio?.markdown?.trim() || user.bio?.plain?.trim() || null;
  const bioPlain = user.bio?.plain?.trim() || user.bio?.markdown?.trim() || null;

  return {
    arenaUserId: user.id,
    slug,
    name: user.name || slug,
    initials: user.initials || (user.name || slug).slice(0, 2).toUpperCase(),
    avatarUrl,
    bioMd,
    bioPlain,
    badge: user.badge ?? null,
    tier: user.tier ?? null,
    channelCount: user.counts?.channels ?? 0,
    followerCount: user.counts?.followers ?? 0,
    followingCount: user.counts?.following ?? 0,
    arenaUrl: buildArenaUserUrl(slug),
  };
}

export function normalizeArenaGroup(group: ArenaGroup): ArenaGroupSummary {
  const slug = group.slug || String(group.id);
  const avatarUrl = isSafeHttpUrl(group.avatar) ? group.avatar : null;
  const ownerSlug = group.user?.slug || "arena";
  const ownerName = group.user?.name || ownerSlug;
  const canRecord = (group.can ?? {}) as Record<string, unknown>;
  const canManage = Boolean(
    canRecord.manage || canRecord.update || canRecord.manage_members
  );
  const canInvite = Boolean(
    canManage || canRecord.invite || canRecord.create_invite || canRecord.manage_users
  );

  return {
    id: group.id,
    name: group.name || slug,
    slug,
    descriptionMd:
      group.description?.markdown?.trim() ||
      group.description?.plain?.trim() ||
      null,
    avatarUrl,
    initials: group.initials || (group.name || slug).slice(0, 2).toUpperCase(),
    ownerName,
    ownerSlug,
    channelCount: group.counts?.channels ?? 0,
    memberCount: group.counts?.users ?? 0,
    defaultRole: group.default_role ?? "member",
    canManage,
    canInvite,
    arenaUrl: buildArenaGroupUrl(slug),
    updatedAt: group.updated_at,
  };
}

export function normalizeArenaGroupMember(
  member: ArenaGroupMember
): ArenaGroupMemberSummary {
  const slug = member.slug || String(member.id);
  return {
    id: member.id,
    name: member.name || slug,
    slug,
    initials:
      member.initials || (member.name || slug).slice(0, 2).toUpperCase(),
    avatarUrl: isSafeHttpUrl(member.avatar) ? member.avatar : null,
    role: member.role ?? "member",
    arenaUrl: buildArenaUserUrl(slug),
  };
}

export function normalizeArenaGroupInvite(
  invite: ArenaGroupInvite
): ArenaGroupInviteSummary {
  const safeUrl = isSafeHttpUrl(invite.url)
    ? invite.url
    : `https://www.are.na/group/invite/${encodeURIComponent(invite.code)}`;
  return {
    id: invite.id,
    code: invite.code,
    url: safeUrl,
    createdAt: invite.created_at,
    updatedAt: invite.updated_at,
  };
}

function normalizeActor(raw: ArenaActivity["actor"]): ArenaActivityActor {
  const rec = raw as unknown as Record<string, unknown> | null;
  const id = typeof rec?.id === "number" ? rec.id : 0;
  const slug =
    typeof rec?.slug === "string" && rec.slug.trim() ? rec.slug : "arena";
  const name =
    typeof rec?.name === "string" && rec.name.trim() ? rec.name : slug;
  const avatarRaw = typeof rec?.avatar === "string" ? rec.avatar : null;
  const initials =
    typeof rec?.initials === "string" && rec.initials.trim()
      ? rec.initials
      : name.slice(0, 2).toUpperCase();

  return {
    id,
    name,
    slug,
    avatarUrl: isSafeHttpUrl(avatarRaw) ? avatarRaw : null,
    initials,
  };
}

function isArenaBlockSubject(subject: unknown): subject is ArenaBlock {
  if (!subject || typeof subject !== "object") return false;
  const type = (subject as { type?: unknown }).type;
  return (
    type === "Image" ||
    type === "Text" ||
    type === "Link" ||
    type === "Attachment" ||
    type === "Embed" ||
    type === "Media"
  );
}

function isArenaChannelSubject(subject: unknown): subject is ArenaChannel {
  if (!subject || typeof subject !== "object") return false;
  return (subject as { type?: unknown }).type === "Channel";
}

function describeActivityAction(kind: string): string {
  const normalized = kind.toLowerCase();
  if (normalized.includes("connect")) return "connected";
  if (normalized.includes("comment")) return "commented on";
  if (normalized.includes("follow")) return "followed";
  if (normalized.includes("collaborat")) return "added collaborator to";
  if (normalized.includes("create") || normalized.includes("add")) return "added";
  if (normalized.includes("mention")) return "mentioned you in";
  return kind.replace(/[_-]+/g, " ");
}

function extractSubjectTitle(subject: unknown): string | null {
  if (!subject || typeof subject !== "object") return null;
  const rec = subject as Record<string, unknown>;
  if (typeof rec.title === "string" && rec.title.trim()) return rec.title.trim();
  if (typeof rec.name === "string" && rec.name.trim()) return rec.name.trim();
  if (typeof rec.slug === "string" && rec.slug.trim()) return rec.slug.trim();
  return null;
}

function extractCommentBody(subject: unknown): string | null {
  if (!subject || typeof subject !== "object") return null;
  const rec = subject as Record<string, unknown>;
  if (rec.type !== "Comment") return null;
  if (typeof rec.body === "string") return rec.body;
  if (rec.body && typeof rec.body === "object") {
    const bodyObj = rec.body as Record<string, unknown>;
    if (typeof bodyObj.plain === "string" && bodyObj.plain.trim()) {
      return bodyObj.plain.trim();
    }
    if (typeof bodyObj.markdown === "string" && bodyObj.markdown.trim()) {
      return bodyObj.markdown.trim();
    }
  }
  return null;
}

export function normalizeArenaActivity(
  activity: ArenaActivity
): ArenaFeedActivityItem {
  const actor = normalizeActor(activity.actor);
  let block: BridgeRemoteBlockPreview | null = null;
  let targetChannel: BridgeRemoteChannelPreview | null = null;
  let parentChannel: BridgeRemoteChannelPreview | null = null;
  let commentBody: string | null = null;

  if (isArenaBlockSubject(activity.item)) {
    block = normalizeRemoteBlock(activity.item);
  } else if (isArenaBlockSubject(activity.target)) {
    block = normalizeRemoteBlock(activity.target);
  }

  if (isArenaChannelSubject(activity.target)) {
    targetChannel = normalizeRemoteChannel(activity.target);
  } else if (isArenaChannelSubject(activity.item)) {
    targetChannel = normalizeRemoteChannel(activity.item);
  }

  if (isArenaChannelSubject(activity.parent)) {
    parentChannel = normalizeRemoteChannel(activity.parent);
  }

  commentBody =
    extractCommentBody(activity.item) ?? extractCommentBody(activity.target);

  const subjectLabel =
    block?.title ??
    targetChannel?.title ??
    extractSubjectTitle(activity.item) ??
    extractSubjectTitle(activity.target);

  const arenaUrl =
    targetChannel?.arenaUrl ??
    block?.arenaUrl ??
    parentChannel?.arenaUrl ??
    buildArenaUserUrl(actor.slug);

  return {
    id: activity.id,
    kind: activity.kind,
    actionLabel: describeActivityAction(activity.kind),
    createdAt: activity.created_at,
    actor,
    block,
    targetChannel,
    parentChannel,
    commentBody,
    subjectLabel,
    arenaUrl,
  };
}

export function normalizeArenaNotification(
  notification: ArenaNotification
): ArenaNotificationItem {
  const actor = normalizeActor(notification.actor);
  const itemObj = notification.item as Record<string, unknown> | null;
  const targetObj = notification.target as Record<string, unknown> | null;
  const parentObj = notification.parent as Record<string, unknown> | null;

  const itemType =
    typeof itemObj?.type === "string" ? itemObj.type : null;
  const itemTitle = extractSubjectTitle(notification.item);
  const targetChannel = isArenaChannelSubject(notification.target)
    ? normalizeRemoteChannel(notification.target)
    : isArenaChannelSubject(notification.parent)
      ? normalizeRemoteChannel(notification.parent)
      : isArenaChannelSubject(notification.item)
        ? normalizeRemoteChannel(notification.item)
        : null;

  const blockItem = isArenaBlockSubject(notification.item)
    ? normalizeRemoteBlock(notification.item)
    : isArenaBlockSubject(notification.target)
      ? normalizeRemoteBlock(notification.target)
      : null;

  const commentBody =
    extractCommentBody(notification.item) ??
    extractCommentBody(notification.target);

  const targetTitle =
    targetChannel?.title ??
    extractSubjectTitle(targetObj) ??
    extractSubjectTitle(parentObj);

  const arenaUrl =
    targetChannel?.arenaUrl ??
    blockItem?.arenaUrl ??
    (targetChannel?.slug
      ? buildArenaChannelUrl(targetChannel.slug, targetChannel.ownerSlug)
      : buildArenaUserUrl(actor.slug));

  return {
    id: notification.id,
    kind: notification.kind,
    actionLabel: describeActivityAction(notification.kind),
    createdAt: notification.created_at,
    isRead: Boolean(notification.is_read),
    actor,
    itemTitle: blockItem?.title ?? itemTitle,
    itemType,
    targetTitle,
    targetSlug: targetChannel?.slug ?? null,
    targetOwnerSlug: targetChannel?.ownerSlug ?? null,
    commentBody,
    arenaUrl,
  };
}

