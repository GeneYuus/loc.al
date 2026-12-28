import { relations, sql, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * PostgreSQL native `tsvector` column type for generated full-text search indexes.
 */
const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export const channelVisibilityEnum = pgEnum("channel_visibility", [
  "open",
  "closed",
  "private",
]);

export const bridgeSyncModeEnum = pgEnum("bridge_sync_mode", [
  "none",
  "pull_mirror",
  "bidirectional",
]);

export const blockTypeEnum = pgEnum("block_type", [
  "Image",
  "Text",
  "Link",
  "Attachment",
  "Media",
  "Channel",
]);

export const blockOriginEnum = pgEnum("block_origin", [
  "local",
  "arena_bridged",
]);

export const userRoleEnum = pgEnum("user_role", ["admin", "member"]);

export const userThemeEnum = pgEnum("user_theme", [
  "light",
  "dark",
  "dawn",
  "dusk",
  "twilight",
  "system",
]);

export const defaultChannelViewEnum = pgEnum("default_channel_view", [
  "grid",
  "table",
]);

export const gridDensityEnum = pgEnum("grid_density", [
  "compact",
  "comfortable",
  "spacious",
]);

export const arenaAuthMethodEnum = pgEnum("arena_auth_method", [
  "pat",
  "oauth2",
]);

export const arenaTokenScopeEnum = pgEnum("arena_token_scope", [
  "read",
  "write",
]);

export const arenaUserTierEnum = pgEnum("arena_user_tier", [
  "free",
  "premium",
  "supporter",
]);

export const syncStateEnum = pgEnum("sync_state", [
  "local_only",
  "synced",
  "pending_push",
  "archived_local_only",
  "conflict",
]);

export const syncDirectionEnum = pgEnum("sync_direction", [
  "pull",
  "push",
  "bidirectional",
]);

export const syncRunStatusEnum = pgEnum("sync_run_status", [
  "queued",
  "running",
  "completed",
  "failed",
]);

export const discoverySourceEnum = pgEnum("discovery_source", [
  "arena_view_cache",
  "miniflux_rss",
  "local_folder",
]);

export const arenaSocialRelationEnum = pgEnum("arena_social_relation", [
  "following",
  "followers",
]);

export const arenaSocialTargetTypeEnum = pgEnum("arena_social_target_type", [
  "User",
  "Channel",
  "Group",
]);

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    username: text("username").notNull().unique(),
    fullName: text("full_name"),
    avatarPath: text("avatar_path"),
    bio: text("bio"),
    isLocalOwner: boolean("is_local_owner").notNull().default(false),
    arenaUserId: bigint("arena_user_id", { mode: "number" }).unique(),
    passwordHash: text("password_hash"),
    role: userRoleEnum("role").notNull().default("member"),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("users_lower_username_idx").on(sql`lower(${table.username})`),
    index("users_avatar_path_idx").on(table.avatarPath),
  ]
);

export const userSessions = pgTable(
  "user_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("user_sessions_user_id_idx").on(table.userId),
    index("user_sessions_expires_at_idx").on(table.expiresAt),
  ]
);

export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  theme: userThemeEnum("theme").notNull().default("system"),
  defaultChannelView: defaultChannelViewEnum("default_channel_view")
    .notNull()
    .default("grid"),
  gridDensity: gridDensityEnum("grid_density").notNull().default("comfortable"),
  showLandingSplash: boolean("show_landing_splash").notNull().default(true),
  autoPruneEnabled: boolean("auto_prune_enabled").notNull().default(false),
  onlineBlockCap: integer("online_block_cap").notNull().default(200),
  pruneHighWater: integer("prune_high_water").notNull().default(185),
  pruneLowWater: integer("prune_low_water").notNull().default(160),
  syncIntervalMinutes: integer("sync_interval_minutes").notNull().default(15),
  pruneIntervalMinutes: integer("prune_interval_minutes").notNull().default(15),
  autoSyncNewChannels: boolean("auto_sync_new_channels")
    .notNull()
    .default(false),
  lastAutoSyncAt: timestamp("last_auto_sync_at", { withTimezone: true }),
  lastAutoPruneAt: timestamp("last_auto_prune_at", { withTimezone: true }),
  discoveryHalfLifeDays: integer("discovery_half_life_days")
    .notNull()
    .default(14),
  discoveryCacheMaxGb: doublePrecision("discovery_cache_max_gb")
    .notNull()
    .default(10),
  mediaStorageCapGb: doublePrecision("media_storage_cap_gb")
    .notNull()
    .default(10),
  autoEvictNonOwnedMedia: boolean("auto_evict_non_owned_media")
    .notNull()
    .default(true),
  nonOwnedEvictionMode: text("non_owned_eviction_mode")
    .notNull()
    .default("delete_blocks"),
  lastStorageEvictionAt: timestamp("last_storage_eviction_at", {
    withTimezone: true,
  }),
  minifluxEnabled: boolean("miniflux_enabled").notNull().default(false),
  minifluxUrl: text("miniflux_url"),
  minifluxApiKeyEnc: text("miniflux_api_key_enc"),
  minifluxLastSyncedAt: timestamp("miniflux_last_synced_at", {
    withTimezone: true,
  }),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const arenaCredentials = pgTable("arena_credentials", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  authMethod: arenaAuthMethodEnum("auth_method").notNull(),
  accessTokenEnc: text("access_token_enc").notNull(),
  scope: arenaTokenScopeEnum("scope").notNull().default("read"),
  arenaUserId: bigint("arena_user_id", { mode: "number" }),
  arenaUsername: text("arena_username"),
  arenaTier: arenaUserTierEnum("arena_tier"),
  connectedAt: timestamp("connected_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const channels = pgTable(
  "channels",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    descriptionMd: text("description_md"),
    visibility: channelVisibilityEnum("visibility").notNull().default("closed"),
    arenaChannelId: bigint("arena_channel_id", { mode: "number" }).unique(),
    arenaSlug: text("arena_slug"),
    bridgeSyncMode: bridgeSyncModeEnum("bridge_sync_mode")
      .notNull()
      .default("none"),
    protectFromPrune: boolean("protect_from_prune").notNull().default(false),
    positionOrderVersion: integer("position_order_version").notNull().default(2),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    localAddedAt: timestamp("local_added_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("channels_owner_id_idx").on(table.ownerId),
    index("channels_owner_updated_idx").on(table.ownerId, table.updatedAt),
    index("channels_owner_visibility_updated_idx").on(
      table.ownerId,
      table.visibility,
      table.updatedAt.desc()
    ),
    index("channels_visibility_idx").on(table.visibility),
    index("channels_arena_slug_idx").on(table.arenaSlug),
  ]
);

export const channelCollaborators = pgTable(
  "channel_collaborators",
  {
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    canAddBlocks: boolean("can_add_blocks").notNull().default(true),
    source: text("source").notNull().default("arena_sync"),
    syncedAt: timestamp("synced_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "channel_collaborators_pk",
      columns: [table.channelId, table.userId],
    }),
    index("channel_collaborators_user_id_idx").on(table.userId),
    index("channel_collaborators_channel_id_idx").on(table.channelId),
  ]
);

export const blocks = pgTable(
  "blocks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: blockTypeEnum("type").notNull(),
    origin: blockOriginEnum("origin").notNull().default("local"),
    title: text("title"),
    descriptionMd: text("description_md"),
    contentMd: text("content_md"),
    sourceUrl: text("source_url"),
    embedHtml: text("embed_html"),
    altText: text("alt_text"),
    localFilePath: text("local_file_path"),
    thumbFilePath: text("thumb_file_path"),
    blurDataUrl: text("blur_data_url"),
    mimeType: text("mime_type"),
    fileSizeBytes: bigint("file_size_bytes", { mode: "number" }),
    width: integer("width"),
    height: integer("height"),
    linkedChannelId: uuid("linked_channel_id").references(() => channels.id, {
      onDelete: "set null",
    }),
    arenaBlockId: bigint("arena_block_id", { mode: "number" }).unique(),
    arenaSourceUrl: text("arena_source_url"),
    arenaSnapshotJson: jsonb("arena_snapshot_json").$type<
      Record<string, unknown>
    >(),
    syncState: syncStateEnum("sync_state").notNull().default("local_only"),
    localVerifiedSha256: text("local_verified_sha256"),
    onlinePrunedAt: timestamp("online_pruned_at", { withTimezone: true }),
    protectFromPrune: boolean("protect_from_prune").notNull().default(false),
    discoveryLastShownAt: timestamp("discovery_last_shown_at", {
      withTimezone: true,
    }),
    discoverySeenCount: integer("discovery_seen_count").notNull().default(0),
    searchTsv: tsvector("search_tsv").generatedAlwaysAs(
      (): SQL =>
        sql`setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', coalesce(description_md, '')), 'B') || setweight(to_tsvector('english', coalesce(content_md, '')), 'C') || setweight(to_tsvector('english', coalesce(alt_text, '')), 'D')`
    ),
    localAddedAt: timestamp("local_added_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("blocks_author_id_idx").on(table.authorId),
    index("blocks_author_type_created_idx").on(
      table.authorId,
      table.type,
      table.createdAt.desc()
    ),
    index("blocks_author_type_updated_idx").on(
      table.authorId,
      table.type,
      table.updatedAt.desc()
    ),
    index("blocks_type_idx").on(table.type),
    index("blocks_linked_channel_id_idx").on(table.linkedChannelId),
    index("blocks_sync_state_idx").on(table.syncState),
    index("blocks_created_at_idx").on(table.createdAt),
    index("blocks_updated_at_idx").on(table.updatedAt),
    index("blocks_local_file_path_idx").on(table.localFilePath),
    index("blocks_thumb_file_path_idx").on(table.thumbFilePath),
    index("blocks_search_tsv_gin_idx").using("gin", table.searchTsv),
  ]
);

export const connections = pgTable(
  "connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    blockId: uuid("block_id")
      .notNull()
      .references(() => blocks.id, { onDelete: "cascade" }),
    connectedById: uuid("connected_by_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    position: doublePrecision("position").notNull().default(0),
    isPinned: boolean("is_pinned").notNull().default(false),
    arenaConnectionId: bigint("arena_connection_id", {
      mode: "number",
    }).unique(),
    syncState: syncStateEnum("sync_state").notNull().default("local_only"),
    localVerifiedSha256: text("local_verified_sha256"),
    onlinePrunedAt: timestamp("online_pruned_at", { withTimezone: true }),
    protectFromPrune: boolean("protect_from_prune").notNull().default(false),
    localAddedAt: timestamp("local_added_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    connectedAt: timestamp("connected_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("connections_channel_block_unique_idx").on(
      table.channelId,
      table.blockId
    ),
    index("connections_channel_position_idx").on(
      table.channelId,
      table.position
    ),
    index("connections_channel_pin_pos_idx").on(
      table.channelId,
      table.isPinned.desc(),
      table.position.asc(),
      table.connectedAt.desc()
    ),
    index("connections_block_id_idx").on(table.blockId),
    index("connections_sync_state_idx").on(table.syncState),
    index("connections_connected_at_idx").on(table.connectedAt),
    index("connections_channel_connected_idx").on(
      table.channelId,
      table.connectedAt.desc()
    ),
    index("connections_channel_sync_state_idx").on(
      table.channelId,
      table.syncState
    ),
  ]
);

export const comments = pgTable(
  "comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    blockId: uuid("block_id")
      .notNull()
      .references(() => blocks.id, { onDelete: "cascade" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    bodyMd: text("body_md").notNull(),
    arenaCommentId: bigint("arena_comment_id", { mode: "number" }).unique(),
    syncState: syncStateEnum("sync_state").notNull().default("local_only"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("comments_block_id_idx").on(table.blockId),
    index("comments_author_id_idx").on(table.authorId),
  ]
);

export const arenaHttpCache = pgTable(
  "arena_http_cache",
  {
    cacheKey: text("cache_key").primaryKey(),
    etag: text("etag"),
    statusCode: integer("status_code").notNull().default(200),
    bodyJson: jsonb("body_json").$type<unknown>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("arena_http_cache_expires_at_idx").on(table.expiresAt),
    index("arena_http_cache_key_prefix_idx").on(table.cacheKey.op("text_pattern_ops")),
  ]
);

export const syncRuns = pgTable(
  "sync_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    direction: syncDirectionEnum("direction").notNull(),
    status: syncRunStatusEnum("status").notNull().default("queued"),
    channelsSynced: integer("channels_synced").notNull().default(0),
    blocksPulled: integer("blocks_pulled").notNull().default(0),
    blocksPushed: integer("blocks_pushed").notNull().default(0),
    mediaArchived: integer("media_archived").notNull().default(0),
    errorSummary: text("error_summary"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("sync_runs_user_started_idx").on(table.userId, table.startedAt),
    index("sync_runs_status_idx").on(table.status),
  ]
);

export const pruneAuditLog = pgTable(
  "prune_audit_log",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockId: uuid("block_id")
      .notNull()
      .references(() => blocks.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    arenaBlockId: bigint("arena_block_id", { mode: "number" }),
    arenaConnectionId: bigint("arena_connection_id", { mode: "number" }),
    verifiedSha256: text("verified_sha256"),
    onlineCountBefore: integer("online_count_before").notNull(),
    onlineCountAfter: integer("online_count_after").notNull(),
    prunedAt: timestamp("pruned_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    restoredAt: timestamp("restored_at", { withTimezone: true }),
  },
  (table) => [
    index("prune_audit_log_user_pruned_idx").on(table.userId, table.prunedAt),
    index("prune_audit_log_block_channel_idx").on(
      table.blockId,
      table.channelId
    ),
    index("prune_audit_log_channel_id_idx").on(table.channelId),
  ]
);

/**
 * Tracks external Are.na followed channels explicitly removed locally by a user so
 * Autopilot pull sync does not automatically re-mirror them until manually re-mirrored.
 */
export const dismissedFollowedChannels = pgTable(
  "dismissed_followed_channels",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    arenaChannelId: bigint("arena_channel_id", { mode: "number" }).notNull(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "dismissed_followed_channels_pk",
      columns: [table.userId, table.arenaChannelId],
    }),
    index("dismissed_followed_channels_user_idx").on(table.userId),
  ]
);

/**
 * Local snapshot of a user's Are.na social graph (`following` and `followers`).
 * Syncs people, followed channels, and groups as lightweight index records so
 * channels are mirrored locally strictly on demand.
 */
export const arenaSocialConnections = pgTable(
  "arena_social_connections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    relation: arenaSocialRelationEnum("relation").notNull(),
    targetType: arenaSocialTargetTypeEnum("target_type").notNull(),
    arenaEntityId: bigint("arena_entity_id", { mode: "number" }).notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    avatarUrl: text("avatar_url"),
    bioPlain: text("bio_plain"),
    channelCount: integer("channel_count").notNull().default(0),
    followerCount: integer("follower_count").notNull().default(0),
    followingCount: integer("following_count").notNull().default(0),
    blockCount: integer("block_count").notNull().default(0),
    memberCount: integer("member_count").notNull().default(0),
    visibility: channelVisibilityEnum("visibility"),
    ownerSlug: text("owner_slug"),
    ownerName: text("owner_name"),
    arenaUrl: text("arena_url").notNull(),
    syncedAt: timestamp("synced_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("arena_social_conn_unique_idx").on(
      table.userId,
      table.relation,
      table.targetType,
      table.arenaEntityId
    ),
    index("arena_social_conn_user_rel_type_idx").on(
      table.userId,
      table.relation,
      table.targetType
    ),
  ]
);

/**
 * Ephemeral Discovery cache table (strictly isolated from permanent user vault `blocks`).
 * Thumbnails live exclusively under `<MEDIA_ROOT>/discovery-cache/` and may be LRU-evicted
 * or cleared at any time without ever touching user vault assets.
 */
export const discoveryItems = pgTable(
  "discovery_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    source: discoverySourceEnum("source").notNull(),
    externalId: text("external_id").notNull(),
    type: blockTypeEnum("type").notNull().default("Link"),
    title: text("title"),
    descriptionMd: text("description_md"),
    contentMd: text("content_md"),
    sourceUrl: text("source_url"),
    authorName: text("author_name"),
    authorSlug: text("author_slug"),
    arenaBlockId: bigint("arena_block_id", { mode: "number" }),
    remoteThumbUrl: text("remote_thumb_url"),
    thumbPath: text("thumb_path"),
    blurDataUrl: text("blur_data_url"),
    thumbBytes: bigint("thumb_bytes", { mode: "number" }).notNull().default(0),
    connectionsCount: integer("connections_count").notNull().default(0),
    publishedAt: timestamp("published_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastShownAt: timestamp("last_shown_at", { withTimezone: true }),
    seenCount: integer("seen_count").notNull().default(0),
    metadataJson: jsonb("metadata_json").$type<Record<string, unknown>>(),
  },
  (table) => [
    uniqueIndex("discovery_items_source_external_unique_idx").on(
      table.source,
      table.externalId
    ),
    index("discovery_items_source_published_idx").on(
      table.source,
      table.publishedAt
    ),
    index("discovery_items_source_conn_pub_idx").on(
      table.source,
      table.connectionsCount.desc(),
      table.publishedAt.desc()
    ),
    index("discovery_items_lru_idx").on(table.lastShownAt, table.fetchedAt),
    index("discovery_items_arena_block_id_idx").on(table.arenaBlockId),
  ]
);

/**
 * First-class locally mirrored Are.na Groups (Pass 80).
 * Links to locally mirrored channels via `mirrored_group_channels` so groups
 * stay refreshed via Autopilot and remain browsable offline.
 */
export const mirroredGroups = pgTable(
  "mirrored_groups",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    arenaGroupId: integer("arena_group_id").notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    descriptionMd: text("description_md"),
    avatarPath: text("avatar_path"),
    ownerSlug: text("owner_slug"),
    ownerName: text("owner_name"),
    memberCount: integer("member_count").notNull().default(0),
    channelCount: integer("channel_count").notNull().default(0),
    bridgeSyncMode: bridgeSyncModeEnum("bridge_sync_mode")
      .notNull()
      .default("pull_mirror"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mirrored_groups_user_arena_group_unique_idx").on(
      table.userId,
      table.arenaGroupId
    ),
    index("mirrored_groups_user_slug_idx").on(table.userId, table.slug),
    index("mirrored_groups_avatar_path_idx").on(table.avatarPath),
  ]
);

export const mirroredGroupChannels = pgTable(
  "mirrored_group_channels",
  {
    mirroredGroupId: uuid("mirrored_group_id")
      .notNull()
      .references(() => mirroredGroups.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    addedAt: timestamp("added_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "mirrored_group_channels_pk",
      columns: [table.mirroredGroupId, table.channelId],
    }),
    index("mirrored_group_channels_channel_id_idx").on(table.channelId),
  ]
);

export const usersRelations = relations(users, ({ one, many }) => ({
  channels: many(channels),
  blocks: many(blocks),
  connections: many(connections),
  comments: many(comments),
  sessions: many(userSessions),
  syncRuns: many(syncRuns),
  pruneAuditLogs: many(pruneAuditLog),
  preferences: one(userPreferences, {
    fields: [users.id],
    references: [userPreferences.userId],
  }),
  arenaCredential: one(arenaCredentials, {
    fields: [users.id],
    references: [arenaCredentials.userId],
  }),
}));

export const syncRunsRelations = relations(syncRuns, ({ one }) => ({
  user: one(users, {
    fields: [syncRuns.userId],
    references: [users.id],
  }),
}));

export const pruneAuditLogRelations = relations(pruneAuditLog, ({ one }) => ({
  user: one(users, {
    fields: [pruneAuditLog.userId],
    references: [users.id],
  }),
  block: one(blocks, {
    fields: [pruneAuditLog.blockId],
    references: [blocks.id],
  }),
  channel: one(channels, {
    fields: [pruneAuditLog.channelId],
    references: [channels.id],
  }),
}));

export const userSessionsRelations = relations(userSessions, ({ one }) => ({
  user: one(users, {
    fields: [userSessions.userId],
    references: [users.id],
  }),
}));

export const userPreferencesRelations = relations(
  userPreferences,
  ({ one }) => ({
    user: one(users, {
      fields: [userPreferences.userId],
      references: [users.id],
    }),
  })
);

export const arenaCredentialsRelations = relations(
  arenaCredentials,
  ({ one }) => ({
    user: one(users, {
      fields: [arenaCredentials.userId],
      references: [users.id],
    }),
  })
);

export const channelsRelations = relations(channels, ({ one, many }) => ({
  owner: one(users, {
    fields: [channels.ownerId],
    references: [users.id],
  }),
  connections: many(connections),
  linkedByBlocks: many(blocks),
  collaborators: many(channelCollaborators),
}));

export const channelCollaboratorsRelations = relations(
  channelCollaborators,
  ({ one }) => ({
    channel: one(channels, {
      fields: [channelCollaborators.channelId],
      references: [channels.id],
    }),
    user: one(users, {
      fields: [channelCollaborators.userId],
      references: [users.id],
    }),
  })
);

export const mirroredGroupsRelations = relations(
  mirroredGroups,
  ({ one, many }) => ({
    user: one(users, {
      fields: [mirroredGroups.userId],
      references: [users.id],
    }),
    groupChannels: many(mirroredGroupChannels),
  })
);

export const mirroredGroupChannelsRelations = relations(
  mirroredGroupChannels,
  ({ one }) => ({
    mirroredGroup: one(mirroredGroups, {
      fields: [mirroredGroupChannels.mirroredGroupId],
      references: [mirroredGroups.id],
    }),
    channel: one(channels, {
      fields: [mirroredGroupChannels.channelId],
      references: [channels.id],
    }),
  })
);

export const blocksRelations = relations(blocks, ({ one, many }) => ({
  author: one(users, {
    fields: [blocks.authorId],
    references: [users.id],
  }),
  linkedChannel: one(channels, {
    fields: [blocks.linkedChannelId],
    references: [channels.id],
  }),
  connections: many(connections),
  comments: many(comments),
}));

export const connectionsRelations = relations(connections, ({ one }) => ({
  channel: one(channels, {
    fields: [connections.channelId],
    references: [channels.id],
  }),
  block: one(blocks, {
    fields: [connections.blockId],
    references: [blocks.id],
  }),
  connectedBy: one(users, {
    fields: [connections.connectedById],
    references: [users.id],
  }),
}));

export const commentsRelations = relations(comments, ({ one }) => ({
  block: one(blocks, {
    fields: [comments.blockId],
    references: [blocks.id],
  }),
  author: one(users, {
    fields: [comments.authorId],
    references: [users.id],
  }),
}));

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type UserSession = typeof userSessions.$inferSelect;
export type UserPreference = typeof userPreferences.$inferSelect;
export type ArenaCredential = typeof arenaCredentials.$inferSelect;
export type Channel = typeof channels.$inferSelect;
export type NewChannel = typeof channels.$inferInsert;
export type Block = typeof blocks.$inferSelect;
export type NewBlock = typeof blocks.$inferInsert;
export type Connection = typeof connections.$inferSelect;
export type NewConnection = typeof connections.$inferInsert;
export type Comment = typeof comments.$inferSelect;
export type NewComment = typeof comments.$inferInsert;
export type ArenaHttpCacheEntry = typeof arenaHttpCache.$inferSelect;
export type NewArenaHttpCacheEntry = typeof arenaHttpCache.$inferInsert;
export type SyncRun = typeof syncRuns.$inferSelect;
export type NewSyncRun = typeof syncRuns.$inferInsert;
export type PruneAuditLog = typeof pruneAuditLog.$inferSelect;
export type NewPruneAuditLog = typeof pruneAuditLog.$inferInsert;
export type DiscoveryItem = typeof discoveryItems.$inferSelect;
export type NewDiscoveryItem = typeof discoveryItems.$inferInsert;
export type DismissedFollowedChannel =
  typeof dismissedFollowedChannels.$inferSelect;
export type NewDismissedFollowedChannel =
  typeof dismissedFollowedChannels.$inferInsert;
export type ArenaSocialConnectionRow =
  typeof arenaSocialConnections.$inferSelect;
export type NewArenaSocialConnectionRow =
  typeof arenaSocialConnections.$inferInsert;
export type ChannelCollaboratorRow = typeof channelCollaborators.$inferSelect;
export type NewChannelCollaboratorRow =
  typeof channelCollaborators.$inferInsert;
export type MirroredGroup = typeof mirroredGroups.$inferSelect;
export type NewMirroredGroup = typeof mirroredGroups.$inferInsert;
export type MirroredGroupChannel = typeof mirroredGroupChannels.$inferSelect;
export type NewMirroredGroupChannel = typeof mirroredGroupChannels.$inferInsert;
