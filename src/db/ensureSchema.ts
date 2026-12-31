import { sql } from 'drizzle-orm';
import { db } from './index.ts';

const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    uid TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'admin',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    login TEXT NOT NULL UNIQUE,
    account_id TEXT NOT NULL UNIQUE,
    password_hash TEXT,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    duration_days INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    notes TEXT NOT NULL DEFAULT '',
    integration_status TEXT NOT NULL DEFAULT 'not_configured',
    last_integration_sync TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_accounts_status ON accounts (status)`,
  `CREATE INDEX IF NOT EXISTS idx_accounts_end_date ON accounts (end_date)`,
  `CREATE TABLE IF NOT EXISTS subscription_history (
    id TEXT PRIMARY KEY,
    account_ref_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    account_login TEXT NOT NULL,
    account_code TEXT NOT NULL,
    action TEXT NOT NULL,
    duration_days INTEGER,
    previous_end_date TEXT,
    new_end_date TEXT,
    performed_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_subscription_history_created_at ON subscription_history (created_at)`,
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    actor TEXT NOT NULL,
    account_ref_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    account_login TEXT,
    summary TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at)`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    account_ref_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
    account_login TEXT,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications (is_read, created_at)`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    key_prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes_json TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    expires_at TEXT,
    last_used_at TEXT,
    last_used_ip TEXT,
    request_count INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_api_keys_active ON api_keys (is_active, created_at)`,
  `CREATE TABLE IF NOT EXISTS integration_settings (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'disabled',
    base_url TEXT NOT NULL DEFAULT '',
    api_key TEXT NOT NULL DEFAULT '',
    webhook_secret TEXT NOT NULL DEFAULT '',
    timeout_ms INTEGER NOT NULL DEFAULT 8000,
    block_on_expire BOOLEAN NOT NULL DEFAULT TRUE,
    unblock_on_renew BOOLEAN NOT NULL DEFAULT TRUE,
    rotate_password_on_expire BOOLEAN NOT NULL DEFAULT FALSE,
    revoke_addon_on_expire BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS addon_tokens (
    id TEXT PRIMARY KEY,
    account_ref_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    token_prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_accessed_at TEXT,
    access_count INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_addon_tokens_account_ref ON addon_tokens (account_ref_id)`,
  `CREATE TABLE IF NOT EXISTS proxied_addons (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    upstream_manifest_url TEXT NOT NULL,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    last_status TEXT,
    last_checked_at TEXT,
    last_error TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_proxied_addons_enabled ON proxied_addons (is_enabled, created_at)`,
  `CREATE TABLE IF NOT EXISTS app_settings (
    id TEXT PRIMARY KEY,
    addon_public_url TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS iptv_playlists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_url TEXT,
    epg_url TEXT,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    channel_count INTEGER NOT NULL DEFAULT 0,
    last_synced_at TEXT,
    last_sync_error TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_iptv_playlists_enabled ON iptv_playlists (is_enabled, created_at)`,
  `CREATE TABLE IF NOT EXISTS iptv_channels (
    id TEXT PRIMARY KEY,
    playlist_id TEXT NOT NULL REFERENCES iptv_playlists(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    group_title TEXT NOT NULL DEFAULT 'Ogólne',
    logo_url TEXT NOT NULL DEFAULT '',
    tvg_id TEXT NOT NULL DEFAULT '',
    stream_url TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_iptv_channels_playlist_order ON iptv_channels (playlist_id, sort_order)`,
  `CREATE INDEX IF NOT EXISTS idx_iptv_channels_group ON iptv_channels (group_title)`,
  `CREATE TABLE IF NOT EXISTS vod_libraries (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_url TEXT,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    movie_count INTEGER NOT NULL DEFAULT 0,
    series_count INTEGER NOT NULL DEFAULT 0,
    episode_count INTEGER NOT NULL DEFAULT 0,
    last_synced_at TEXT,
    last_sync_error TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_vod_libraries_enabled ON vod_libraries (is_enabled, created_at)`,
  `CREATE TABLE IF NOT EXISTS vod_items (
    id TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES vod_libraries(id) ON DELETE CASCADE,
    external_key TEXT NOT NULL,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    group_title TEXT NOT NULL DEFAULT 'Inne',
    genres TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    poster_url TEXT NOT NULL DEFAULT '',
    year TEXT NOT NULL DEFAULT '',
    rating TEXT NOT NULL DEFAULT '',
    imdb_id TEXT NOT NULL DEFAULT '',
    tmdb_id TEXT NOT NULL DEFAULT '',
    director TEXT NOT NULL DEFAULT '',
    cast_list TEXT NOT NULL DEFAULT '',
    audio_info TEXT NOT NULL DEFAULT '',
    video_info TEXT NOT NULL DEFAULT '',
    duration_sec INTEGER NOT NULL DEFAULT 0,
    stream_url TEXT NOT NULL DEFAULT '',
    episode_count INTEGER NOT NULL DEFAULT 0,
    added_ts INTEGER NOT NULL DEFAULT 0,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_vod_items_library_type ON vod_items (library_id, type)`,
  `CREATE INDEX IF NOT EXISTS idx_vod_items_type_group ON vod_items (type, group_title)`,
  `CREATE INDEX IF NOT EXISTS idx_vod_items_title ON vod_items (title)`,
  `CREATE TABLE IF NOT EXISTS vod_episodes (
    id TEXT PRIMARY KEY,
    library_id TEXT NOT NULL REFERENCES vod_libraries(id) ON DELETE CASCADE,
    series_item_id TEXT NOT NULL REFERENCES vod_items(id) ON DELETE CASCADE,
    season INTEGER NOT NULL DEFAULT 1,
    episode INTEGER NOT NULL DEFAULT 1,
    title TEXT NOT NULL,
    thumbnail_url TEXT NOT NULL DEFAULT '',
    duration_sec INTEGER NOT NULL DEFAULT 0,
    stream_url TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_vod_episodes_series_order ON vod_episodes (series_item_id, season, episode)`,
  `CREATE INDEX IF NOT EXISTS idx_vod_episodes_library ON vod_episodes (library_id)`,
  `CREATE TABLE IF NOT EXISTS tmdb_custom_lists (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    tmdb_list_id TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'movie',
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    item_count INTEGER NOT NULL DEFAULT 0,
    last_synced_at TEXT,
    last_sync_error TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_tmdb_custom_lists_enabled ON tmdb_custom_lists (is_enabled, sort_order)`,
  `CREATE TABLE IF NOT EXISTS channel_group_prefs (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    group_name TEXT NOT NULL,
    is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_channel_group_prefs_scope ON channel_group_prefs (scope, sort_order)`,
  `CREATE TABLE IF NOT EXISTS iptv_favorites (
    channel_id TEXT PRIMARY KEY REFERENCES iptv_channels(id) ON DELETE CASCADE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS account_limits (
    account_ref_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    max_devices INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS account_device_sessions (
    id TEXT PRIMARY KEY,
    account_ref_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    token_prefix TEXT NOT NULL,
    device_hash TEXT NOT NULL,
    addon_kind TEXT NOT NULL,
    user_agent_short TEXT NOT NULL DEFAULT 'Nuvio',
    request_count INTEGER NOT NULL DEFAULT 1,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_device_sessions_account_seen ON account_device_sessions (account_ref_id, last_seen_at)`,
  `CREATE INDEX IF NOT EXISTS idx_device_sessions_last_seen ON account_device_sessions (last_seen_at)`,
  `CREATE TABLE IF NOT EXISTS alert_settings (
    id TEXT PRIMARY KEY,
    days_before_expiry INTEGER NOT NULL DEFAULT 3,
    notify_telegram BOOLEAN NOT NULL DEFAULT FALSE,
    notify_discord BOOLEAN NOT NULL DEFAULT FALSE,
    notify_email BOOLEAN NOT NULL DEFAULT FALSE,
    alert_on_epg_error BOOLEAN NOT NULL DEFAULT TRUE,
    alert_on_torbox_expiry BOOLEAN NOT NULL DEFAULT TRUE,
    last_sent_summary_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  )`,
];

const REQUIRED_TABLES = [
  'users',
  'accounts',
  'subscription_history',
  'audit_logs',
  'notifications',
  'api_keys',
  'integration_settings',
  'addon_tokens',
  'proxied_addons',
  'app_settings',
  'iptv_playlists',
  'iptv_channels',
  'vod_libraries',
  'vod_items',
  'vod_episodes',
  'tmdb_custom_lists',
  'channel_group_prefs',
  'iptv_favorites',
  'account_limits',
  'account_device_sessions',
  'alert_settings',
];

let schemaEnsurePromise: Promise<void> | null = null;

export async function ensureDatabaseSchema(): Promise<void> {
  if (!schemaEnsurePromise) {
    schemaEnsurePromise = (async () => {
      try {
        const result = await db.execute<{ table_name: string }>(
          sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
        );
        const existing = new Set((result.rows ?? []).map((r) => String(r.table_name)));
        const missing = REQUIRED_TABLES.filter((t) => !existing.has(t));
        if (missing.length === 0) {
          return;
        }
      } catch {
        // Fall through to CREATE TABLE IF NOT EXISTS below
      }

      for (const statement of SCHEMA_STATEMENTS) {
        await db.execute(sql.raw(statement));
      }
    })().catch((err) => {
      schemaEnsurePromise = null;
      throw err;
    });
  }
  return schemaEnsurePromise;
}
