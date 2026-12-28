export type AccountStatus = 'active' | 'expired' | 'suspended';
export type IntegrationStatus = 'not_configured' | 'synced' | 'pending_manual' | 'error';

export interface AdminUser {
  id: string;
  username: string;
  role: 'admin';
  authMode: 'env' | 'database';
}

export interface AuthStatus {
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
  statusLabel: string;
  description: string;
  capabilities: {
    blockAccount: boolean;
    unblockAccount: boolean;
    syncAccount: boolean;
    healthCheck: boolean;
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

export type ActiveTab =
  | 'dashboard'
  | 'accounts'
  | 'history'
  | 'notifications'
  | 'api'
  | 'addon'
  | 'integration'
  | 'settings';
