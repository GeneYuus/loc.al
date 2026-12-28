import { eq } from "drizzle-orm";
import { db, pool } from "./index";
import { users, type User } from "./schema";

/**
 * Idempotent PostgreSQL 17 startup DDL aligned 1:1 with src/db/schema.ts.
 * Enables zero-manual-step boot inside Docker Compose while remaining fully
 * compatible with `drizzle-kit` migrations.
 */
const STARTUP_DDL_STATEMENTS: readonly string[] = [
  `CREATE EXTENSION IF NOT EXISTS pgcrypto;`,

  `DO $$ BEGIN
    CREATE TYPE channel_visibility AS ENUM ('open', 'closed', 'private');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE bridge_sync_mode AS ENUM ('none', 'pull_mirror', 'bidirectional');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE block_type AS ENUM ('Image', 'Text', 'Link', 'Attachment', 'Media', 'Channel');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE block_origin AS ENUM ('local', 'arena_bridged');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE user_role AS ENUM ('admin', 'member');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE user_theme AS ENUM ('light', 'dark', 'dawn', 'dusk', 'twilight', 'system');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `ALTER TYPE user_theme ADD VALUE IF NOT EXISTS 'dawn';`,
  `ALTER TYPE user_theme ADD VALUE IF NOT EXISTS 'dusk';`,
  `ALTER TYPE user_theme ADD VALUE IF NOT EXISTS 'twilight';`,

  `DO $$ BEGIN
    CREATE TYPE default_channel_view AS ENUM ('grid', 'table');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE grid_density AS ENUM ('compact', 'comfortable', 'spacious');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `ALTER TYPE grid_density ADD VALUE IF NOT EXISTS 'spacious';`,

  `DO $$ BEGIN
    CREATE TYPE arena_auth_method AS ENUM ('pat', 'oauth2');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE arena_token_scope AS ENUM ('read', 'write');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE arena_user_tier AS ENUM ('free', 'premium', 'supporter');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE sync_state AS ENUM ('local_only', 'synced', 'pending_push', 'archived_local_only', 'conflict');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE sync_direction AS ENUM ('pull', 'push', 'bidirectional');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE sync_run_status AS ENUM ('queued', 'running', 'completed', 'failed');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE discovery_source AS ENUM ('arena_view_cache', 'miniflux_rss', 'local_folder');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username text NOT NULL UNIQUE,
    full_name text,
    avatar_path text,
    bio text,
    is_local_owner boolean NOT NULL DEFAULT false,
    arena_user_id bigint UNIQUE,
    password_hash text,
    role user_role NOT NULL DEFAULT 'member',
    last_login_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );`,

  `ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash text;`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS role user_role NOT NULL DEFAULT 'member';`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at timestamptz;`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS bio text;`,

  `CREATE TABLE IF NOT EXISTS user_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );`,

  `CREATE INDEX IF NOT EXISTS user_sessions_user_id_idx ON user_sessions(user_id);`,
  `CREATE INDEX IF NOT EXISTS user_sessions_expires_at_idx ON user_sessions(expires_at);`,

  `CREATE TABLE IF NOT EXISTS user_preferences (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme user_theme NOT NULL DEFAULT 'system',
    default_channel_view default_channel_view NOT NULL DEFAULT 'grid',
    grid_density grid_density NOT NULL DEFAULT 'comfortable',
    auto_prune_enabled boolean NOT NULL DEFAULT false,
    online_block_cap integer NOT NULL DEFAULT 200,
    prune_high_water integer NOT NULL DEFAULT 185,
    prune_low_water integer NOT NULL DEFAULT 160,
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,

  `CREATE TABLE IF NOT EXISTS arena_credentials (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    auth_method arena_auth_method NOT NULL,
    access_token_enc text NOT NULL,
    scope arena_token_scope NOT NULL DEFAULT 'read',
    arena_user_id bigint,
    arena_username text,
    arena_tier arena_user_tier,
    connected_at timestamptz NOT NULL DEFAULT now(),
    last_verified_at timestamptz NOT NULL DEFAULT now()
  );`,

  `CREATE TABLE IF NOT EXISTS channels (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    slug text NOT NULL UNIQUE,
    title text NOT NULL,
    description_md text,
    visibility channel_visibility NOT NULL DEFAULT 'closed',
    arena_channel_id bigint UNIQUE,
    arena_slug text,
    bridge_sync_mode bridge_sync_mode NOT NULL DEFAULT 'none',
    last_synced_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,

  `CREATE INDEX IF NOT EXISTS channels_owner_id_idx ON channels(owner_id);`,
  `CREATE INDEX IF NOT EXISTS channels_owner_updated_idx ON channels(owner_id, updated_at);`,
  `CREATE INDEX IF NOT EXISTS channels_visibility_idx ON channels(visibility);`,

  `CREATE TABLE IF NOT EXISTS channel_collaborators (
    channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    can_add_blocks boolean NOT NULL DEFAULT true,
    source text NOT NULL DEFAULT 'arena_sync',
    synced_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (channel_id, user_id)
  );`,
  `CREATE INDEX IF NOT EXISTS channel_collaborators_user_id_idx ON channel_collaborators(user_id);`,
  `CREATE INDEX IF NOT EXISTS channel_collaborators_channel_id_idx ON channel_collaborators(channel_id);`,

  `CREATE TABLE IF NOT EXISTS blocks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type block_type NOT NULL,
    origin block_origin NOT NULL DEFAULT 'local',
    title text,
    description_md text,
    content_md text,
    source_url text,
    embed_html text,
    alt_text text,
    local_file_path text,
    thumb_file_path text,
    mime_type text,
    file_size_bytes bigint,
    width integer,
    height integer,
    linked_channel_id uuid REFERENCES channels(id) ON DELETE SET NULL,
    arena_block_id bigint UNIQUE,
    arena_source_url text,
    arena_snapshot_json jsonb,
    search_tsv tsvector GENERATED ALWAYS AS (
      setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
      setweight(to_tsvector('english', coalesce(description_md, '')), 'B') ||
      setweight(to_tsvector('english', coalesce(content_md, '')), 'C') ||
      setweight(to_tsvector('english', coalesce(alt_text, '')), 'D')
    ) STORED,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,

  `CREATE INDEX IF NOT EXISTS blocks_author_id_idx ON blocks(author_id);`,
  `CREATE INDEX IF NOT EXISTS blocks_type_idx ON blocks(type);`,
  `CREATE INDEX IF NOT EXISTS blocks_linked_channel_id_idx ON blocks(linked_channel_id);`,
  `CREATE INDEX IF NOT EXISTS blocks_updated_at_idx ON blocks(updated_at);`,
  `CREATE INDEX IF NOT EXISTS blocks_local_file_path_idx ON blocks(local_file_path);`,
  `CREATE INDEX IF NOT EXISTS blocks_thumb_file_path_idx ON blocks(thumb_file_path);`,
  `CREATE INDEX IF NOT EXISTS blocks_search_tsv_gin_idx ON blocks USING GIN (search_tsv);`,

  `CREATE TABLE IF NOT EXISTS connections (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    block_id uuid NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    connected_by_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    position double precision NOT NULL DEFAULT 0,
    is_pinned boolean NOT NULL DEFAULT false,
    arena_connection_id bigint UNIQUE,
    connected_at timestamptz NOT NULL DEFAULT now()
  );`,

  `CREATE UNIQUE INDEX IF NOT EXISTS connections_channel_block_unique_idx ON connections(channel_id, block_id);`,
  `CREATE INDEX IF NOT EXISTS connections_channel_position_idx ON connections(channel_id, position);`,
  `CREATE INDEX IF NOT EXISTS connections_block_id_idx ON connections(block_id);`,

  `CREATE TABLE IF NOT EXISTS comments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    block_id uuid NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body_md text NOT NULL,
    arena_comment_id bigint UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
  );`,

  `CREATE INDEX IF NOT EXISTS comments_block_id_idx ON comments(block_id);`,
  `CREATE INDEX IF NOT EXISTS comments_author_id_idx ON comments(author_id);`,

  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS protect_from_prune boolean NOT NULL DEFAULT false;`,

  `ALTER TABLE blocks ADD COLUMN IF NOT EXISTS sync_state sync_state NOT NULL DEFAULT 'local_only';`,
  `ALTER TABLE blocks ADD COLUMN IF NOT EXISTS local_verified_sha256 text;`,
  `ALTER TABLE blocks ADD COLUMN IF NOT EXISTS online_pruned_at timestamptz;`,
  `ALTER TABLE blocks ADD COLUMN IF NOT EXISTS protect_from_prune boolean NOT NULL DEFAULT false;`,
  `CREATE INDEX IF NOT EXISTS blocks_sync_state_idx ON blocks(sync_state);`,

  `ALTER TABLE connections ADD COLUMN IF NOT EXISTS sync_state sync_state NOT NULL DEFAULT 'local_only';`,
  `ALTER TABLE connections ADD COLUMN IF NOT EXISTS local_verified_sha256 text;`,
  `ALTER TABLE connections ADD COLUMN IF NOT EXISTS online_pruned_at timestamptz;`,
  `ALTER TABLE connections ADD COLUMN IF NOT EXISTS protect_from_prune boolean NOT NULL DEFAULT false;`,
  `CREATE INDEX IF NOT EXISTS connections_sync_state_idx ON connections(sync_state);`,

  `ALTER TABLE comments ADD COLUMN IF NOT EXISTS sync_state sync_state NOT NULL DEFAULT 'local_only';`,

  `CREATE TABLE IF NOT EXISTS arena_http_cache (
    cache_key text PRIMARY KEY,
    etag text,
    status_code integer NOT NULL DEFAULT 200,
    body_json jsonb NOT NULL,
    expires_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,

  `CREATE INDEX IF NOT EXISTS arena_http_cache_expires_at_idx ON arena_http_cache(expires_at);`,

  `CREATE TABLE IF NOT EXISTS sync_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    direction sync_direction NOT NULL,
    status sync_run_status NOT NULL DEFAULT 'queued',
    channels_synced integer NOT NULL DEFAULT 0,
    blocks_pulled integer NOT NULL DEFAULT 0,
    blocks_pushed integer NOT NULL DEFAULT 0,
    media_archived integer NOT NULL DEFAULT 0,
    error_summary text,
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
  );`,

  `CREATE INDEX IF NOT EXISTS sync_runs_user_started_idx ON sync_runs(user_id, started_at DESC);`,
  `CREATE INDEX IF NOT EXISTS sync_runs_status_idx ON sync_runs(status);`,

  `CREATE TABLE IF NOT EXISTS prune_audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    block_id uuid NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    arena_block_id bigint,
    arena_connection_id bigint,
    verified_sha256 text,
    online_count_before integer NOT NULL,
    online_count_after integer NOT NULL,
    pruned_at timestamptz NOT NULL DEFAULT now(),
    restored_at timestamptz
  );`,

  `CREATE INDEX IF NOT EXISTS prune_audit_log_user_pruned_idx ON prune_audit_log(user_id, pruned_at DESC);`,
  `CREATE INDEX IF NOT EXISTS prune_audit_log_block_channel_idx ON prune_audit_log(block_id, channel_id);`,

  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS discovery_half_life_days integer NOT NULL DEFAULT 14;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS discovery_cache_max_gb double precision NOT NULL DEFAULT 10;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS miniflux_enabled boolean NOT NULL DEFAULT false;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS miniflux_url text;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS miniflux_api_key_enc text;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS miniflux_last_synced_at timestamptz;`,

  `ALTER TABLE blocks ADD COLUMN IF NOT EXISTS discovery_last_shown_at timestamptz;`,
  `ALTER TABLE blocks ADD COLUMN IF NOT EXISTS discovery_seen_count integer NOT NULL DEFAULT 0;`,

  `CREATE TABLE IF NOT EXISTS discovery_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source discovery_source NOT NULL,
    external_id text NOT NULL,
    type block_type NOT NULL DEFAULT 'Link',
    title text,
    description_md text,
    content_md text,
    source_url text,
    author_name text,
    author_slug text,
    arena_block_id bigint,
    remote_thumb_url text,
    thumb_path text,
    thumb_bytes bigint NOT NULL DEFAULT 0,
    connections_count integer NOT NULL DEFAULT 0,
    published_at timestamptz NOT NULL DEFAULT now(),
    fetched_at timestamptz NOT NULL DEFAULT now(),
    last_shown_at timestamptz,
    seen_count integer NOT NULL DEFAULT 0,
    metadata_json jsonb
  );`,

  `CREATE UNIQUE INDEX IF NOT EXISTS discovery_items_source_external_unique_idx ON discovery_items(source, external_id);`,
  `CREATE INDEX IF NOT EXISTS discovery_items_source_published_idx ON discovery_items(source, published_at DESC);`,
  `CREATE INDEX IF NOT EXISTS discovery_items_lru_idx ON discovery_items(last_shown_at ASC NULLS FIRST, fetched_at ASC);`,

  `DO $$ BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION
    WHEN insufficient_privilege OR undefined_file OR feature_not_supported THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
      EXECUTE 'CREATE INDEX IF NOT EXISTS channels_title_trgm_idx ON channels USING GIN (title gin_trgm_ops)';
      EXECUTE 'CREATE INDEX IF NOT EXISTS blocks_title_trgm_idx ON blocks USING GIN (title gin_trgm_ops)';
      EXECUTE 'CREATE INDEX IF NOT EXISTS comments_body_trgm_idx ON comments USING GIN (body_md gin_trgm_ops)';
    END IF;
  END $$;`,

  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS sync_interval_minutes integer NOT NULL DEFAULT 15;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS prune_interval_minutes integer NOT NULL DEFAULT 15;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS auto_sync_new_channels boolean NOT NULL DEFAULT false;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS last_auto_sync_at timestamptz;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS last_auto_prune_at timestamptz;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS show_landing_splash boolean NOT NULL DEFAULT true;`,

  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS local_added_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,
  `ALTER TABLE blocks ADD COLUMN IF NOT EXISTS local_added_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,
  `ALTER TABLE connections ADD COLUMN IF NOT EXISTS local_added_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,

  `CREATE INDEX IF NOT EXISTS connections_connected_at_idx ON connections(connected_at DESC);`,
  `CREATE INDEX IF NOT EXISTS blocks_created_at_idx ON blocks(created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS users_lower_username_idx ON users(lower(username));`,
  `CREATE INDEX IF NOT EXISTS discovery_items_arena_block_id_idx ON discovery_items(arena_block_id);`,
  `CREATE INDEX IF NOT EXISTS arena_http_cache_key_prefix_idx ON arena_http_cache(cache_key text_pattern_ops);`,
  `CREATE INDEX IF NOT EXISTS channels_arena_slug_idx ON channels(arena_slug);`,
  `CREATE INDEX IF NOT EXISTS connections_channel_sync_state_idx ON connections(channel_id, sync_state);`,
  `CREATE INDEX IF NOT EXISTS users_avatar_path_idx ON users(avatar_path);`,
  `CREATE INDEX IF NOT EXISTS prune_audit_log_channel_id_idx ON prune_audit_log(channel_id);`,
  `CREATE TABLE IF NOT EXISTS dismissed_followed_channels (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    arena_channel_id bigint NOT NULL,
    dismissed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, arena_channel_id)
  );`,
  `CREATE INDEX IF NOT EXISTS dismissed_followed_channels_user_idx ON dismissed_followed_channels(user_id);`,
  `CREATE INDEX IF NOT EXISTS connections_channel_pin_pos_idx ON connections(channel_id, is_pinned DESC, position ASC, connected_at DESC);`,

  `DO $$ BEGIN
    CREATE TYPE arena_social_relation AS ENUM ('following', 'followers');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `DO $$ BEGIN
    CREATE TYPE arena_social_target_type AS ENUM ('User', 'Channel', 'Group');
  EXCEPTION
    WHEN duplicate_object THEN NULL;
  END $$;`,

  `CREATE TABLE IF NOT EXISTS arena_social_connections (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    relation arena_social_relation NOT NULL,
    target_type arena_social_target_type NOT NULL,
    arena_entity_id bigint NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    avatar_url text,
    bio_plain text,
    channel_count integer NOT NULL DEFAULT 0,
    follower_count integer NOT NULL DEFAULT 0,
    following_count integer NOT NULL DEFAULT 0,
    block_count integer NOT NULL DEFAULT 0,
    member_count integer NOT NULL DEFAULT 0,
    visibility channel_visibility,
    owner_slug text,
    owner_name text,
    arena_url text NOT NULL,
    synced_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS arena_social_conn_unique_idx ON arena_social_connections(user_id, relation, target_type, arena_entity_id);`,
  `CREATE INDEX IF NOT EXISTS arena_social_conn_user_rel_type_idx ON arena_social_connections(user_id, relation, target_type);`,
  `UPDATE connections AS c
   SET connected_by_id = ch.owner_id
   FROM channels AS ch,
        users AS ch_owner,
        users AS conn_actor
   WHERE c.channel_id = ch.id
     AND ch.owner_id = ch_owner.id
     AND c.connected_by_id = conn_actor.id
     AND ch.arena_channel_id IS NOT NULL
     AND c.sync_state IN ('synced', 'archived_local_only')
     AND ch.owner_id <> c.connected_by_id
     AND ch_owner.is_local_owner = false
     AND ch_owner.password_hash IS NULL
     AND (conn_actor.is_local_owner = true OR conn_actor.password_hash IS NOT NULL);`,
  `ALTER TABLE blocks ADD COLUMN IF NOT EXISTS blur_data_url text;`,
  `ALTER TABLE discovery_items ADD COLUMN IF NOT EXISTS blur_data_url text;`,
  `CREATE INDEX IF NOT EXISTS connections_channel_connected_idx ON connections(channel_id, connected_at DESC);`,
  `CREATE INDEX IF NOT EXISTS blocks_author_type_created_idx ON blocks(author_id, type, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS blocks_author_type_updated_idx ON blocks(author_id, type, updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS channels_owner_visibility_updated_idx ON channels(owner_id, visibility, updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS discovery_items_source_conn_pub_idx ON discovery_items(source, connections_count DESC, published_at DESC);`,
  `ALTER TABLE channels ADD COLUMN IF NOT EXISTS position_order_version integer NOT NULL DEFAULT 1;`,
  `UPDATE connections AS c
   SET position = -c.position
   FROM channels AS ch
   WHERE c.channel_id = ch.id
     AND ch.arena_channel_id IS NOT NULL
     AND ch.position_order_version < 2
     AND c.position > 0
     AND (c.arena_connection_id IS NOT NULL OR c.sync_state IN ('synced', 'archived_local_only'));`,
  `UPDATE channels SET position_order_version = 2 WHERE position_order_version < 2;`,
  `ALTER TABLE channels ALTER COLUMN position_order_version SET DEFAULT 2;`,
  `CREATE TABLE IF NOT EXISTS mirrored_groups (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    arena_group_id integer NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    description_md text,
    avatar_path text,
    owner_slug text,
    owner_name text,
    member_count integer NOT NULL DEFAULT 0,
    channel_count integer NOT NULL DEFAULT 0,
    bridge_sync_mode bridge_sync_mode NOT NULL DEFAULT 'pull_mirror',
    last_synced_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS mirrored_groups_user_arena_group_unique_idx ON mirrored_groups(user_id, arena_group_id);`,
  `CREATE INDEX IF NOT EXISTS mirrored_groups_user_slug_idx ON mirrored_groups(user_id, slug);`,
  `CREATE INDEX IF NOT EXISTS mirrored_groups_avatar_path_idx ON mirrored_groups(avatar_path);`,
  `CREATE TABLE IF NOT EXISTS mirrored_group_channels (
    mirrored_group_id uuid NOT NULL REFERENCES mirrored_groups(id) ON DELETE CASCADE,
    channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    added_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (mirrored_group_id, channel_id)
  );`,
  `CREATE INDEX IF NOT EXISTS mirrored_group_channels_channel_id_idx ON mirrored_group_channels(channel_id);`,

  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS media_storage_cap_gb double precision NOT NULL DEFAULT 10;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS auto_evict_non_owned_media boolean NOT NULL DEFAULT true;`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS non_owned_eviction_mode text NOT NULL DEFAULT 'delete_blocks';`,
  `ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS last_storage_eviction_at timestamptz;`,
];

/**
 * Ensures an idempotent default local owner user (`is_local_owner = true`) exists
 * so single-user self-hosting works immediately on first boot.
 */
export async function ensureDefaultLocalOwner(): Promise<User> {
  const existing = await db
    .select()
    .from(users)
    .where(eq(users.isLocalOwner, true))
    .limit(1);

  if (existing[0]) {
    return existing[0];
  }

  const rawUsername = process.env.LOCAL_OWNER_USERNAME?.trim() || "local";
  const username = rawUsername
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 64) || "local";
  const fullName =
    process.env.LOCAL_OWNER_FULL_NAME?.trim() || "Local Owner";

  await db
    .insert(users)
    .values({
      username,
      fullName,
      isLocalOwner: true,
    })
    .onConflictDoNothing();

  const [owner] = await db
    .select()
    .from(users)
    .where(eq(users.isLocalOwner, true))
    .limit(1);

  if (owner) {
    return owner;
  }

  const [byUsername] = await db
    .select()
    .from(users)
    .where(eq(users.username, username))
    .limit(1);

  if (!byUsername) {
    throw new Error("Failed to seed or locate default local owner user.");
  }

  return byUsername;
}

let migrationPromise: Promise<User> | null = null;

/**
 * Runs idempotent PostgreSQL 17 schema setup + default local owner seed.
 * Concurrent calls share the same in-flight promise.
 */
export async function runStartupMigration(): Promise<User> {
  if (!migrationPromise) {
    migrationPromise = (async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(7420193841)");
        for (const statement of STARTUP_DDL_STATEMENTS) {
          await client.query(statement);
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        migrationPromise = null;
        throw err;
      } finally {
        client.release();
      }

      try {
        return await ensureDefaultLocalOwner();
      } catch (err) {
        migrationPromise = null;
        throw err;
      }
    })();
  }
  return migrationPromise;
}

const isEvalMode =
  typeof process !== "undefined" &&
  Array.isArray(process.execArgv) &&
  process.execArgv.some(
    (arg) =>
      arg === "-e" ||
      arg === "--eval" ||
      arg === "-p" ||
      arg === "--print"
  );

const isDirectExecution =
  !isEvalMode &&
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === "string" &&
  /(?:^|[/\\])migrate\.(?:ts|cjs|mjs|js)$/.test(process.argv[1]);

if (isDirectExecution) {
  runStartupMigration()
    .then((owner) => {
      console.log(
        `[loc.al] PostgreSQL 17 migration complete. Local owner: @${owner.username} (${owner.id})`
      );
    })
    .catch((error) => {
      console.error("[loc.al] Migration failed:", error);
      process.exitCode = 1;
    })
    .finally(() => pool.end().catch(() => {}));
}
