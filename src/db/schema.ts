import {
  boolean,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  role: text('role').notNull().default('admin'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    login: text('login').notNull().unique(),
    accountId: text('account_id').notNull().unique(),
    passwordHash: text('password_hash'),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    durationDays: integer('duration_days').notNull(),
    status: text('status').notNull().default('active'), // 'active' | 'expired' | 'suspended'
    notes: text('notes').notNull().default(''),
    integrationStatus: text('integration_status').notNull().default('not_configured'),
    lastIntegrationSync: text('last_integration_sync'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_accounts_status').on(table.status),
    index('idx_accounts_end_date').on(table.endDate),
  ],
);

export const subscriptionHistory = pgTable(
  'subscription_history',
  {
    id: text('id').primaryKey(),
    accountRefId: text('account_ref_id').references(() => accounts.id, { onDelete: 'set null' }),
    accountLogin: text('account_login').notNull(),
    accountCode: text('account_code').notNull(),
    action: text('action').notNull(),
    durationDays: integer('duration_days'),
    previousEndDate: text('previous_end_date'),
    newEndDate: text('new_end_date'),
    performedBy: text('performed_by').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_subscription_history_created_at').on(table.createdAt)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    eventType: text('event_type').notNull(),
    actor: text('actor').notNull(),
    accountRefId: text('account_ref_id').references(() => accounts.id, { onDelete: 'set null' }),
    accountLogin: text('account_login'),
    summary: text('summary').notNull(),
    detailsJson: text('details_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_audit_logs_created_at').on(table.createdAt)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(), // 'warning' | 'expired' | 'info' | 'integration'
    title: text('title').notNull(),
    message: text('message').notNull(),
    accountRefId: text('account_ref_id').references(() => accounts.id, { onDelete: 'set null' }),
    accountLogin: text('account_login'),
    isRead: boolean('is_read').notNull().default(false),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_notifications_unread').on(table.isRead, table.createdAt)],
);

export const apiKeys = pgTable(
  'api_keys',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    scopesJson: text('scopes_json').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    expiresAt: text('expires_at'),
    lastUsedAt: text('last_used_at'),
    lastUsedIp: text('last_used_ip'),
    requestCount: integer('request_count').notNull().default(0),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    revokedAt: text('revoked_at'),
  },
  (table) => [index('idx_api_keys_active').on(table.isActive, table.createdAt)],
);

export const integrationSettings = pgTable('integration_settings', {
  id: text('id').primaryKey(), // 'nuvio'
  mode: text('mode').notNull().default('disabled'), // 'disabled' | 'supabase_admin' | 'custom_http'
  baseUrl: text('base_url').notNull().default(''),
  apiKey: text('api_key').notNull().default(''),
  webhookSecret: text('webhook_secret').notNull().default(''),
  timeoutMs: integer('timeout_ms').notNull().default(8000),
  blockOnExpire: boolean('block_on_expire').notNull().default(true),
  unblockOnRenew: boolean('unblock_on_renew').notNull().default(true),
  rotatePasswordOnExpire: boolean('rotate_password_on_expire').notNull().default(false),
  revokeAddonOnExpire: boolean('revoke_addon_on_expire').notNull().default(false),
  updatedBy: text('updated_by').notNull().default(''),
  updatedAt: text('updated_at').notNull(),
});

export const addonTokens = pgTable(
  'addon_tokens',
  {
    id: text('id').primaryKey(),
    accountRefId: text('account_ref_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    tokenPrefix: text('token_prefix').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    encryptedToken: text('encrypted_token'),
    isActive: boolean('is_active').notNull().default(true),
    lastAccessedAt: text('last_accessed_at'),
    accessCount: integer('access_count').notNull().default(0),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    revokedAt: text('revoked_at'),
  },
  (table) => [index('idx_addon_tokens_account_ref').on(table.accountRefId)],
);

export const proxiedAddons = pgTable(
  'proxied_addons',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    upstreamManifestUrl: text('upstream_manifest_url').notNull(),
    isEnabled: boolean('is_enabled').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    lastStatus: text('last_status'), // 'ok' | 'error' | null
    lastCheckedAt: text('last_checked_at'),
    lastError: text('last_error'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_proxied_addons_enabled').on(table.isEnabled, table.createdAt)],
);

export const appSettings = pgTable('app_settings', {
  id: text('id').primaryKey(), // 'default'
  addonPublicUrl: text('addon_public_url').notNull().default(''),
  updatedBy: text('updated_by').notNull().default(''),
  updatedAt: text('updated_at').notNull(),
});

export const iptvPlaylists = pgTable(
  'iptv_playlists',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    sourceType: text('source_type').notNull(), // 'm3u_url' | 'm3u_text' | 'manual'
    sourceUrl: text('source_url'),
    epgUrl: text('epg_url'),
    isEnabled: boolean('is_enabled').notNull().default(true),
    channelCount: integer('channel_count').notNull().default(0),
    lastSyncedAt: text('last_synced_at'),
    lastSyncError: text('last_sync_error'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_iptv_playlists_enabled').on(table.isEnabled, table.createdAt)],
);

export const iptvChannels = pgTable(
  'iptv_channels',
  {
    id: text('id').primaryKey(),
    playlistId: text('playlist_id')
      .notNull()
      .references(() => iptvPlaylists.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    groupTitle: text('group_title').notNull().default('Ogólne'),
    logoUrl: text('logo_url').notNull().default(''),
    tvgId: text('tvg_id').notNull().default(''),
    streamUrl: text('stream_url').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isEnabled: boolean('is_enabled').notNull().default(true),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_iptv_channels_playlist_order').on(table.playlistId, table.sortOrder),
    index('idx_iptv_channels_group').on(table.groupTitle),
  ],
);

export const vodLibraries = pgTable(
  'vod_libraries',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    sourceType: text('source_type').notNull(), // 'm3u_url' | 'manual'
    sourceUrl: text('source_url'),
    isEnabled: boolean('is_enabled').notNull().default(true),
    movieCount: integer('movie_count').notNull().default(0),
    seriesCount: integer('series_count').notNull().default(0),
    episodeCount: integer('episode_count').notNull().default(0),
    lastSyncedAt: text('last_synced_at'),
    lastSyncError: text('last_sync_error'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_vod_libraries_enabled').on(table.isEnabled, table.createdAt)],
);

export const vodItems = pgTable(
  'vod_items',
  {
    id: text('id').primaryKey(),
    libraryId: text('library_id')
      .notNull()
      .references(() => vodLibraries.id, { onDelete: 'cascade' }),
    externalKey: text('external_key').notNull(),
    type: text('type').notNull(), // 'movie' | 'series'
    title: text('title').notNull(),
    groupTitle: text('group_title').notNull().default('Inne'),
    genres: text('genres').notNull().default(''),
    description: text('description').notNull().default(''),
    posterUrl: text('poster_url').notNull().default(''),
    year: text('year').notNull().default(''),
    rating: text('rating').notNull().default(''),
    imdbId: text('imdb_id').notNull().default(''),
    tmdbId: text('tmdb_id').notNull().default(''),
    director: text('director').notNull().default(''),
    castList: text('cast_list').notNull().default(''),
    audioInfo: text('audio_info').notNull().default(''),
    videoInfo: text('video_info').notNull().default(''),
    durationSec: integer('duration_sec').notNull().default(0),
    streamUrl: text('stream_url').notNull().default(''), // used for movies
    episodeCount: integer('episode_count').notNull().default(0),
    addedTs: integer('added_ts').notNull().default(0),
    isEnabled: boolean('is_enabled').notNull().default(true),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_vod_items_library_type').on(table.libraryId, table.type),
    index('idx_vod_items_type_group').on(table.type, table.groupTitle),
    index('idx_vod_items_title').on(table.title),
  ],
);

export const vodEpisodes = pgTable(
  'vod_episodes',
  {
    id: text('id').primaryKey(),
    libraryId: text('library_id')
      .notNull()
      .references(() => vodLibraries.id, { onDelete: 'cascade' }),
    seriesItemId: text('series_item_id')
      .notNull()
      .references(() => vodItems.id, { onDelete: 'cascade' }),
    season: integer('season').notNull().default(1),
    episode: integer('episode').notNull().default(1),
    title: text('title').notNull(),
    thumbnailUrl: text('thumbnail_url').notNull().default(''),
    durationSec: integer('duration_sec').notNull().default(0),
    streamUrl: text('stream_url').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_vod_episodes_series_order').on(table.seriesItemId, table.season, table.episode),
    index('idx_vod_episodes_library').on(table.libraryId),
  ],
);

export const tmdbCustomLists = pgTable(
  'tmdb_custom_lists',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    tmdbListId: text('tmdb_list_id').notNull(),
    contentType: text('content_type').notNull().default('movie'), // 'movie' | 'series' | 'both'
    isEnabled: boolean('is_enabled').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    itemCount: integer('item_count').notNull().default(0),
    lastSyncedAt: text('last_synced_at'),
    lastSyncError: text('last_sync_error'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_tmdb_custom_lists_enabled').on(table.isEnabled, table.sortOrder)],
);

export const channelGroupPrefs = pgTable(
  'channel_group_prefs',
  {
    id: text('id').primaryKey(),
    scope: text('scope').notNull(), // 'iptv' | 'vod_movie' | 'vod_series'
    groupName: text('group_name').notNull(),
    isHidden: boolean('is_hidden').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_channel_group_prefs_scope').on(table.scope, table.sortOrder)],
);

export const iptvFavorites = pgTable('iptv_favorites', {
  channelId: text('channel_id')
    .primaryKey()
    .references(() => iptvChannels.id, { onDelete: 'cascade' }),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull(),
});

export const accountLimits = pgTable('account_limits', {
  accountRefId: text('account_ref_id')
    .primaryKey()
    .references(() => accounts.id, { onDelete: 'cascade' }),
  maxDevices: integer('max_devices').notNull().default(0), // 0 = unlimited
  updatedAt: text('updated_at').notNull(),
});

export const accountDeviceSessions = pgTable(
  'account_device_sessions',
  {
    id: text('id').primaryKey(),
    accountRefId: text('account_ref_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    tokenPrefix: text('token_prefix').notNull(),
    deviceHash: text('device_hash').notNull(),
    addonKind: text('addon_kind').notNull(), // 'account' | 'iptv' | 'vod' | 'tmdb' | 'torbox' | 'subtitles' | 'trakt' | 'xtream'
    userAgentShort: text('user_agent_short').notNull().default('Nuvio'),
    lastIp: text('last_ip').notNull().default(''),
    requestCount: integer('request_count').notNull().default(1),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (table) => [
    index('idx_device_sessions_account_seen').on(table.accountRefId, table.lastSeenAt),
    index('idx_device_sessions_last_seen').on(table.lastSeenAt),
  ],
);

export const alertSettings = pgTable('alert_settings', {
  id: text('id').primaryKey(), // 'default'
  daysBeforeExpiry: integer('days_before_expiry').notNull().default(3),
  notifyTelegram: boolean('notify_telegram').notNull().default(false),
  notifyDiscord: boolean('notify_discord').notNull().default(false),
  notifyEmail: boolean('notify_email').notNull().default(false),
  alertOnEpgError: boolean('alert_on_epg_error').notNull().default(true),
  alertOnTorboxExpiry: boolean('alert_on_torbox_expiry').notNull().default(true),
  lastSentSummaryJson: text('last_sent_summary_json').notNull().default('{}'),
  updatedAt: text('updated_at').notNull(),
});

export const accountWatchHistory = pgTable(
  'account_watch_history',
  {
    id: text('id').primaryKey(),
    accountRefId: text('account_ref_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    mediaType: text('media_type').notNull(), // 'movie' | 'series' | 'other'
    contentId: text('content_id').notNull(),
    title: text('title').notNull(),
    season: integer('season'),
    episode: integer('episode'),
    sourceKind: text('source_kind').notNull(), // 'aio' | 'webdav'
    deviceLabel: text('device_label').notNull().default('Nuvio'),
    clientIp: text('client_ip').notNull().default(''),
    watchedAt: text('watched_at').notNull(),
  },
  (table) => [
    index('idx_watch_history_account_time').on(table.accountRefId, table.watchedAt),
    index('idx_watch_history_time').on(table.watchedAt),
  ],
);

export const generatorRecords = pgTable(
  'generator_records',
  {
    id: text('id').primaryKey(),
    login: text('login').notNull().unique(),
    accountId: text('account_id').notNull().unique(),
    email: text('email').notNull().default(''),
    encryptedPassword: text('encrypted_password').notNull(),
    status: text('status').notNull().default('pending'), // 'pending' | 'created' | 'inactive'
    savedAccountRefId: text('saved_account_ref_id'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_generator_records_created_at').on(table.createdAt),
    index('idx_generator_records_status').on(table.status),
  ],
);

export type UserRecord = typeof users.$inferSelect;
export type AccountRecord = typeof accounts.$inferSelect;
export type SubscriptionHistoryRecord = typeof subscriptionHistory.$inferSelect;
export type AuditLogRecord = typeof auditLogs.$inferSelect;
export type NotificationRecord = typeof notifications.$inferSelect;
export type ApiKeyRecord = typeof apiKeys.$inferSelect;
export type IntegrationSettingsRecord = typeof integrationSettings.$inferSelect;
export type AddonTokenRecord = typeof addonTokens.$inferSelect;
export type ProxiedAddonRecord = typeof proxiedAddons.$inferSelect;
export type AppSettingsRecord = typeof appSettings.$inferSelect;
export type IptvPlaylistRecord = typeof iptvPlaylists.$inferSelect;
export type IptvChannelRecord = typeof iptvChannels.$inferSelect;
export type VodLibraryRecord = typeof vodLibraries.$inferSelect;
export type VodItemRecord = typeof vodItems.$inferSelect;
export type VodEpisodeRecord = typeof vodEpisodes.$inferSelect;
export type TmdbCustomListRecord = typeof tmdbCustomLists.$inferSelect;
export type ChannelGroupPrefRecord = typeof channelGroupPrefs.$inferSelect;
export type IptvFavoriteRecord = typeof iptvFavorites.$inferSelect;
export type AccountLimitRecord = typeof accountLimits.$inferSelect;
export type AccountDeviceSessionRecord = typeof accountDeviceSessions.$inferSelect;
export type AlertSettingsRecord = typeof alertSettings.$inferSelect;
export type AccountWatchHistoryRecord = typeof accountWatchHistory.$inferSelect;
export type GeneratorRecord = typeof generatorRecords.$inferSelect;
