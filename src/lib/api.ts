import type {
  Account,
  AddonLinkInfo,
  AdminUser,
  ApiKeyInfo,
  ApiKeyScope,
  AppNotification,
  AuditLog,
  AuthStatus,
  DashboardResponse,
  DashboardStats,
  NuvioAdapterInfo,
  SubscriptionHistoryItem,
} from '../types';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let inMemoryToken: string | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorizedCallback = handler;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const response = await fetch(path, {
    ...options,
    headers,
    cache: 'no-store',
  });

  if (response.status === 401 && !path.startsWith('/api/auth/login') && !path.startsWith('/api/auth/setup')) {
    if (onUnauthorizedCallback) {
      onUnauthorizedCallback();
    }
  }

  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    const message = (data && typeof data.error === 'string' && data.error) || 'Wystąpił błąd podczas komunikacji z serwerem.';
    throw new ApiError(message, response.status);
  }

  return data as T;
}

export const api = {
  getAuthStatus: () => request<AuthStatus>('/api/auth/status'),

  setupAdmin: (payload: { username: string; password: string; confirmPassword: string }) =>
    request<{ token: string; expiresAt: string; admin: AdminUser; serverTime: string }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { username: string; password: string }) =>
    request<{ token: string; expiresAt: string; admin: AdminUser; serverTime: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  me: () => request<{ admin: AdminUser; serverTime: string }>('/api/auth/me'),

  changePassword: (payload: { currentPassword: string; newPassword: string; confirmNewPassword: string }) =>
    request<{ ok: boolean; message: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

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
    request<{ account: Account; integrationMessage: string; stats: DashboardStats; serverTime: string }>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateAccount: (
    id: string,
    payload: {
      login?: string;
      accountId?: string;
      newPassword?: string;
      startDate?: string;
      endDate?: string;
      notes?: string;
    }
  ) =>
    request<{ account: Account; stats: DashboardStats; serverTime: string }>(
      `/api/accounts/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  renewAccount: (
    id: string,
    payload: {
      durationDays: number;
      durationHours?: number;
      durationMinutes?: number;
      mode: 'extend' | 'from_now';
    }
  ) =>
    request<{ account: Account; integrationMessage: string; stats: DashboardStats; serverTime: string }>(
      `/api/accounts/${encodeURIComponent(id)}/renew`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  changeAccountStatus: (id: string, payload: { status: 'active' | 'suspended' | 'expired'; reason?: string }) =>
    request<{ account: Account; integrationMessage: string; stats: DashboardStats; serverTime: string }>(
      `/api/accounts/${encodeURIComponent(id)}/status`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  deleteAccount: (id: string) =>
    request<{ ok: boolean; stats: DashboardStats; serverTime: string }>(
      `/api/accounts/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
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
    if (inMemoryToken) {
      headers.set('Authorization', `Bearer ${inMemoryToken}`);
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
  }) =>
    request<{ integration: NuvioAdapterInfo; message: string; serverTime: string }>(
      '/api/integration/nuvio/config',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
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
      { method: 'POST' }
    ),

  getApiKeys: () =>
    request<{ apiKeys: ApiKeyInfo[]; serverTime: string }>('/api/api-keys'),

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
      isPrivatePreviewHost: boolean;
      serverTime: string;
    }>('/api/addon/links'),

  generateAddonLink: (accountId: string, publicBaseUrl?: string) =>
    request<{
      manifestUrl: string;
      effectiveBaseUrl: string;
      isPrivatePreviewHost: boolean;
      tokenPrefix: string;
      accountLogin: string;
      accountId: string;
      serverTime: string;
    }>(`/api/addon/links/${encodeURIComponent(accountId)}/generate`, {
      method: 'POST',
      body: JSON.stringify(publicBaseUrl ? { publicBaseUrl } : {}),
    }),

  revokeAddonLink: (accountId: string) =>
    request<{ ok: boolean; serverTime: string }>(
      `/api/addon/links/${encodeURIComponent(accountId)}/revoke`,
      { method: 'POST' }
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
};
