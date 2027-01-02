export type AccountStatus = 'active' | 'expired' | 'suspended';
export type IntegrationStatus = 'not_configured' | 'synced' | 'pending_manual' | 'error';

export interface AdminUser {
  id: string;
  username: string;
  email?: string;
  role: 'admin';
  authMode: 'firebase' | 'env' | 'database';
}

export interface AuthStatus {
  authMode?: 'firebase' | 'env' | 'hybrid';
  envLoginEnabled?: boolean;
  needsSetup: boolean;
  envManaged: boolean;
  serverTime: string;
}

export interface Account {
  id: string;
  login: string;
  accountId: string;
  hasPassword: boolean;
  startDate: string;
  endDate: string;
  durationDays: number;
  status: AccountStatus;
  isExpiringSoon: boolean;
  remainingMs: number;
  notes: string;
  integrationStatus: IntegrationStatus;
  lastIntegrationSync: string | null;
  activeDevices?: number;
  maxDevices?: number;
  hasActiveAddonLink?: boolean;
  activeTokenPrefix?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DashboardStats {
  totalAccounts: number;
  activeAccounts: number;
  expiredAccounts: number;
  suspendedAccounts: number;
  expiringIn7Days: number;
  pendingManualBlock: number;
  unreadNotifications: number;
}

export interface AuditLog {
  id: string;
  eventType: string;
  actor: string;
  accountRefId: string | null;
  accountLogin: string | null;
  summary: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface SubscriptionHistoryItem {
  id: string;
  accountRefId: string | null;
  accountLogin: string;
  accountCode: string;
  action: string;
  durationDays: number | null;
  previousEndDate: string | null;
  newEndDate: string | null;
  performedBy: string;
  createdAt: string;
}

export interface WatchHistoryItem {
  id: string;
  accountRefId: string;
  mediaType: 'movie' | 'series' | 'other';
  contentId: string;
  title: string;
  season: number | null;
  episode: number | null;
  sourceKind: 'aio' | 'webdav';
  deviceLabel: string;
  clientIp?: string;
  watchedAt: string;
}

export interface ActiveDeviceItem {
  deviceHash: string;
  ip: string;
  userAgentShort: string;
  addonKinds: string[];
  requestCount: number;
  tokenPrefix: string;
  lastSeenAt: string;
}

export interface AppNotification {
  id: string;
  type: 'warning' | 'expired' | 'info' | 'integration';
  title: string;
  message: string;
  accountRefId: string | null;
  accountLogin: string | null;
  isRead: boolean;
  createdAt: string;
}

export type NuvioIntegrationMode = 'disabled' | 'supabase_admin' | 'custom_http';

export interface NuvioAdapterInfo {
  mode: NuvioIntegrationMode | 'misconfigured';
  source: 'env' | 'database' | 'none';
  configured: boolean;
  enabled: boolean;
  baseUrl: string;
  baseUrlHost: string | null;
  hasApiKey: boolean;
  hasWebhookSecret: boolean;
  timeoutMs: number;
  blockOnExpire: boolean;
  unblockOnRenew: boolean;
  rotatePasswordOnExpire: boolean;
  revokeAddonOnExpire: boolean;
  statusLabel: string;
  description: string;
  capabilities: {
    blockAccount: boolean;
    unblockAccount: boolean;
    syncAccount: boolean;
    healthCheck: boolean;
    rotatePassword: boolean;
  };
  requiredEnvVars: Array<{
    name: string;
    configured: boolean;
    purpose: string;
  }>;
  documentationNote: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface DashboardResponse {
  stats: DashboardStats;
  expiringAccounts: Account[];
  activeCountdowns?: Account[];
  latestExpiredAccount?: Account | null;
  recentLogs: AuditLog[];
  recentSubscriptions: SubscriptionHistoryItem[];
  integration: NuvioAdapterInfo;
  newlyExpiredCount: number;
  serverTime: string;
}

export type ApiKeyScope =
  | 'accounts:read'
  | 'accounts:write'
  | 'subscriptions:renew'
  | 'accounts:delete'
  | 'history:read';

export interface ApiKeyInfo {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  isActive: boolean;
  isRevoked: boolean;
  isExpired: boolean;
  expiresAt: string | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  requestCount: number;
  createdBy: string;
  createdAt: string;
  revokedAt: string | null;
}

export interface AddonLinkInfo {
  accountRefId: string;
  login: string;
  accountId: string;
  accountStatus: AccountStatus;
  endDate: string;
  hasToken: boolean;
  isActive: boolean;
  isRevoked: boolean;
  tokenPrefix: string | null;
  lastAccessedAt: string | null;
  accessCount: number;
  createdAt: string | null;
  revokedAt: string | null;
}

export interface ProxiedAddon {
  id: string;
  name: string;
  upstreamManifestUrl: string;
  upstreamHost: string;
  isEnabled: boolean;
  sortOrder?: number;
  lastStatus: 'ok' | 'error' | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProxyAddonLink {
  proxyId: string;
  name: string;
  manifestUrl: string;
}

export interface IptvPlaylist {
  id: string;
  name: string;
  sourceType: 'm3u_url' | 'm3u_text' | 'manual' | 'xtream';
  sourceUrl: string | null;
  sourceHost: string;
  epgUrl: string | null;
  isEnabled: boolean;
  channelCount: number;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface IptvEpgProgramme {
  title: string;
  start: string;
  stop: string;
}

export interface IptvEpgStatus {
  playlistId: string;
  playlistName: string;
  isEnabled: boolean;
  epgUrl: string;
  loaded: boolean;
  lastUpdatedAt: string | null;
  lastError: string | null;
  channelCount: number;
  programmeCount: number;
  fetching: boolean;
}

export interface IptvChannel {
  id: string;
  playlistId: string;
  name: string;
  groupTitle: string;
  logoUrl: string;
  tvgId: string;
  streamUrl: string;
  sortOrder: number;
  isEnabled: boolean;
  createdAt: string;
  epgNow?: IptvEpgProgramme | null;
  epgNext?: IptvEpgProgramme | null;
}

export interface IptvSummary {
  totalPlaylists: number;
  enabledPlaylists: number;
  totalChannels: number;
  enabledChannels: number;
  groups: Array<{ name: string; count: number }>;
}

export interface VodLibrary {
  id: string;
  name: string;
  sourceType: 'm3u_url' | 'm3u_text' | 'manual';
  sourceUrl: string | null;
  sourceHost: string;
  isEnabled: boolean;
  movieCount: number;
  seriesCount: number;
  episodeCount: number;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface VodItem {
  id: string;
  libraryId: string;
  type: 'movie' | 'series';
  title: string;
  groupTitle: string;
  genres: string;
  description: string;
  posterUrl: string;
  year: string;
  rating: string;
  imdbId: string;
  tmdbId: string;
  director: string;
  castList: string;
  audioInfo: string;
  videoInfo: string;
  durationSec: number;
  streamUrl: string;
  episodeCount: number;
  isEnabled: boolean;
  createdAt: string;
}

export interface VodSummary {
  totalLibraries: number;
  enabledLibraries: number;
  totalMovies: number;
  totalSeries: number;
  totalEpisodes: number;
  enabledMovies: number;
  enabledSeries: number;
  movieGroups: Array<{ name: string; count: number }>;
  seriesGroups: Array<{ name: string; count: number }>;
}

export interface TmdbItem {
  id: string;
  tmdbId: number;
  imdbId: string | null;
  type: 'movie' | 'series';
  name: string;
  poster: string;
  background: string;
  description: string;
  releaseInfo: string;
  imdbRating: string;
  genres: string[];
}

export interface TmdbBuiltInCatalog {
  id: string;
  type: 'movie' | 'series';
  kind: 'trending' | 'top_rated' | 'now_playing' | 'popular';
  name: string;
  description: string;
  supportsGenre: boolean;
  supportsSearch: boolean;
}

export interface TmdbCustomList {
  id: string;
  name: string;
  description: string;
  tmdbListId: string;
  contentType: 'movie' | 'series' | 'both';
  isEnabled: boolean;
  sortOrder: number;
  itemCount: number;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export type TorboxPolishTag = 'lektor' | 'dubbing' | 'napisy' | 'pl' | 'none';

export interface TorboxAccountStatus {
  configured: boolean;
  reachable: boolean;
  message: string;
  planCode: number | null;
  planLabel: string;
  isSubscribed: boolean;
  premiumExpiresAt: string | null;
  totalDownloadedBytes: number;
  cooldownUntil: string | null;
  accountHint: string | null;
  activeTorrentsCount: number;
  plReadyCount: number;
  tmdbConfigured?: boolean;
}

export interface TorboxFileEntry {
  id: number;
  name: string;
  shortName: string;
  sizeBytes: number;
  isVideo: boolean;
  isSubtitle: boolean;
  isPolishSubtitle: boolean;
  polishTag: TorboxPolishTag;
  season: number | null;
  episode: number | null;
}

export interface TorboxTorrentItem {
  id: number;
  hash: string;
  name: string;
  displayTitle?: string;
  sizeBytes: number;
  downloadState: string;
  downloadFinished: boolean;
  cached: boolean;
  progress: number;
  createdAt: string;
  polishTag: TorboxPolishTag;
  polishTags: TorboxPolishTag[];
  polishLabel: string;
  qualityLabel: string;
  resolutionRank: number;
  videoFiles: TorboxFileEntry[];
  subtitleFiles: TorboxFileEntry[];
  hasPolishSubtitleFile: boolean;
}

export interface TorboxSearchCandidate {
  source: 'library' | 'external';
  id: string;
  torrentId?: number;
  fileId?: number;
  hash: string;
  title: string;
  fileName: string;
  sizeBytes: number;
  cached: boolean;
  ready: boolean;
  seeders: number | null;
  tracker: string;
  polishTag: TorboxPolishTag;
  polishTags: TorboxPolishTag[];
  polishLabel: string;
  qualityLabel: string;
  resolutionRank: number;
  hasPolishSubtitleFile: boolean;
  season: number | null;
  episode: number | null;
}

export interface TorboxDuplicateGroup {
  key: string;
  displayTitle: string;
  keep: TorboxTorrentItem;
  duplicates: TorboxTorrentItem[];
}

export interface TorboxListLockStatus {
  isLocked: boolean;
  expiresAt: string | null;
  reason: string;
  updatedAt: string;
  updatedBy: string;
  effectivelyLocked: boolean;
  lockReason: 'manual' | 'expired' | null;
  remainingMs: number | null;
  message: string;
}

export interface DebridlinkAccountStatus {
  configured: boolean;
  reachable: boolean;
  message: string;
  accountType: number | null;
  planLabel: string;
  isPremium: boolean;
  premiumExpiresAt: string | null;
  points: number;
  accountHint: string | null;
  activeTorrentsCount: number;
  plReadyCount: number;
}

export interface DebridlinkFileEntry {
  id: string;
  name: string;
  shortName: string;
  sizeBytes: number;
  isVideo: boolean;
  isSubtitle: boolean;
  isPolishSubtitle: boolean;
  polishTag: TorboxPolishTag;
  season: number | null;
  episode: number | null;
  hasDownloadUrl: boolean;
}

export interface DebridlinkTorrentItem {
  id: string;
  hash: string;
  name: string;
  sizeBytes: number;
  downloadFinished: boolean;
  progress: number;
  createdAt: string;
  polishTag: TorboxPolishTag;
  polishTags: TorboxPolishTag[];
  polishLabel: string;
  qualityLabel: string;
  resolutionRank: number;
  videoFiles: DebridlinkFileEntry[];
  subtitleFiles: DebridlinkFileEntry[];
  hasPolishSubtitleFile: boolean;
}

export interface WebdavServer {
  id: string;
  name: string;
  baseUrl: string;
  host: string;
  username: string;
  hasPassword: boolean;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WebdavEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  lastModified: string;
  contentType: string;
}

export type GeneratorRecordStatus = 'pending' | 'created' | 'inactive';

export interface GeneratorRecordItem {
  id: string;
  login: string;
  accountId: string;
  email: string;
  password: string;
  status: GeneratorRecordStatus;
  savedAccountRefId: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface JellyfinServer {
  id: string;
  name: string;
  baseUrl: string;
  host: string;
  username: string;
  hasPassword: boolean;
  hasAccessToken: boolean;
  hasAuth: boolean;
  userId: string;
  serverName: string;
  serverVersion: string;
  productName: string;
  includeLiveTv: boolean;
  includeMovies: boolean;
  includeSeries: boolean;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface JellyfinMediaEntry {
  id: string;
  serverId: string;
  serverName: string;
  kind: 'live' | 'movie' | 'series';
  title: string;
  groupTitle: string;
  channelNumber: string;
  hasImage: boolean;
  year: string;
  overview?: string;
  seriesName: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
}

export interface JellyfinViewInfo {
  id: string;
  name: string;
  collectionType: string;
}

export type ActiveTab =
  | 'dashboard'
  | 'accounts'
  | 'generator'
  | 'history'
  | 'notifications'
  | 'tools'
  | 'webdav'
  | 'iptv'
  | 'vod'
  | 'torbox'
  | 'jellyfin'
  | 'addon'
  | 'api'
  | 'integration'
  | 'settings';
