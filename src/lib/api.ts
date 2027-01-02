import type {
  Account,
  ActiveDeviceItem,
  AddonLinkInfo,
  AdminUser,
  ApiKeyInfo,
  ApiKeyScope,
  AppNotification,
  AuditLog,
  AuthStatus,
  DashboardResponse,
  DashboardStats,
  DebridlinkAccountStatus,
  DebridlinkTorrentItem,
  GeneratorRecordItem,
  GeneratorRecordStatus,
  IptvChannel,
  IptvPlaylist,
  IptvSummary,
  NuvioAdapterInfo,
  ProxiedAddon,
  ProxyAddonLink,
  SubscriptionHistoryItem,
  TmdbBuiltInCatalog,
  TmdbCustomList,
  TorboxAccountStatus,
  TorboxDuplicateGroup,
  TorboxListLockStatus,
  TorboxSearchCandidate,
  TorboxTorrentItem,
  VodItem,
  VodLibrary,
  VodSummary,
  WatchHistoryItem,
  WebdavEntry,
  WebdavServer,
} from '../types';
import { getFirebaseIdToken } from './firebase';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let onUnauthorizedCallback: (() => void) | null = null;
let envSessionToken: string | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorizedCallback = handler;
}

export function setEnvSessionToken(token: string | null): void {
  envSessionToken = token;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'NuvioAdmin');

  const isPublicAuth =
    path === '/api/auth/status' || path === '/api/auth/login' || path === '/api/auth/logout';
  if (!isPublicAuth) {
    if (envSessionToken) {
      headers.set('Authorization', `Bearer ${envSessionToken}`);
    } else {
      const token = await getFirebaseIdToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }
  }

  const response = await fetch(path, {
    ...options,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  });

  if (response.status === 401 && !isPublicAuth && path !== '/api/auth/me') {
    envSessionToken = null;
    if (onUnauthorizedCallback) {
      onUnauthorizedCallback();
    }
  }

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const message =
      (data && typeof data.error === 'string' && data.error) ||
      'Wystąpił błąd podczas komunikacji z serwerem.';
    throw new ApiError(message, response.status);
  }

  return data as T;
}

export const api = {
  getAuthStatus: () => request<AuthStatus>('/api/auth/status'),

  loginWithPassword: async (username: string, password: string) => {
    const res = await request<{ token: string; admin: AdminUser; serverTime: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    envSessionToken = res.token;
    return res;
  },

  logoutSession: async () => {
    envSessionToken = null;
    await request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
  },

  me: () => request<{ admin: AdminUser; serverTime: string }>('/api/auth/me'),

  getDashboard: () => request<DashboardResponse>('/api/dashboard'),

  getAccounts: (params: { search?: string; status?: string; sort?: string; dir?: 'asc' | 'desc' }) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.sort) qs.set('sort', params.sort);
    if (params.dir) qs.set('dir', params.dir);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ accounts: Account[]; stats: DashboardStats; serverTime: string }>(`/api/accounts${suffix}`);
  },

  getAccountDetail: (id: string) =>
    request<{
      account: Account;
      subscriptionHistory: SubscriptionHistoryItem[];
      auditLogs: AuditLog[];
      serverTime: string;
    }>(`/api/accounts/${encodeURIComponent(id)}`),

  getAccountWatchHistory: (id: string) =>
    request<{
      items: WatchHistoryItem[];
      retentionDays: number;
      maxPerAccount: number;
      serverTime: string;
    }>(`/api/accounts/${encodeURIComponent(id)}/watch-history`),

  clearAccountWatchHistory: (id: string) =>
    request<{ ok: boolean; deletedCount: number; serverTime: string }>(
      `/api/accounts/${encodeURIComponent(id)}/watch-history`,
      { method: 'DELETE' },
    ),

  getAccountActiveDevices: (id: string) =>
    request<{
      windowMinutes: number;
      maxDevices: number;
      devices: ActiveDeviceItem[];
      serverTime: string;
    }>(`/api/accounts/${encodeURIComponent(id)}/active-devices`),

  quickCreateAccount: (payload: {
    login?: string;
    accountId?: string;
    password?: string;
    durationDays: number;
    maxDevices: number;
    notes?: string;
    publicBaseUrl?: string;
  }) =>
    request<{
      account: Account;
      generatedPassword: string;
      maxDevices: number;
      clientPortalUrl?: string;
      allInOneManifestUrl: string;
      manifestUrl: string;
      webdavManifestUrl: string;
      proxyLinks: ProxyAddonLink[];
      clientMessage: string;
      effectiveBaseUrl: string;
      isPrivatePreviewHost: boolean;
      tokenPrefix: string;
      stats: DashboardStats;
      serverTime: string;
    }>('/api/accounts/quick-create', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createAccount: (payload: {
    login: string;
    accountId: string;
    password?: string;
    startDate?: string;
    durationDays: number;
    durationHours?: number;
    durationMinutes?: number;
    notes?: string;
  }) =>
    request<{ account: Account; integrationMessage: string; stats: DashboardStats; serverTime: string }>(
      '/api/accounts',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  updateAccount: (
    id: string,
    payload: {
      login?: string;
      accountId?: string;
      newPassword?: string;
      startDate?: string;
      endDate?: string;
      notes?: string;
    },
  ) =>
    request<{ account: Account; stats: DashboardStats; serverTime: string }>(
      `/api/accounts/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  renewAccount: (
    id: string,
    payload: {
      durationDays: number;
      durationHours?: number;
      durationMinutes?: number;
      mode: 'extend' | 'from_now';
    },
  ) =>
    request<{ account: Account; integrationMessage: string; stats: DashboardStats; serverTime: string }>(
      `/api/accounts/${encodeURIComponent(id)}/renew`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  changeAccountStatus: (id: string, payload: { status: 'active' | 'suspended' | 'expired'; reason?: string }) =>
    request<{ account: Account; integrationMessage: string; stats: DashboardStats; serverTime: string }>(
      `/api/accounts/${encodeURIComponent(id)}/status`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  rotateAccountPassword: (id: string) =>
    request<{
      newPassword: string;
      account: Account;
      integrationMessage: string;
      remoteExecuted: boolean;
      serverTime: string;
    }>(`/api/accounts/${encodeURIComponent(id)}/rotate-password`, {
      method: 'POST',
    }),

  deleteAccount: (id: string) =>
    request<{ ok: boolean; stats: DashboardStats; serverTime: string }>(
      `/api/accounts/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  checkExpirations: () =>
    request<{
      expiredCount: number;
      processedAccounts: Array<{ id: string; login: string; accountId: string; integrationStatus: string }>;
      stats: DashboardStats;
      serverTime: string;
    }>('/api/accounts/check-expirations', { method: 'POST' }),

  async exportAccountsCsv(params: { search?: string; status?: string }): Promise<void> {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';

    const headers = new Headers();
    const token = await getFirebaseIdToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const response = await fetch(`/api/accounts/export.csv${suffix}`, { headers, cache: 'no-store' });
    if (response.status === 401 && onUnauthorizedCallback) {
      onUnauthorizedCallback();
      throw new ApiError('Sesja wygasła. Zaloguj się ponownie.', 401);
    }
    if (!response.ok) {
      throw new ApiError('Nie udało się wyeksportować pliku CSV.', response.status);
    }

    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `nuvio-konta-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  getHistory: (params: { search?: string; eventType?: string }) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.eventType && params.eventType !== 'all') qs.set('eventType', params.eventType);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      subscriptionHistory: SubscriptionHistoryItem[];
      auditLogs: AuditLog[];
      serverTime: string;
    }>(`/api/history${suffix}`);
  },

  getNotifications: () =>
    request<{ notifications: AppNotification[]; unreadCount: number; serverTime: string }>('/api/notifications'),

  markNotificationRead: (id: string) =>
    request<{ ok: boolean; unreadCount: number }>(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
    }),

  markAllNotificationsRead: () =>
    request<{ ok: boolean; unreadCount: number }>('/api/notifications/read-all', { method: 'POST' }),

  clearReadNotifications: () =>
    request<{ ok: boolean }>('/api/notifications/clear-read', { method: 'DELETE' }),

  getNuvioIntegration: () =>
    request<{
      integration: NuvioAdapterInfo;
      pendingAccounts: Account[];
      recentEvents: AuditLog[];
      serverTime: string;
    }>('/api/integration/nuvio'),

  saveNuvioConfig: (payload: {
    mode: 'disabled' | 'supabase_admin' | 'custom_http';
    baseUrl: string;
    apiKey?: string;
    clearApiKey?: boolean;
    webhookSecret?: string;
    clearWebhookSecret?: boolean;
    timeoutMs: number;
    blockOnExpire: boolean;
    unblockOnRenew: boolean;
    rotatePasswordOnExpire: boolean;
    revokeAddonOnExpire: boolean;
  }) =>
    request<{ integration: NuvioAdapterInfo; message: string; serverTime: string }>(
      '/api/integration/nuvio/config',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  runNuvioHealthCheck: () =>
    request<{
      reachable: boolean;
      httpStatus?: number;
      latencyMs?: number;
      message: string;
      integration: NuvioAdapterInfo;
      checkedAt: string;
    }>('/api/integration/nuvio/health-check', { method: 'POST' }),

  syncNuvioAccount: (id: string) =>
    request<{
      executed: boolean;
      integrationStatus: string;
      httpStatus?: number;
      latencyMs?: number;
      message: string;
      serverTime: string;
    }>(`/api/integration/nuvio/sync/${encodeURIComponent(id)}`, { method: 'POST' }),

  syncPendingNuvioAccounts: () =>
    request<{ total: number; syncedCount: number; failedCount: number; serverTime: string }>(
      '/api/integration/nuvio/sync-pending',
      { method: 'POST' },
    ),

  getApiKeys: () => request<{ apiKeys: ApiKeyInfo[]; serverTime: string }>('/api/api-keys'),

  createApiKey: (payload: { name: string; scopes: ApiKeyScope[]; expiresInDays: number | null }) =>
    request<{ apiKey: ApiKeyInfo; rawKey: string; serverTime: string }>('/api/api-keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  revokeApiKey: (id: string) =>
    request<{ apiKey: ApiKeyInfo }>(`/api/api-keys/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
    }),

  deleteApiKey: (id: string) =>
    request<{ ok: boolean }>(`/api/api-keys/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getAddonLinks: () =>
    request<{
      links: AddonLinkInfo[];
      effectiveBaseUrl: string;
      envPublicUrl: string | null;
      savedPublicUrl?: string | null;
      isPrivatePreviewHost: boolean;
      serverTime: string;
    }>('/api/addon/links'),

  saveAddonPublicUrl: (publicBaseUrl: string) =>
    request<{
      savedPublicUrl: string | null;
      effectiveBaseUrl: string;
      isPrivatePreviewHost: boolean;
      serverTime: string;
    }>('/api/addon/public-url', {
      method: 'PUT',
      body: JSON.stringify({ publicBaseUrl }),
    }),

  checkAddonPublicUrl: () =>
    request<{
      configured: boolean;
      url: string;
      reachable: boolean;
      isCurrentVersion: boolean;
      httpStatus: number | null;
      message: string;
    }>('/api/addon/public-url/check'),

  generateAddonLink: (accountId: string, publicBaseUrl?: string, rotate?: boolean) =>
    request<{
      allInOneManifestUrl?: string;
      manifestUrl: string;
      iptvManifestUrl?: string;
      iptvM3uUrl?: string;
      iptvEpgUrl?: string;
      vodManifestUrl?: string;
      tmdbManifestUrl?: string;
      torboxManifestUrl?: string;
      torboxM3uUrl?: string;
      jellyfinM3uUrl?: string;
      debridlinkManifestUrl?: string;
      webdavManifestUrl?: string;
      subtitlesManifestUrl?: string;
      traktManifestUrl?: string;
      xtream?: {
        serverUrl: string;
        username: string;
        password: string;
        xmltvUrl: string;
        m3uUrl: string;
      };
      proxyLinks: ProxyAddonLink[];
      effectiveBaseUrl: string;
      isPrivatePreviewHost: boolean;
      tokenPrefix: string;
      rotated?: boolean;
      revokedCount?: number;
      accountLogin: string;
      accountId: string;
      serverTime: string;
    }>(`/api/addon/links/${encodeURIComponent(accountId)}/generate`, {
      method: 'POST',
      body: JSON.stringify({
        ...(publicBaseUrl ? { publicBaseUrl } : {}),
        ...(rotate ? { rotate: true } : {}),
      }),
    }),

  getProxiedAddons: () => request<{ proxies: ProxiedAddon[]; serverTime: string }>('/api/addon/proxies'),

  createProxiedAddon: (payload: { name: string; upstreamManifestUrl: string; isEnabled?: boolean }) =>
    request<{ proxy: ProxiedAddon; serverTime: string }>('/api/addon/proxies', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateProxiedAddon: (
    id: string,
    payload: { name?: string; upstreamManifestUrl?: string; isEnabled?: boolean },
  ) =>
    request<{ proxy: ProxiedAddon; serverTime: string }>(
      `/api/addon/proxies/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  reorderProxiedAddons: (orderedIds: string[]) =>
    request<{ proxies: ProxiedAddon[]; serverTime: string }>('/api/addon/proxies/reorder', {
      method: 'POST',
      body: JSON.stringify({ orderedIds }),
    }),

  testProxiedAddon: (id: string) =>
    request<{
      reachable: boolean;
      upstreamName?: string;
      resources?: string[];
      types?: string[];
      latencyMs: number;
      message: string;
      proxy: ProxiedAddon;
    }>(`/api/addon/proxies/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    }),

  deleteProxiedAddon: (id: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/addon/proxies/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  revokeAddonLink: (accountId: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/addon/links/${encodeURIComponent(accountId)}/revoke`,
      { method: 'POST' },
    ),

  previewAddonManifest: (accountId: string, publicBaseUrl?: string) => {
    const qs = publicBaseUrl ? `?publicBaseUrl=${encodeURIComponent(publicBaseUrl)}` : '';
    return request<{
      manifest: Record<string, unknown>;
      meta: {
        id: string;
        type: string;
        name: string;
        poster: string;
        background: string;
        description: string;
        releaseInfo?: string;
        genres?: string[];
      };
    }>(`/api/addon/preview/${encodeURIComponent(accountId)}${qs}`);
  },

  getIptvPlaylists: () =>
    request<{ playlists: IptvPlaylist[]; summary: IptvSummary; serverTime: string }>('/api/iptv/playlists'),

  createIptvPlaylist: (payload: {
    name: string;
    sourceType: 'm3u_url' | 'm3u_text' | 'manual' | 'xtream';
    sourceUrl?: string;
    m3uContent?: string;
    epgUrl?: string;
    xtreamServerUrl?: string;
    xtreamUsername?: string;
    xtreamPassword?: string;
    xtreamOutput?: 'ts' | 'm3u8';
    isEnabled?: boolean;
  }) =>
    request<{ playlist: IptvPlaylist; importedChannels: number; serverTime: string }>('/api/iptv/playlists', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateIptvPlaylist: (
    id: string,
    payload: { name?: string; sourceUrl?: string; epgUrl?: string; isEnabled?: boolean },
  ) =>
    request<{ playlist: IptvPlaylist; serverTime: string }>(
      `/api/iptv/playlists/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  syncIptvPlaylist: (id: string) =>
    request<{ playlist: IptvPlaylist; syncedChannels: number; latencyMs: number; serverTime: string }>(
      `/api/iptv/playlists/${encodeURIComponent(id)}/sync`,
      { method: 'POST' },
    ),

  deleteIptvPlaylist: (id: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/iptv/playlists/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  getIptvChannels: (
    playlistId: string,
    params: { search?: string; group?: string; limit?: number; offset?: number } = {},
  ) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.group && params.group !== 'all') qs.set('group', params.group);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      channels: IptvChannel[];
      total: number;
      groups: Array<{ name: string; count: number }>;
      limit: number;
      offset: number;
      epgConfigured?: boolean;
      serverTime: string;
    }>(`/api/iptv/playlists/${encodeURIComponent(playlistId)}/channels${suffix}`);
  },

  getIptvEpgStatus: () =>
    request<{
      statuses: Array<{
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
      }>;
      serverTime: string;
    }>('/api/iptv/epg/status'),

  syncIptvEpg: (playlistId: string) =>
    request<{
      ok: boolean;
      matchedChannels: number;
      totalChannels: number;
      status: {
        epgUrl: string;
        loaded: boolean;
        lastUpdatedAt: string | null;
        lastError: string | null;
        channelCount: number;
        programmeCount: number;
        fetching: boolean;
      };
      serverTime: string;
    }>(`/api/iptv/playlists/${encodeURIComponent(playlistId)}/epg/sync`, {
      method: 'POST',
    }),

  createIptvChannel: (
    playlistId: string,
    payload: {
      name: string;
      groupTitle?: string;
      logoUrl?: string;
      tvgId?: string;
      streamUrl: string;
      isEnabled?: boolean;
    },
  ) =>
    request<{ channel: IptvChannel; channelCount: number; serverTime: string }>(
      `/api/iptv/playlists/${encodeURIComponent(playlistId)}/channels`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  updateIptvChannel: (
    channelId: string,
    payload: {
      name?: string;
      groupTitle?: string;
      logoUrl?: string;
      tvgId?: string;
      streamUrl?: string;
      isEnabled?: boolean;
    },
  ) =>
    request<{ channel: IptvChannel; serverTime: string }>(
      `/api/iptv/channels/${encodeURIComponent(channelId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  deleteIptvChannel: (channelId: string) =>
    request<{ ok: boolean; channelCount: number; serverTime: string }>(
      `/api/iptv/channels/${encodeURIComponent(channelId)}`,
      { method: 'DELETE' },
    ),

  previewIptvManifest: () =>
    request<{
      manifest: Record<string, unknown>;
      sampleChannels: Array<{ id: string; name: string; groupTitle: string; logoUrl: string }>;
      effectiveBaseUrl: string;
      totalChannels: number;
    }>('/api/iptv/preview'),

  getVodLibraries: () =>
    request<{ libraries: VodLibrary[]; summary: VodSummary; serverTime: string }>('/api/vod/libraries'),

  detectVodFromIptv: () =>
    request<{ detected: Array<{ playlistId: string; playlistName: string; vodUrl: string }> }>(
      '/api/vod/libraries/detect',
      { method: 'POST' },
    ),

  createVodLibrary: (payload: {
    name: string;
    sourceType: 'm3u_url' | 'm3u_text' | 'manual';
    sourceUrl?: string;
    m3uContent?: string;
    isEnabled?: boolean;
  }) =>
    request<{
      library: VodLibrary;
      importedMovies: number;
      importedSeries: number;
      importedEpisodes: number;
      serverTime: string;
    }>('/api/vod/libraries', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateVodLibrary: (
    id: string,
    payload: { name?: string; sourceUrl?: string; isEnabled?: boolean },
  ) =>
    request<{ library: VodLibrary; serverTime: string }>(
      `/api/vod/libraries/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  syncVodLibrary: (id: string) =>
    request<{
      library: VodLibrary;
      syncedMovies: number;
      syncedSeries: number;
      syncedEpisodes: number;
      latencyMs: number;
      serverTime: string;
    }>(`/api/vod/libraries/${encodeURIComponent(id)}/sync`, { method: 'POST' }),

  deleteVodLibrary: (id: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/vod/libraries/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  getVodItems: (
    libraryId: string,
    params: { type?: 'all' | 'movie' | 'series'; search?: string; group?: string; limit?: number; offset?: number } = {},
  ) => {
    const qs = new URLSearchParams();
    if (params.type && params.type !== 'all') qs.set('type', params.type);
    if (params.search) qs.set('search', params.search);
    if (params.group && params.group !== 'all') qs.set('group', params.group);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      items: VodItem[];
      total: number;
      groups: Array<{ name: string; count: number }>;
      limit: number;
      offset: number;
      serverTime: string;
    }>(`/api/vod/libraries/${encodeURIComponent(libraryId)}/items${suffix}`);
  },

  createVodMovie: (
    libraryId: string,
    payload: {
      title: string;
      groupTitle?: string;
      genres?: string;
      year?: string;
      rating?: string;
      description?: string;
      posterUrl?: string;
      streamUrl: string;
      isEnabled?: boolean;
    },
  ) =>
    request<{ item: VodItem; serverTime: string }>(
      `/api/vod/libraries/${encodeURIComponent(libraryId)}/movies`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  updateVodItem: (
    itemId: string,
    payload: {
      title?: string;
      groupTitle?: string;
      genres?: string;
      year?: string;
      rating?: string;
      description?: string;
      posterUrl?: string;
      streamUrl?: string;
      isEnabled?: boolean;
    },
  ) =>
    request<{ item: VodItem; serverTime: string }>(
      `/api/vod/items/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  deleteVodItem: (itemId: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/vod/items/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' },
    ),

  previewVodManifest: () =>
    request<{
      manifest: Record<string, unknown>;
      sampleItems: Array<{
        id: string;
        type: 'movie' | 'series';
        title: string;
        groupTitle: string;
        posterUrl: string;
        year: string;
        rating: string;
        episodeCount: number;
      }>;
      effectiveBaseUrl: string;
      movieCount: number;
      seriesCount: number;
    }>('/api/vod/preview'),

  getTmdbStatus: () =>
    request<{
      configured: boolean;
      reachable: boolean;
      message: string;
      sampleCount: number;
      serverTime: string;
    }>('/api/tmdb/status'),

  browseTmdb: (params: {
    type?: 'movie' | 'series';
    kind?: 'trending' | 'top_rated' | 'now_playing' | 'popular';
    search?: string;
    genre?: string;
  } = {}) => {
    const qs = new URLSearchParams();
    if (params.type) qs.set('type', params.type);
    if (params.kind) qs.set('kind', params.kind);
    if (params.search) qs.set('search', params.search);
    if (params.genre) qs.set('genre', params.genre);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      configured: boolean;
      items: Array<{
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
      }>;
      genres: Array<{ id: number; name: string }>;
      serverTime: string;
    }>(`/api/tmdb/browse${suffix}`);
  },

  getTmdbLists: () =>
    request<{
      builtInCatalogs: TmdbBuiltInCatalog[];
      lists: TmdbCustomList[];
      tmdbConfigured: boolean;
      serverTime: string;
    }>('/api/tmdb/lists'),

  createTmdbList: (payload: {
    listUrlOrId: string;
    name?: string;
    description?: string;
    contentType?: 'movie' | 'series' | 'both';
    isEnabled?: boolean;
  }) =>
    request<{
      list: TmdbCustomList;
      tmdbConfigured: boolean;
      serverTime: string;
    }>('/api/tmdb/lists', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTmdbList: (
    id: string,
    payload: {
      name?: string;
      description?: string;
      contentType?: 'movie' | 'series' | 'both';
      isEnabled?: boolean;
      listUrlOrId?: string;
    },
  ) =>
    request<{ list: TmdbCustomList; serverTime: string }>(
      `/api/tmdb/lists/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  syncTmdbList: (id: string) =>
    request<{ list: TmdbCustomList; fetchedCount: number; serverTime: string }>(
      `/api/tmdb/lists/${encodeURIComponent(id)}/sync`,
      { method: 'POST' },
    ),

  deleteTmdbList: (id: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/tmdb/lists/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  previewTmdbManifest: () =>
    request<{
      configured: boolean;
      manifest: Record<string, unknown>;
      builtInCatalogs?: TmdbBuiltInCatalog[];
      customListCount?: number;
      sampleItems: Array<{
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
      }>;
      effectiveBaseUrl: string;
    }>('/api/tmdb/preview'),

  getTorboxStatus: (refresh = false) =>
    request<TorboxAccountStatus & { serverTime: string }>(
      `/api/torbox/status${refresh ? '?refresh=true' : ''}`,
    ),

  getTorboxLibrary: (params: { search?: string; plOnly?: boolean; refresh?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.plOnly) qs.set('plOnly', 'true');
    if (params.refresh) qs.set('refresh', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      configured: boolean;
      items: TorboxTorrentItem[];
      total: number;
      plCount?: number;
      serverTime: string;
    }>(`/api/torbox/library${suffix}`);
  },

  addTorboxMagnet: (payload: { magnet: string; name?: string; addOnlyIfCached?: boolean }) =>
    request<{ torrentId: number | null; hash: string; detail: string; serverTime: string }>(
      '/api/torbox/torrents',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  deleteTorboxTorrent: (id: number) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/torbox/torrents/${encodeURIComponent(String(id))}`,
      { method: 'DELETE' },
    ),

  searchTorbox: (params: {
    q: string;
    type?: 'movie' | 'series';
    season?: number;
    episode?: number;
    plOnly?: boolean;
  }) => {
    const qs = new URLSearchParams();
    qs.set('q', params.q);
    if (params.type) qs.set('type', params.type);
    if (params.season) qs.set('season', String(params.season));
    if (params.episode) qs.set('episode', String(params.episode));
    if (params.plOnly) qs.set('plOnly', 'true');
    return request<{
      configured: boolean;
      resolvedTitle: string | null;
      resolvedImdbId: string | null;
      libraryMatches: TorboxSearchCandidate[];
      externalMatches: TorboxSearchCandidate[];
      externalSearchAvailable: boolean;
      externalNote: string | null;
      serverTime: string;
    }>(`/api/torbox/search?${qs.toString()}`);
  },

  previewTorboxManifest: () =>
    request<{
      configured: boolean;
      manifest: Record<string, unknown>;
      effectiveBaseUrl: string;
    }>('/api/torbox/preview'),

  getTorboxPlaylistSummary: (refresh = false, dedupe = true) =>
    request<{
      configured: boolean;
      counts: { Filmy: number; Seriale: number; Inne: number; total: number; dedupedCount?: number };
      duplicateCount?: number;
      serverTime: string;
    }>(`/api/torbox/playlist-summary?refresh=${refresh ? 'true' : 'false'}&dedupe=${dedupe ? 'true' : 'false'}`),

  refreshTorboxPosters: () =>
    request<{
      configured: boolean;
      matchedCount: number;
      eligibleCount: number;
      serverTime: string;
    }>('/api/torbox/posters/refresh', { method: 'POST' }),

  getTorboxDuplicates: (refresh = false) =>
    request<{
      configured: boolean;
      groups: TorboxDuplicateGroup[];
      duplicateCount: number;
      reclaimableBytes: number;
      serverTime: string;
    }>(`/api/torbox/duplicates${refresh ? '?refresh=true' : ''}`),

  cleanupTorboxDuplicates: (torrentIds: number[]) =>
    request<{
      deletedCount: number;
      failedCount: number;
      errors: Array<{ torrentId: number; message: string }>;
      groups: TorboxDuplicateGroup[];
      duplicateCount: number;
      reclaimableBytes: number;
      serverTime: string;
    }>('/api/torbox/duplicates/cleanup', {
      method: 'POST',
      body: JSON.stringify({ torrentIds }),
    }),

  getTorboxListLock: () =>
    request<{ lock: TorboxListLockStatus; serverTime: string }>('/api/torbox/list-lock'),

  updateTorboxListLock: (payload: {
    action: 'lock' | 'unlock' | 'set_duration' | 'add_duration' | 'set_expires_at' | 'clear_timer';
    durationMinutes?: number;
    expiresAt?: string;
    reason?: string;
  }) =>
    request<{ lock: TorboxListLockStatus; serverTime: string }>('/api/torbox/list-lock', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  // Account Generator PRO
  getGeneratorRecords: () =>
    request<{ records: GeneratorRecordItem[]; serverTime: string }>('/api/generator/records'),

  generateGeneratorRecords: (payload: {
    count?: number;
    passwordLength?: number;
    prefix?: string;
    emailDomain?: string;
  }) =>
    request<{ createdCount: number; records: GeneratorRecordItem[]; serverTime: string }>(
      '/api/generator/generate',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  updateGeneratorRecord: (
    id: string,
    payload: {
      email?: string;
      status?: GeneratorRecordStatus;
      savedAccountRefId?: string | null;
    },
  ) =>
    request<{ record: GeneratorRecordItem; serverTime: string }>(
      `/api/generator/records/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  deleteGeneratorRecord: (id: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/generator/records/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  deleteAllGeneratorRecords: () =>
    request<{ ok: boolean; deletedCount: number; serverTime: string }>('/api/generator/records', {
      method: 'DELETE',
    }),

  async exportGeneratorCsv(): Promise<void> {
    const headers = new Headers();
    headers.set('X-Requested-With', 'NuvioAdmin');
    if (envSessionToken) {
      headers.set('Authorization', `Bearer ${envSessionToken}`);
    } else {
      const token = await getFirebaseIdToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }

    const response = await fetch('/api/generator/export.csv', {
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (response.status === 401 && onUnauthorizedCallback) {
      onUnauthorizedCallback();
      throw new ApiError('Sesja wygasła. Zaloguj się ponownie.', 401);
    }
    if (!response.ok) {
      throw new ApiError('Nie udało się wyeksportować pliku CSV.', response.status);
    }

    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `nuvio-generator-pro-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  // Alerts
  getAlertSettings: () =>
    request<{
      settings: {
        daysBeforeExpiry: number;
        notifyTelegram: boolean;
        notifyDiscord: boolean;
        notifyEmail: boolean;
        alertOnEpgError: boolean;
        alertOnTorboxExpiry: boolean;
        updatedAt: string;
        lastSentSummary: { at?: string; lines?: string[]; sent?: Array<{ channel: string; ok: boolean; error?: string }> } | null;
      };
      channels: {
        telegramConfigured: boolean;
        discordConfigured: boolean;
        emailConfigured: boolean;
      };
      serverTime: string;
    }>('/api/alerts/settings'),

  saveAlertSettings: (payload: {
    daysBeforeExpiry: number;
    notifyTelegram: boolean;
    notifyDiscord: boolean;
    notifyEmail: boolean;
    alertOnEpgError: boolean;
    alertOnTorboxExpiry: boolean;
  }) =>
    request<{ ok?: boolean; settings: unknown; channels: unknown }>('/api/alerts/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  testAlerts: () =>
    request<{ sent: Array<{ channel: string; ok: boolean; error?: string }> }>('/api/alerts/test', {
      method: 'POST',
    }),

  runAlertSweep: () =>
    request<{
      triggered: boolean;
      summary: string;
      dispatched: { sent: Array<{ channel: string; ok: boolean; error?: string }> };
    }>('/api/alerts/run-sweep', { method: 'POST' }),

  // Usage & Device Limits
  getUsageSummary: () =>
    request<{
      accounts: Array<{
        id: string;
        login: string;
        accountId: string;
        status: string;
        activeDevices: number;
        maxDevices: number;
      }>;
      requestsByAddon: Array<{ addonKind: string; count: number }>;
      recentSessions: Array<{
        id: string;
        accountLogin: string;
        tokenPrefix: string;
        addonKind: string;
        userAgentShort: string;
        requestCount: number;
        lastSeenAt: string;
      }>;
    }>('/api/usage/summary'),

  saveAccountDeviceLimit: (accountId: string, maxDevices: number) =>
    request<{ ok: boolean; maxDevices: number }>(`/api/usage/limits/${encodeURIComponent(accountId)}`, {
      method: 'PUT',
      body: JSON.stringify({ maxDevices }),
    }),

  // Group preferences & IPTV Favorites
  getGroupPrefs: (scope: 'iptv' | 'vod_movie' | 'vod_series') =>
    request<{
      scope: string;
      groups: Array<{ groupName: string; count: number; isHidden: boolean; sortOrder: number }>;
    }>(`/api/groups/${scope}`),

  saveGroupPrefs: (
    scope: 'iptv' | 'vod_movie' | 'vod_series',
    groups: Array<{ groupName: string; isHidden: boolean }>,
  ) =>
    request<{ ok: boolean; savedCount: number }>(`/api/groups/${scope}`, {
      method: 'PUT',
      body: JSON.stringify({ groups }),
    }),

  getIptvFavorites: () =>
    request<{
      favorites: Array<{
        channelId: string;
        name: string;
        groupTitle: string;
        logoUrl: string;
        sortOrder: number;
      }>;
    }>('/api/iptv/favorites'),

  toggleIptvFavorite: (channelId: string) =>
    request<{ ok: boolean; isFavorite: boolean }>(
      `/api/iptv/favorites/${encodeURIComponent(channelId)}/toggle`,
      { method: 'POST' },
    ),

  // Backup Export / Import
  async downloadBackupJson(): Promise<void> {
    const headers = new Headers();
    const token = await getFirebaseIdToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const response = await fetch('/api/backup/export', { headers, cache: 'no-store' });
    if (!response.ok) {
      throw new ApiError('Nie udało się wyeksportować kopii zapasowej.', response.status);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `nuvio-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  importBackupJson: (payload: Record<string, unknown>) =>
    request<{
      ok: boolean;
      restored: { tmdbLists: number; groupPrefs: number; alerts: boolean };
    }>('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Subtitles PL (OpenSubtitles)
  getSubtitlesStatus: () =>
    request<{ configured: boolean; tmdbConfigured: boolean; message: string }>('/api/subtitles/status'),

  searchSubtitlesPl: (params: { q: string; season?: number; episode?: number }) => {
    const qs = new URLSearchParams({ q: params.q });
    if (params.season) qs.set('season', String(params.season));
    if (params.episode) qs.set('episode', String(params.episode));
    return request<{
      configured: boolean;
      items: Array<{
        id: string;
        fileId: number;
        release: string;
        language: string;
        downloadCount: number;
        hearingImpaired: boolean;
        fps: number | null;
        fromTrusted: boolean;
      }>;
    }>(`/api/subtitles/search?${qs.toString()}`);
  },

  previewSubtitlesManifest: () =>
    request<{ configured: boolean; manifest: Record<string, unknown> }>('/api/subtitles/preview'),

  // Trakt
  getTraktStatus: () =>
    request<{
      configured: boolean;
      reachable: boolean;
      username: string | null;
      message: string;
      watchlistCount: number;
      historyCount: number;
    }>('/api/trakt/status'),

  getTraktLists: (refresh = false) =>
    request<{
      configured: boolean;
      watchlist: Array<{ id: string; type: 'movie' | 'series'; title: string; year: string; poster?: string }>;
      history: Array<{ id: string; type: 'movie' | 'series'; title: string; year: string; poster?: string; watchedAt?: string }>;
    }>(`/api/trakt/lists${refresh ? '?refresh=true' : ''}`),

  previewTraktManifest: () =>
    request<{ configured: boolean; manifest: Record<string, unknown> }>('/api/trakt/preview'),

  // Debrid-Link (PL)
  getDebridlinkStatus: (refresh = false) =>
    request<DebridlinkAccountStatus & { serverTime: string }>(
      `/api/debridlink/status${refresh ? '?refresh=true' : ''}`,
    ),

  getDebridlinkLibrary: (params: { search?: string; plOnly?: boolean; refresh?: boolean } = {}) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.plOnly) qs.set('plOnly', 'true');
    if (params.refresh) qs.set('refresh', 'true');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      configured: boolean;
      items: DebridlinkTorrentItem[];
      total: number;
      plCount: number;
      serverTime: string;
    }>(`/api/debridlink/library${suffix}`);
  },

  addDebridlinkMagnet: (magnet: string) =>
    request<{ torrentId: string | null; hash: string; detail: string; serverTime: string }>(
      '/api/debridlink/torrents',
      {
        method: 'POST',
        body: JSON.stringify({ magnet }),
      },
    ),

  deleteDebridlinkTorrent: (id: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/debridlink/torrents/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  previewDebridlinkManifest: () =>
    request<{
      configured: boolean;
      manifest: Record<string, unknown>;
      effectiveBaseUrl: string;
    }>('/api/debridlink/preview'),

  // WebDAV
  getWebdavServers: () =>
    request<{ servers: WebdavServer[]; serverTime: string }>('/api/webdav/servers'),

  createWebdavServer: (payload: {
    name: string;
    baseUrl: string;
    username?: string;
    password?: string;
    isEnabled?: boolean;
  }) =>
    request<{ server: WebdavServer; entriesCount: number; latencyMs: number; serverTime: string }>(
      '/api/webdav/servers',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  updateWebdavServer: (
    id: string,
    payload: { name?: string; baseUrl?: string; username?: string; password?: string; isEnabled?: boolean },
  ) =>
    request<{ server: WebdavServer; serverTime: string }>(
      `/api/webdav/servers/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  testWebdavServer: (id: string) =>
    request<{ ok: boolean; entriesCount: number; latencyMs: number; serverTime: string }>(
      `/api/webdav/servers/${encodeURIComponent(id)}/test`,
      { method: 'POST' },
    ),

  browseWebdavServer: (id: string, path = '/', refresh = false) => {
    const qs = new URLSearchParams();
    if (path) qs.set('path', path);
    if (refresh) qs.set('refresh', '1');
    return request<{ path: string; entries: WebdavEntry[]; latencyMs: number; serverTime: string }>(
      `/api/webdav/servers/${encodeURIComponent(id)}/browse?${qs.toString()}`,
    );
  },

  deleteWebdavServer: (id: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/webdav/servers/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // Jellyfin / AIOStreams -> IPTV M3U
  getJellyfinServers: () =>
    request<{ servers: import('../types').JellyfinServer[]; serverTime: string }>('/api/jellyfin/servers'),

  createJellyfinServer: (payload: {
    name: string;
    baseUrl: string;
    username?: string;
    password?: string;
    accessToken?: string;
    userId?: string;
    includeLiveTv?: boolean;
    includeMovies?: boolean;
    includeSeries?: boolean;
    isEnabled?: boolean;
  }) =>
    request<{
      server: import('../types').JellyfinServer;
      counts: { live: number; movie: number; series: number; total: number } | null;
      authWarning: string | null;
      serverTime: string;
    }>('/api/jellyfin/servers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateJellyfinServer: (
    id: string,
    payload: {
      name?: string;
      baseUrl?: string;
      username?: string;
      password?: string;
      accessToken?: string;
      userId?: string;
      includeLiveTv?: boolean;
      includeMovies?: boolean;
      includeSeries?: boolean;
      isEnabled?: boolean;
    },
  ) =>
    request<{ server: import('../types').JellyfinServer; serverTime: string }>(
      `/api/jellyfin/servers/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  testJellyfinServer: (id: string) =>
    request<{
      ok: boolean;
      authenticated: boolean;
      counts: { live: number; movie: number; series: number; total: number };
      viewsCount?: number;
      latencyMs?: number;
      message?: string;
      serverTime: string;
    }>(`/api/jellyfin/servers/${encodeURIComponent(id)}/test`, { method: 'POST' }),

  getJellyfinServerItems: (id: string, refresh = false) =>
    request<{
      entries: import('../types').JellyfinMediaEntry[];
      views: import('../types').JellyfinViewInfo[];
      counts: { live: number; movie: number; series: number; total: number };
      diagnostics?: {
        discoveredSeriesCount: number;
        episodeLookupAttempts: number;
        episodeLookupErrors: number;
        includeLiveTv: boolean;
        includeMovies: boolean;
        includeSeries: boolean;
        viewsSummary: string[];
        note: string | null;
      } | null;
      latencyMs: number;
      serverTime: string;
    }>(`/api/jellyfin/servers/${encodeURIComponent(id)}/items${refresh ? '?refresh=1' : ''}`),

  deleteJellyfinServer: (id: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/jellyfin/servers/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
};
