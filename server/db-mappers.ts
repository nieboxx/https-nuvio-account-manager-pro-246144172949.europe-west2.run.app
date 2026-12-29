import type {
  AccountRecord,
  AuditLogRecord,
  IptvChannelRecord,
  IptvPlaylistRecord,
  NotificationRecord,
  ProxiedAddonRecord,
  SubscriptionHistoryRecord,
} from '../src/db/schema.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export function sanitizeAccount(row: AccountRecord) {
  const endMs = Date.parse(row.endDate);
  const remainingMs = Number.isFinite(endMs) ? Math.max(0, endMs - Date.now()) : 0;
  const isExpiringSoon =
    row.status === 'active' && remainingMs > 0 && remainingMs <= 7 * DAY_MS;

  return {
    id: row.id,
    login: row.login,
    accountId: row.accountId,
    hasPassword: Boolean(row.passwordHash),
    startDate: row.startDate,
    endDate: row.endDate,
    durationDays: row.durationDays,
    status: row.status as 'active' | 'expired' | 'suspended',
    isExpiringSoon,
    remainingMs,
    notes: row.notes,
    integrationStatus: row.integrationStatus as 'not_configured' | 'synced' | 'pending_manual' | 'error',
    lastIntegrationSync: row.lastIntegrationSync,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function sanitizeAuditLog(row: AuditLogRecord) {
  let details: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.detailsJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      details = parsed as Record<string, unknown>;
    }
  } catch {
    details = {};
  }
  return {
    id: row.id,
    eventType: row.eventType,
    actor: row.actor,
    accountRefId: row.accountRefId,
    accountLogin: row.accountLogin,
    summary: row.summary,
    details,
    createdAt: row.createdAt,
  };
}

export function sanitizeSubscriptionHistory(row: SubscriptionHistoryRecord) {
  return {
    id: row.id,
    accountRefId: row.accountRefId,
    accountLogin: row.accountLogin,
    accountCode: row.accountCode,
    action: row.action,
    durationDays: row.durationDays,
    previousEndDate: row.previousEndDate,
    newEndDate: row.newEndDate,
    performedBy: row.performedBy,
    createdAt: row.createdAt,
  };
}

export function sanitizeNotification(row: NotificationRecord) {
  return {
    id: row.id,
    type: row.type as 'warning' | 'expired' | 'info' | 'integration',
    title: row.title,
    message: row.message,
    accountRefId: row.accountRefId,
    accountLogin: row.accountLogin,
    isRead: row.isRead,
    createdAt: row.createdAt,
  };
}

export function sanitizeProxiedAddon(row: ProxiedAddonRecord) {
  let upstreamHost = '';
  try {
    upstreamHost = new URL(row.upstreamManifestUrl).host;
  } catch {
    upstreamHost = '';
  }
  return {
    id: row.id,
    name: row.name,
    upstreamManifestUrl: row.upstreamManifestUrl,
    upstreamHost,
    isEnabled: row.isEnabled,
    lastStatus: (row.lastStatus === 'ok' || row.lastStatus === 'error' ? row.lastStatus : null) as
      | 'ok'
      | 'error'
      | null,
    lastCheckedAt: row.lastCheckedAt,
    lastError: row.lastError,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function sanitizeIptvPlaylist(row: IptvPlaylistRecord) {
  let sourceHost = '';
  if (row.sourceUrl) {
    try {
      sourceHost = new URL(row.sourceUrl).host;
    } catch {
      sourceHost = '';
    }
  }
  return {
    id: row.id,
    name: row.name,
    sourceType: row.sourceType as 'm3u_url' | 'm3u_text' | 'manual',
    sourceUrl: row.sourceUrl,
    sourceHost,
    epgUrl: row.epgUrl,
    isEnabled: row.isEnabled,
    channelCount: row.channelCount,
    lastSyncedAt: row.lastSyncedAt,
    lastSyncError: row.lastSyncError,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function sanitizeIptvChannel(row: IptvChannelRecord) {
  return {
    id: row.id,
    playlistId: row.playlistId,
    name: row.name,
    groupTitle: row.groupTitle,
    logoUrl: row.logoUrl,
    tvgId: row.tvgId,
    streamUrl: row.streamUrl,
    sortOrder: row.sortOrder,
    isEnabled: row.isEnabled,
    createdAt: row.createdAt,
  };
}
