import type { ChannelVisibility } from "@/lib/tokens";

export type BlockType =
  | "Image"
  | "Text"
  | "Link"
  | "Attachment"
  | "Media"
  | "Channel";

export type BlockOrigin = "local" | "arena_bridged";

export type BlockOwnership = "mine" | "external_arena" | "other_local_user";

export type DiscoveryScope = "network" | "mine" | "all";

export type BridgeSyncMode = "none" | "pull_mirror" | "bidirectional";

export type SyncState =
  | "local_only"
  | "synced"
  | "pending_push"
  | "archived_local_only"
  | "conflict";

export type SyncRunDirection = "pull" | "push" | "bidirectional";
export type SyncRunStatus = "queued" | "running" | "completed" | "failed";

export type ChannelViewMode = "grid" | "table" | "present";

export type UserRole = "admin" | "member";
export type UserThemePreference =
  | "light"
  | "dark"
  | "dawn"
  | "dusk"
  | "twilight"
  | "system";
export type DefaultChannelViewPreference = "grid" | "table";
export type GridDensityPreference = "compact" | "comfortable" | "spacious";
export type ArenaAuthMethod = "pat" | "oauth2";
export type ArenaTokenScope = "read" | "write";
export type ArenaUserTier = "free" | "premium" | "supporter";

export interface UserSummary {
  id: string;
  username: string;
  fullName: string | null;
  avatarPath: string | null;
  bio?: string | null;
  isLocalOwner: boolean;
  role?: UserRole;
  lastLoginAt?: string | null;
}

export interface UserPreferencesSummary {
  theme: UserThemePreference;
  defaultChannelView: DefaultChannelViewPreference;
  gridDensity: GridDensityPreference;
  showLandingSplash: boolean;
  autoPruneEnabled: boolean;
  onlineBlockCap: number;
  pruneHighWater: number;
  pruneLowWater: number;
  syncIntervalMinutes: number;
  pruneIntervalMinutes: number;
  autoSyncNewChannels: boolean;
  discoveryHalfLifeDays: number;
  discoveryCacheMaxGb: number;
  minifluxEnabled: boolean;
}

export interface AutopilotScheduleSummary {
  syncIntervalMinutes: number;
  pruneIntervalMinutes: number;
  autoSyncNewChannels: boolean;
  autoPruneEnabled: boolean;
  writeScopeReady: boolean;
  lastAutoSyncAt: string | null;
  nextAutoSyncAt: string | null;
  lastAutoPruneAt: string | null;
  nextAutoPruneAt: string | null;
}

export interface ArenaConnectionSummary {
  connected: boolean;
  authMethod: ArenaAuthMethod | null;
  scope: ArenaTokenScope | null;
  arenaUserId: number | null;
  arenaUsername: string | null;
  arenaTier: ArenaUserTier | null;
  connectedAt: string | null;
  lastVerifiedAt: string | null;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: UserSummary | null;
  preferences: UserPreferencesSummary;
  arenaConnection: ArenaConnectionSummary | null;
  capabilities: {
    hasRegisteredUsers: boolean;
    registrationOpen: boolean;
    arenaOAuthConfigured: boolean;
    serverArenaTokenConfigured: boolean;
    oauthRedirectUri?: string;
  };
}

export interface RemoteArenaChannelRef {
  id: number;
  slug: string;
  title: string;
  ownerUsername: string | null;
  visibility: string;
  url: string;
  blockCount?: number | null;
}

export interface ChannelSummary {
  id: string;
  ownerId: string;
  ownerUsername: string;
  ownerFullName: string | null;
  slug: string;
  title: string;
  descriptionMd: string | null;
  visibility: ChannelVisibility;
  arenaChannelId?: number | null;
  arenaSlug?: string | null;
  bridgeSyncMode: BridgeSyncMode;
  protectFromPrune?: boolean;
  lastSyncedAt: string | null;
  localAddedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  blockCount: number;
  archivedCount?: number;
  pendingPushCount?: number;
  isOwnChannel?: boolean;
  isCollaborator?: boolean;
  canAddBlocks?: boolean;
  previewBlocks?: BlockSummary[];
}

export interface LinkedChannelSummary {
  id: string;
  slug: string;
  title: string;
  visibility: ChannelVisibility;
  ownerUsername: string;
  blockCount: number;
}

export interface BlockSummary {
  id: string;
  authorId: string;
  authorUsername: string;
  authorFullName: string | null;
  type: BlockType;
  origin: BlockOrigin;
  title: string | null;
  descriptionMd: string | null;
  contentMd: string | null;
  sourceUrl: string | null;
  embedHtml: string | null;
  altText: string | null;
  localFilePath: string | null;
  thumbFilePath: string | null;
  blurDataUrl?: string | null;
  smallImageUrl?: string | null;
  squareImageUrl?: string | null;
  fallbackMediaUrls?: string[];
  mimeType: string | null;
  fileSizeBytes: number | null;
  width: number | null;
  height: number | null;
  linkedChannelId: string | null;
  linkedChannel: LinkedChannelSummary | null;
  arenaBlockId?: number | null;
  arenaSourceUrl?: string | null;
  remoteChannels?: RemoteArenaChannelRef[];
  syncState?: SyncState;
  localVerifiedSha256?: string | null;
  onlinePrunedAt?: string | null;
  protectFromPrune?: boolean;
  localAddedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  connectionCount?: number;
  commentCount?: number;
  ownership?: BlockOwnership;
  canEdit?: boolean;
  canDelete?: boolean;
  canShield?: boolean;
  canPushToArena?: boolean;
}

export interface ConnectionWithBlock {
  connectionId: string;
  channelId: string;
  blockId: string;
  position: number;
  isPinned: boolean;
  syncState?: SyncState;
  localVerifiedSha256?: string | null;
  onlinePrunedAt?: string | null;
  protectFromPrune?: boolean;
  localAddedAt?: string | null;
  connectedAt: string;
  block: BlockSummary;
}

export interface BlockConnectionBacklink {
  connectionId: string;
  channelId: string;
  slug: string;
  title: string;
  visibility: ChannelVisibility;
  ownerUsername: string;
  position: number;
  isPinned: boolean;
  connectedAt: string;
  blockCount: number;
}

export interface CommentWithAuthor {
  id: string;
  blockId: string;
  authorId: string;
  authorUsername: string;
  authorFullName: string | null;
  bodyMd: string;
  createdAt: string;
}

export interface BlockDetail extends BlockSummary {
  connections: BlockConnectionBacklink[];
  comments: CommentWithAuthor[];
}

export interface ChannelDetail extends ChannelSummary {
  source?: "local" | "arena_remote";
  arenaUrl?: string | null;
  hasMoreRemotePages?: boolean;
  connections: ConnectionWithBlock[];
}

export interface LocalBlockImportStatus {
  imported: true;
  localBlockId: string;
  syncState?: SyncState | null;
}

export interface LocalChannelImportStatus {
  imported: true;
  localChannelId: string;
  localChannelSlug: string;
  localOwnerUsername: string;
  importedBlockCount: number;
  lastSyncedAt: string | null;
  bridgeSyncMode?: BridgeSyncMode;
}

export interface LocalGroupImportStatus {
  imported: true;
  mirroredGroupId: string;
  bridgeSyncMode: BridgeSyncMode;
  mirroredChannelCount: number;
  totalChannelCount: number;
  lastSyncedAt: string | null;
}

export interface MirroredGroupSummary {
  id: string;
  arenaGroupId: number;
  slug: string;
  name: string;
  descriptionMd: string | null;
  avatarPath: string | null;
  ownerSlug: string | null;
  ownerName: string | null;
  memberCount: number;
  channelCount: number;
  mirroredChannelCount: number;
  bridgeSyncMode: BridgeSyncMode;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BridgeRemoteBlockPreview {
  arenaBlockId: number;
  type: Exclude<BlockType, "Channel">;
  rawArenaType: string;
  title: string | null;
  descriptionMd: string | null;
  contentMd: string | null;
  sourceUrl: string | null;
  previewImageUrl: string | null;
  thumbnailUrl: string | null;
  smallImageUrl?: string | null;
  squareImageUrl?: string | null;
  imageContentType?: string | null;
  attachmentUrl?: string | null;
  attachmentFilename: string | null;
  attachmentContentType: string | null;
  attachmentFileSize: number | null;
  embedHtml: string | null;
  authorName: string;
  authorSlug: string;
  arenaAuthorId?: number | null;
  arenaUrl: string;
  state: string;
  position: number | null;
  pinned: boolean;
  createdAt?: string | null;
  connectedAt?: string | null;
  updatedAt: string;
  localImport?: LocalBlockImportStatus | null;
}

export interface BridgeRemoteChannelPreview {
  arenaChannelId: number;
  slug: string;
  title: string;
  descriptionMd: string | null;
  visibility: ChannelVisibility;
  ownerName: string;
  ownerSlug: string;
  ownerArenaUserId?: number | null;
  blockCount: number;
  totalContents: number;
  arenaUrl: string;
  createdAt?: string | null;
  updatedAt: string;
  can?: { add_to?: boolean | null } | null;
  canAddBlocks?: boolean;
  localImport?: LocalChannelImportStatus | null;
}

export interface ArenaRemoteUserProfile {
  arenaUserId: number;
  slug: string;
  name: string;
  initials: string;
  avatarUrl: string | null;
  bioMd: string | null;
  bioPlain: string | null;
  badge: string | null;
  tier: string | null;
  channelCount: number;
  followerCount: number;
  followingCount: number;
  arenaUrl: string;
}

export interface BridgeInspectResponse {
  kind: "channel" | "block" | "user" | "search";
  query: string;
  writeEnabled: boolean;
  servedFromLocalCache?: boolean;
  localLastSyncedAt?: string | null;
  searchRestricted?: boolean;
  notice?: string | null;
  channel: BridgeRemoteChannelPreview | null;
  user?: ArenaRemoteUserProfile | null;
  blocks: BridgeRemoteBlockPreview[];
  channels: BridgeRemoteChannelPreview[];
  users?: ArenaRemoteUserProfile[];
  remoteConnections?: RemoteArenaChannelRef[];
  meta?: {
    page: number;
    per: number;
    totalCount: number;
    hasMorePages: boolean;
  };
}

export type BridgeJobName =
  | "bridge-block"
  | "sync-channel"
  | "sync-group"
  | "push-to-arena"
  | "sync-user-pull"
  | "sync-user-push"
  | "sync-user-bidirectional"
  | "sync-periodic-sweep"
  | "auto-prune-account"
  | "discovery-cache-gc"
  | "discovery-miniflux-sync"
  | "reclaim-media"
  | "backfill-vault-upgrade";

export interface BridgeJobProgress {
  phase: string;
  processed: number;
  total: number;
  percent: number;
  message: string;
}

export interface BridgeJobStatus {
  jobId: string;
  name: BridgeJobName;
  state:
    | "waiting"
    | "active"
    | "completed"
    | "failed"
    | "delayed"
    | "prioritized"
    | "waiting-children"
    | "unknown";
  progress: BridgeJobProgress | number;
  result?: Record<string, unknown> | null;
  failedReason?: string | null;
  createdAt: number;
  finishedAt?: number | null;
  data?: Record<string, unknown>;
}

export type SearchTypeFilter = "All" | "User" | BlockType;
export type SearchOriginFilter = "All" | BlockOrigin;

export interface SearchUserResult {
  id: string;
  username: string;
  fullName: string | null;
  avatarPath: string | null;
  avatarUrl?: string | null;
  bio?: string | null;
  source: "local" | "arena_remote";
  arenaUserId?: number | null;
  channelCount?: number | null;
  blockCount?: number | null;
  followerCount?: number | null;
}

export interface SearchCommentResult {
  id: string;
  blockId: string;
  blockTitle: string | null;
  blockType: BlockType;
  blockOrigin: BlockOrigin;
  authorId: string;
  authorUsername: string;
  authorFullName: string | null;
  bodyMd: string;
  createdAt: string;
}

export interface SearchResponse {
  query: string;
  type: SearchTypeFilter;
  origin: SearchOriginFilter;
  trigramEnabled: boolean;
  users: SearchUserResult[];
  remoteUsersRestricted?: boolean;
  channels: ChannelSummary[];
  blocks: BlockSummary[];
  comments: SearchCommentResult[];
  counts: {
    users: number;
    channels: number;
    blocks: number;
    comments: number;
    total: number;
  };
}

export type ChannelSortMode = "manual" | "newest" | "oldest";
export type ChannelApiSortField =
  | "manual"
  | "newest"
  | "oldest"
  | "title"
  | "type"
  | "origin"
  | "connections";
export type SortDirection = "asc" | "desc";
export type ProfileSortMode = "updated" | "alpha" | "connections";
export type ProfileApiSortMode =
  | "updated"
  | "newest"
  | "oldest"
  | "alpha"
  | "connections";
export type BlockListSortMode =
  | "newest"
  | "oldest"
  | "updated"
  | "alpha"
  | "connections";
export type ChannelListSortMode = "updated" | "alpha" | "connections";

export interface FeedGroupChannel {
  id: string;
  slug: string;
  title: string;
  visibility: ChannelVisibility;
  ownerUsername: string;
  blockCount: number;
  arenaChannelId?: number | null;
  isOwnChannel?: boolean;
}

export interface FeedGroupItem {
  id: string;
  actorUsername: string;
  actorFullName: string | null;
  latestConnectedAt: string;
  connectedCount: number;
  channel: FeedGroupChannel;
  blocks: BlockSummary[];
}

export interface FeedResponse {
  groups: FeedGroupItem[];
  owner: UserSummary;
  totalConnections: number;
}

export interface ProfileResponse {
  source?: "local" | "arena_remote";
  mergedArenaRemote?: boolean;
  channelsPage?: number;
  channelsHasMore?: boolean;
  remoteBlocksHasMore?: boolean;
  user: UserSummary & {
    createdAt: string;
    avatarUrl?: string | null;
    bio?: string | null;
    arenaUrl?: string | null;
    followerCount?: number;
    followingCount?: number;
  };
  channels: ChannelSummary[];
  blocks: BlockSummary[];
  collectedBlocks?: BlockSummary[];
  blocksPage?: number;
  blocksPer?: number;
  counts: {
    channels: number;
    blocks: number;
    collectedBlocks?: number;
  };
}

export type ArenaRateLimitBucketName =
  | "read-minute"
  | "write-minute"
  | "write-hour";

export type ArenaRateLimitTier = "guest" | "free" | "premium" | "supporter";

export interface ArenaRateLimitBucketSnapshot {
  bucket: ArenaRateLimitBucketName;
  limit: number;
  remaining: number;
  resetAt: string | null;
  pausedUntil: string | null;
  source: "header" | "default";
  updatedAt: string | null;
}

export interface ArenaRateLimitTelemetry {
  identityKey: string;
  source: "user" | "server" | "none";
  arenaUserId: number | null;
  arenaUsername: string | null;
  tier: ArenaRateLimitTier;
  redisConnected: boolean;
  buckets: {
    "read-minute": ArenaRateLimitBucketSnapshot;
    "write-minute": ArenaRateLimitBucketSnapshot;
    "write-hour": ArenaRateLimitBucketSnapshot;
  };
}

export interface SyncRunSummary {
  id: string;
  userId: string;
  direction: SyncRunDirection;
  status: SyncRunStatus;
  channelsSynced: number;
  blocksPulled: number;
  blocksPushed: number;
  mediaArchived: number;
  errorSummary: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface SyncConflictRemoteDraft {
  title: string | null;
  descriptionMd: string | null;
  contentMd: string | null;
  remoteUpdatedAt: string | null;
  detectedAt: string;
}

export interface SyncConflictItem {
  blockId: string;
  arenaBlockId: number | null;
  arenaSourceUrl: string | null;
  type: BlockType;
  local: {
    title: string | null;
    descriptionMd: string | null;
    contentMd: string | null;
    updatedAt: string;
  };
  remote: SyncConflictRemoteDraft;
}

export interface ArchivedConnectionItem {
  connectionId: string;
  channelId: string;
  channelSlug: string;
  channelTitle: string;
  channelBridgeSyncMode: BridgeSyncMode;
  ownerUsername: string;
  blockId: string;
  blockTitle: string | null;
  blockType: BlockType;
  arenaBlockId: number | null;
  localFilePath: string | null;
  thumbFilePath: string | null;
  localVerifiedSha256: string | null;
  onlinePrunedAt: string | null;
  protectFromPrune: boolean;
  connectedAt: string;
}

export interface SyncStatusResponse {
  connected: boolean;
  credential: ArenaConnectionSummary | null;
  writeEnabled: boolean;
  readOnlyNotice: string | null;
  userAgent: string;
  rateLimit: ArenaRateLimitTelemetry;
  stats: {
    totalChannels: number;
    pullMirrorChannels: number;
    bidirectionalChannels: number;
    syncedBlocks: number;
    ownedSyncedBlocks?: number;
    externalSyncedBlocks?: number;
    followedNetworkChannels?: number;
    pendingPushCount: number;
    archivedLocalOnlyCount: number;
    conflictCount: number;
    verifiedMediaCount: number;
  };
  channels: ChannelSummary[];
  followedChannels?: ChannelSummary[];
  mirroredGroups?: MirroredGroupSummary[];
  runs: SyncRunSummary[];
  conflicts: SyncConflictItem[];
  archivedConnections: ArchivedConnectionItem[];
  autopilot?: AutopilotScheduleSummary;
}

export interface ArenaSyncFeedback {
  status: "synced" | "queued" | "local_only" | "error";
  action: "connected" | "disconnected" | "created" | "updated";
  channelTitle?: string;
  reason?: string;
}

export interface OwnershipRepairResult {
  channelsRepaired: number;
  blocksRepaired: number;
  remoteUsersCreated: number;
}

export type PruneSkipReason =
  | "auto_prune_disabled"
  | "read_only_token"
  | "not_authored_by_user"
  | "missing_metadata_or_snapshot"
  | "missing_media_file"
  | "sha256_mismatch"
  | "pinned_connection"
  | "shielded_block"
  | "shielded_connection"
  | "shielded_channel"
  | "multi_channel_shielded"
  | "missing_arena_connection_id";

export interface PruneCandidateItem {
  connectionId: string;
  blockId: string;
  channelId: string;
  channelSlug: string;
  channelTitle: string;
  ownerUsername: string;
  blockTitle: string | null;
  blockType: BlockType;
  arenaBlockId: number | null;
  arenaConnectionId: number | null;
  connectedAt: string;
  localFilePath: string | null;
  verifiedSha256: string | null;
  mediaRequired: boolean;
  eligible: boolean;
  skipReason: PruneSkipReason | null;
  skipMessage: string | null;
}

export interface PruneAuditLogEntry {
  id: string;
  userId: string;
  blockId: string;
  channelId: string;
  connectionId: string | null;
  channelSlug: string;
  channelTitle: string;
  ownerUsername: string;
  blockTitle: string | null;
  blockType: BlockType;
  arenaBlockId: number | null;
  arenaConnectionId: number | null;
  verifiedSha256: string | null;
  onlineCountBefore: number;
  onlineCountAfter: number;
  prunedAt: string;
  restoredAt: string | null;
}

export interface QuotaSummaryResponse {
  connected: boolean;
  writeEnabled: boolean;
  autoPruneEnabled: boolean;
  onlineBlockCap: number;
  pruneHighWater: number;
  pruneLowWater: number;
  activeOnlineLocalCount: number;
  externalSyncedBlockCount?: number;
  remoteMeBlockCount: number | null;
  effectiveOnlineCount: number;
  overHighWater: boolean;
  targetPruneCount: number;
  skippedProtectedCount: number;
  rateLimit: ArenaRateLimitTelemetry;
  nextEligibleQueue: PruneCandidateItem[];
  auditLog: PruneAuditLogEntry[];
  pruneIntervalMinutes?: number;
  lastAutoPruneAt?: string | null;
  nextAutoPruneAt?: string | null;
}

export interface PruneDryRunResponse {
  activeOnlineLocalCount: number;
  remoteMeBlockCount: number | null;
  effectiveOnlineCount: number;
  onlineBlockCap: number;
  pruneHighWater: number;
  pruneLowWater: number;
  targetPruneCount: number;
  projectedCountAfterPrune: number;
  canExecute: boolean;
  blockedReason: string | null;
  eligibleToPrune: PruneCandidateItem[];
  skippedCandidates: PruneCandidateItem[];
}

export interface PruneRunResponse {
  executed: boolean;
  prunedCount: number;
  skippedCount: number;
  onlineCountBefore: number;
  onlineCountAfter: number;
  prunedItems: Array<{
    auditLogId: string;
    connectionId: string;
    blockId: string;
    channelId: string;
    blockTitle: string | null;
    channelTitle: string;
    arenaConnectionId: number;
    verifiedSha256: string | null;
  }>;
  skippedItems: Array<{
    connectionId: string;
    blockId: string;
    reason: PruneSkipReason;
    message: string;
  }>;
  notice: string | null;
}

export interface RestoreArchivedConnectionResponse {
  restored: boolean;
  connectionId: string;
  blockId: string;
  channelId: string;
  arenaBlockId: number;
  arenaConnectionId: number | null;
  protectFromPrune: boolean;
  restoredAt: string;
  notice: string | null;
}

// Pass 12: Live Are.na Feed, Notifications, Groups & Following

export interface ArenaActivityActor {
  id: number;
  name: string;
  slug: string;
  avatarUrl: string | null;
  initials: string;
}

export interface ArenaFeedActivityItem {
  id: number;
  kind: string;
  actionLabel: string;
  createdAt: string;
  actor: ArenaActivityActor;
  block: BridgeRemoteBlockPreview | null;
  targetChannel: BridgeRemoteChannelPreview | null;
  parentChannel: BridgeRemoteChannelPreview | null;
  commentBody: string | null;
  subjectLabel: string | null;
  arenaUrl: string | null;
}

export interface ArenaFeedResponse {
  connected: boolean;
  items: ArenaFeedActivityItem[];
  meta: {
    limit: number;
    nextCursor: string | null;
    prevCursor: string | null;
    hasMore: boolean;
  };
  notice?: string | null;
}

export interface ArenaNotificationItem {
  id: number;
  kind: string;
  actionLabel: string;
  createdAt: string;
  isRead: boolean;
  actor: ArenaActivityActor;
  itemTitle: string | null;
  itemType: string | null;
  targetTitle: string | null;
  targetSlug: string | null;
  targetOwnerSlug: string | null;
  commentBody: string | null;
  arenaUrl: string | null;
}

export interface LocalSystemNotificationItem {
  id: string;
  category: "sync" | "prune" | "token";
  severity: "info" | "warning" | "error";
  title: string;
  detail: string;
  createdAt: string;
  href: string;
}

export interface NotificationsResponse {
  connected: boolean;
  writeEnabled: boolean;
  readOnlyNotice: string | null;
  unreadCount: number;
  arenaUnreadCount: number;
  arenaNotifications: ArenaNotificationItem[];
  systemNotifications: LocalSystemNotificationItem[];
  meta: {
    limit: number;
    nextCursor: string | null;
    prevCursor: string | null;
    hasMore: boolean;
  };
  notice?: string | null;
}

export interface ArenaGroupSummary {
  id: number;
  name: string;
  slug: string;
  descriptionMd: string | null;
  avatarUrl: string | null;
  initials: string;
  ownerName: string;
  ownerSlug: string;
  channelCount: number;
  memberCount: number;
  defaultRole: string;
  canManage: boolean;
  canInvite: boolean;
  arenaUrl: string;
  updatedAt: string;
  localImport?: LocalGroupImportStatus | null;
}

export interface ArenaGroupMemberSummary {
  id: number;
  name: string;
  slug: string;
  initials: string;
  avatarUrl: string | null;
  role: "owner" | "admin" | "member" | "viewer";
  arenaUrl: string;
}

export interface ArenaGroupInviteSummary {
  id: number;
  code: string;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface ArenaGroupsListResponse {
  connected: boolean;
  arenaUsername: string | null;
  servedFromLocalCache?: boolean;
  groups: ArenaGroupSummary[];
  meta: {
    page: number;
    per: number;
    totalCount: number;
    hasMorePages: boolean;
  };
  notice?: string | null;
}

export interface ArenaGroupDetailResponse {
  connected: boolean;
  writeEnabled: boolean;
  servedFromLocalCache?: boolean;
  notice?: string | null;
  group: ArenaGroupSummary;
  channels: BridgeRemoteChannelPreview[];
  blocks: BridgeRemoteBlockPreview[];
  members: ArenaGroupMemberSummary[];
  invite: ArenaGroupInviteSummary | null;
  canManageInvite: boolean;
  meta: {
    page: number;
    per: number;
    totalCount: number;
    hasMorePages: boolean;
  };
}

export type ArenaSocialRelation = "following" | "followers";

export interface ArenaFollowingResponse {
  connected: boolean;
  targetArenaUsername: string | null;
  relation?: ArenaSocialRelation;
  source?: "local_cache" | "arena_live";
  syncedAt?: string | null;
  counts?: {
    following: number;
    followers: number;
  };
  users: ArenaRemoteUserProfile[];
  channels: BridgeRemoteChannelPreview[];
  groups: ArenaGroupSummary[];
  meta: {
    page: number;
    per: number;
    totalCount: number;
    hasMorePages: boolean;
  };
  notice?: string | null;
}

// Pass 13: Recency-Skewed Discovery Feed & Bounded Ephemeral Cache

export type EphemeralDiscoverySource =
  | "arena_view_cache"
  | "miniflux_rss"
  | "local_folder";

export type DiscoveryItemSource = "local_vault" | EphemeralDiscoverySource;

export interface DiscoveryFeedItem {
  id: string;
  source: DiscoveryItemSource;
  localBlockId: string | null;
  discoveryItemId: string | null;
  arenaBlockId: number | null;
  type: BlockType;
  title: string | null;
  descriptionMd: string | null;
  contentMd: string | null;
  sourceUrl: string | null;
  authorName: string | null;
  authorSlug: string | null;
  thumbPath: string | null;
  blurDataUrl?: string | null;
  remoteThumbUrl: string | null;
  localFilePath?: string | null;
  originalImageUrl?: string | null;
  attachmentUrl?: string | null;
  mimeType?: string | null;
  width?: number | null;
  height?: number | null;
  embedHtml?: string | null;
  fallbackMediaUrls?: string[];
  connectionsCount: number;
  publishedAt: string;
  lastShownAt: string | null;
  seenCount: number;
  score: number;
}

export interface DiscoveryFeedResponse {
  seed: number;
  scope?: DiscoveryScope;
  cursor: number;
  nextCursor: number | null;
  hasMore: boolean;
  totalPoolCount: number;
  halfLifeDays: number;
  minifluxIncluded: boolean;
  sourceCounts: {
    localVault: number;
    arenaCache: number;
    minifluxRss: number;
    localFolder: number;
  };
  items: DiscoveryFeedItem[];
}

export interface DiscoveryLoadMoreResponse {
  fetchedCount: number;
  cachedCount: number;
  nextArenaCursor: string | null;
  hasMoreArena: boolean;
  premiumRequired?: boolean;
  notice: string | null;
}

export interface DiscoveryCacheStatsResponse {
  usedBytes: number;
  maxBytes: number;
  maxGb: number;
  percentUsed: number;
  itemCount: number;
  countsBySource: {
    arena_view_cache: number;
    miniflux_rss: number;
    local_folder: number;
  };
  halfLifeDays: number;
  minifluxEnabled: boolean;
  minifluxEffectiveUrl: string;
  minifluxCustomUrl: string | null;
  minifluxHasUserApiKey: boolean;
  minifluxHasEnvApiKey: boolean;
  minifluxConfigured: boolean;
  minifluxLastSyncedAt: string | null;
}
