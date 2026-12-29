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
  authMode?: 'firebase';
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
  sourceType: 'm3u_url' | 'm3u_text' | 'manual';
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
  sourceType: 'm3u_url' | 'manual';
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

export type ActiveTab =
  | 'dashboard'
  | 'accounts'
  | 'history'
  | 'notifications'
  | 'iptv'
  | 'vod'
  | 'api'
  | 'addon'
  | 'integration'
  | 'settings';
