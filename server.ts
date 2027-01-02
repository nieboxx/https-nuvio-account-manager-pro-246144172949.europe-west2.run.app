import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { and, asc, desc, eq, gt, ilike, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { db } from './src/db/index.ts';
import { ensureDatabaseSchema } from './src/db/ensureSchema.ts';
import {
  accountLimits,
  accounts,
  addonTokens,
  apiKeys,
  appSettings,
  auditLogs,
  generatorRecords,
  integrationSettings,
  iptvChannels,
  iptvPlaylists,
  notifications,
  proxiedAddons,
  subscriptionHistory,
  tmdbCustomLists,
  vodEpisodes,
  vodItems,
  vodLibraries,
} from './src/db/schema.ts';
import type { ApiKeyRecord } from './src/db/schema.ts';
import { requireAdmin, type AuthRequest } from './src/middleware/auth.ts';
import {
  clearEnvSessionCookie,
  createEnvSessionToken,
  isEnvAdminConfigured,
  setEnvSessionCookie,
  verifyEnvAdminCredentials,
} from './src/lib/env-admin.ts';
import { loadConfig } from './server/config.ts';
import {
  sanitizeAccount,
  sanitizeAuditLog,
  sanitizeIptvChannel,
  sanitizeIptvPlaylist,
  sanitizeNotification,
  sanitizeProxiedAddon,
  sanitizeSubscriptionHistory,
  sanitizeVodItem,
  sanitizeVodLibrary,
} from './server/db-mappers.ts';
import { createNuvioAdapter } from './server/integrations/nuvioAdapter.ts';
import {
  buildAccountManifest,
  buildAddonBaseUrl,
  buildIptvManifest,
  buildStatusCardMeta,
  buildTmdbManifest,
  buildTorboxManifest,
  buildVodManifest,
  clearTorboxM3uPosterCache,
  createAddonRouter,
  fetchUpstreamJson,
  isPrivateOrAuthGatedBaseUrl,
  normalizePublicBaseUrl,
  resolveSavedAddonPublicUrl,
  resolveTorboxM3uPosters,
  validateUpstreamManifestUrl,
} from './server/routes/addon.ts';
import { createApiV1Router } from './server/routes/apiV1.ts';
import { createExtrasRouter } from './server/routes/extras.ts';
import { createXtreamRouter } from './server/routes/xtream.ts';
import {
  ensureEpgCached,
  getCachedEpgStatus,
  getEpgScheduleMap,
} from './server/services/epgService.ts';
import {
  buildXtreamEpgUrl,
  buildXtreamM3uUrl,
  fetchXtreamLiveChannels,
  isRedactedUrl,
  parseXtreamCredentialsFromUrl,
} from './server/services/xtreamClient.ts';
import {
  clearWebdavCache,
  encryptWebdavPassword,
  listWebdavDirectory,
  loadWebdavServers,
  normalizeWebdavBaseUrl,
  saveWebdavServers,
  toPublicWebdavServer,
} from './server/services/webdavService.ts';
import { getActiveDevicesForAccount, getUsageSummary } from './server/services/usageService.ts';
import {
  clearAccountWatchHistory,
  getAccountWatchHistory,
  WATCH_HISTORY_MAX_PER_ACCOUNT,
  WATCH_HISTORY_RETENTION_DAYS,
} from './server/services/watchHistoryService.ts';
import {
  BUILT_IN_TMDB_CATALOGS,
  clearReleaseMatchCache,
  fetchTmdbCatalog,
  fetchTmdbCustomList,
  fetchTmdbMeta,
  getTmdbGenres,
  isTmdbConfigured,
  parseTmdbListId,
  testTmdbConnection,
  type TmdbCatalogKind,
} from './server/services/tmdbService.ts';
import {
  addTorboxMagnet,
  buildTorboxM3uPlaylist,
  cleanDisplayTitleWithoutTags,
  deleteTorboxTorrent,
  findTorboxDuplicates,
  getTorboxAccountStatus,
  getTorboxLibrary,
  isTorboxConfigured,
  searchTorboxCombined,
} from './server/services/torboxService.ts';
import {
  computeTorboxListLockStatus,
  loadTorboxListLock,
  saveTorboxListLock,
} from './server/services/torboxLockService.ts';
import {
  clearJellyfinCache,
  encryptJellyfinSecret,
  fetchJellyfinServerPreview,
  loadJellyfinServers,
  normalizeJellyfinBaseUrl,
  probeJellyfinPublicInfo,
  saveJellyfinServers,
  toPublicJellyfinServer,
  type StoredJellyfinServer,
} from './server/services/jellyfinService.ts';
import {
  generateAddonToken,
  generateApiKey,
  hashPassword,
  neutralizeCsvCell,
  SlidingWindowRateLimiter,
  validateExternalHttpsUrl,
  validateExternalMediaUrl,
  verifyPassword,
} from './server/security.ts';
import {
  CLIENT_PORTAL_TOKEN_PREFIX,
  createClientSessionToken,
  decryptClientToken,
  encryptClientToken,
  verifyClientSessionToken,
} from './server/services/clientPortalService.ts';
import {
  createAuditLog,
  createNotification,
  createSubscriptionHistory,
  processExpiredAccounts,
} from './server/services/expirationService.ts';
import { fetchM3uContent, parseM3uPlaylist, sanitizeLogoUrl } from './server/services/iptvParser.ts';
import {
  detectVodLibraryFromIptvUrl,
  fetchVodM3uContent,
  parseVodM3u,
} from './server/services/vodParser.ts';
import {
  changeAccountStatusSchema,
  computeDurationMs,
  createAccountSchema,
  createApiKeySchema,
  createIptvChannelSchema,
  createIptvPlaylistSchema,
  createProxiedAddonSchema,
  createVodLibrarySchema,
  createVodMovieSchema,
  durationToStoredDays,
  formatDurationPl,
  formatZodError,
  renewAccountSchema,
  updateAccountSchema,
  updateIptvChannelSchema,
  updateIptvPlaylistSchema,
  updateNuvioIntegrationSchema,
  updateProxiedAddonSchema,
  updateVodItemSchema,
  updateVodLibrarySchema,
} from './server/validation.ts';

dotenv.config();

const config = loadConfig();
const nuvioAdapter = createNuvioAdapter(config, db);

const DAY_MS = 24 * 60 * 60 * 1000;

function getActor(req: AuthRequest): string {
  return req.appUser?.email || req.user?.email || 'admin';
}

function sanitizeApiKey(row: ApiKeyRecord) {
  let scopes: string[] = [];
  try {
    const parsed = JSON.parse(row.scopesJson);
    if (Array.isArray(parsed)) scopes = parsed.filter((s): s is string => typeof s === 'string');
  } catch {
    scopes = [];
  }
  const isExpired = Boolean(row.expiresAt && Date.parse(row.expiresAt) <= Date.now());
  return {
    id: row.id,
    name: row.name,
    prefix: row.keyPrefix,
    scopes,
    isActive: row.isActive && !row.revokedAt && !isExpired,
    isRevoked: Boolean(row.revokedAt) || !row.isActive,
    isExpired,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    lastUsedIp: row.lastUsedIp,
    requestCount: row.requestCount,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    revokedAt: row.revokedAt,
  };
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown';
  }
  return req.socket.remoteAddress || 'unknown';
}

function getStatusLabelPl(status: string): string {
  if (status === 'active') return 'Aktywne';
  if (status === 'expired') return 'Wygasłe';
  if (status === 'suspended') return 'Zablokowane';
  return status;
}

function getIntegrationLabelPl(status: string): string {
  if (status === 'synced') return 'Zsynchronizowane';
  if (status === 'pending_manual') return 'Wymaga blokady ręcznej';
  if (status === 'error') return 'Błąd synchronizacji';
  return 'Nie skonfigurowano';
}

async function computeStats() {
  const nowIso = new Date().toISOString();
  const sevenDaysIso = new Date(Date.now() + 7 * DAY_MS).toISOString();

  const [agg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where ${accounts.status} = 'active')::int`,
      expired: sql<number>`count(*) filter (where ${accounts.status} = 'expired')::int`,
      suspended: sql<number>`count(*) filter (where ${accounts.status} = 'suspended')::int`,
      expiringSoon: sql<number>`count(*) filter (where ${accounts.status} = 'active' and ${accounts.endDate} > ${nowIso} and ${accounts.endDate} <= ${sevenDaysIso})::int`,
      pendingManualBlock: sql<number>`count(*) filter (where ${accounts.integrationStatus} = 'pending_manual')::int`,
    })
    .from(accounts);

  const [unread] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(notifications)
    .where(eq(notifications.isRead, false));

  return {
    totalAccounts: Number(agg?.total || 0),
    activeAccounts: Number(agg?.active || 0),
    expiredAccounts: Number(agg?.expired || 0),
    suspendedAccounts: Number(agg?.suspended || 0),
    expiringIn7Days: Number(agg?.expiringSoon || 0),
    pendingManualBlock: Number(agg?.pendingManualBlock || 0),
    unreadNotifications: Number(unread?.total || 0),
  };
}

async function parseAccountListQuery(query: Request['query']) {
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '';
  const status = typeof query.status === 'string' ? query.status.trim() : 'all';
  const sort = typeof query.sort === 'string' ? query.sort.trim() : 'end_date';
  const isDesc = query.dir === 'desc';

  const conditions = [];
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(or(ilike(accounts.login, pattern), ilike(accounts.accountId, pattern), ilike(accounts.notes, pattern)));
  }

  const nowIso = new Date().toISOString();
  const sevenDaysIso = new Date(Date.now() + 7 * DAY_MS).toISOString();

  if (status === 'active') {
    conditions.push(eq(accounts.status, 'active'));
  } else if (status === 'expired') {
    conditions.push(eq(accounts.status, 'expired'));
  } else if (status === 'suspended') {
    conditions.push(eq(accounts.status, 'suspended'));
  } else if (status === 'expiring_soon') {
    conditions.push(and(eq(accounts.status, 'active'), gt(accounts.endDate, nowIso), lte(accounts.endDate, sevenDaysIso)));
  } else if (status === 'pending_manual') {
    conditions.push(eq(accounts.integrationStatus, 'pending_manual'));
  }

  const sortMap = {
    end_date: accounts.endDate,
    start_date: accounts.startDate,
    login: accounts.login,
    account_id: accounts.accountId,
    status: accounts.status,
    created_at: accounts.createdAt,
  } as const;
  const sortColumn = sortMap[sort as keyof typeof sortMap] || accounts.endDate;
  const orderExpr = isDesc ? desc(sortColumn) : asc(sortColumn);

  return db
    .select()
    .from(accounts)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(orderExpr);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  if (config.isProduction && (req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0]?.trim() === 'https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (req.path.startsWith('/api/') && req.path !== '/api/health') {
    res.setHeader('Cache-Control', 'no-store');
  }

  const origin = req.headers.origin;
  if (origin && config.allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});

app.use('/api/iptv/playlists', express.json({ limit: '12mb' }));
app.use('/api/vod/libraries', express.json({ limit: '32mb' }));
app.use(express.json({ limit: '100kb' }));

// Block search engine indexing across the whole panel and addon routes
app.get('/robots.txt', (_req, res) => {
  res.type('text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send('User-agent: *\nDisallow: /\n');
});

// Public health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

const envLoginLimiter = new SlidingWindowRateLimiter(8, 15 * 60 * 1000);

// Public auth mode descriptor
app.get('/api/auth/status', (_req, res) => {
  const envLoginEnabled = isEnvAdminConfigured();
  res.json({
    authMode: envLoginEnabled ? 'hybrid' : 'firebase',
    envLoginEnabled,
    needsSetup: false,
    envManaged: envLoginEnabled,
    serverTime: new Date().toISOString(),
  });
});

// Optional server-env admin login (active only when ADMIN_USERNAME and ADMIN_PASSWORD are set)
app.post('/api/auth/login', (req, res) => {
  if (!isEnvAdminConfigured()) {
    res.status(404).json({
      error: 'Logowanie hasłem nie jest włączone na tym serwerze. Ustaw ADMIN_USERNAME i ADMIN_PASSWORD w zmiennych środowiskowych.',
    });
    return;
  }

  const clientIp = getClientIp(req);
  const limit = envLoginLimiter.check(clientIp);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    res.status(429).json({
      error: `Zbyt wiele nieudanych prób logowania. Spróbuj ponownie za ${limit.retryAfterSec} s.`,
    });
    return;
  }

  const rawUsername = typeof req.body?.username === 'string' ? req.body.username : '';
  const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!rawUsername.trim() || !rawPassword) {
    res.status(400).json({ error: 'Podaj login i hasło administratora.' });
    return;
  }

  if (!verifyEnvAdminCredentials(rawUsername, rawPassword)) {
    envLoginLimiter.recordFailure(clientIp);
    res.status(401).json({ error: 'Nieprawidłowy login lub hasło administratora.' });
    return;
  }

  envLoginLimiter.reset(clientIp);
  const username = rawUsername.trim();
  const { token, expiresAtMs } = createEnvSessionToken(username);
  setEnvSessionCookie(req, res, token, expiresAtMs);

  res.json({
    token,
    admin: {
      id: '0',
      username,
      email: username,
      role: 'admin' as const,
      authMode: 'env' as const,
    },
    serverTime: new Date().toISOString(),
  });
});

app.post('/api/auth/logout', (req, res) => {
  clearEnvSessionCookie(req, res);
  res.json({ ok: true });
});

// Current authenticated admin (verifies Firebase ID token or env-admin session)
app.get('/api/auth/me', requireAdmin, (req: AuthRequest, res) => {
  const email = getActor(req);
  const authMode = req.appUser?.authMode === 'env' ? ('env' as const) : ('firebase' as const);
  res.json({
    admin: {
      id: String(req.appUser!.id),
      username: email,
      email,
      role: 'admin' as const,
      authMode,
    },
    serverTime: new Date().toISOString(),
  });
});

// ---------------------------------------------------------------------------
// Client Portal Authentication & Self-Service API (/api/client/*)
// ---------------------------------------------------------------------------

interface ClientAuthRequest extends Request {
  clientSession?: {
    accountRefId: string;
    login: string;
    expiresAtMs: number;
  };
}

const clientLoginLimiter = new SlidingWindowRateLimiter(10, 15 * 60 * 1000);
const clientRotateLimiter = new SlidingWindowRateLimiter(6, 10 * 60 * 1000);

function requireClient(req: ClientAuthRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : '';

  if (!bearerToken.startsWith(CLIENT_PORTAL_TOKEN_PREFIX)) {
    res.status(401).json({ error: 'Wymagane zalogowanie do panelu klienta.' });
    return;
  }

  const session = verifyClientSessionToken(bearerToken);
  if (!session) {
    res.status(401).json({ error: 'Sesja klienta wygasła lub jest nieprawidłowa. Zaloguj się ponownie.' });
    return;
  }

  req.clientSession = session;
  next();
}

async function buildClientPortalPayload(req: Request, accountRefId: string) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const [account] = await db
    .select({
      id: accounts.id,
      login: accounts.login,
      accountId: accounts.accountId,
      status: accounts.status,
      startDate: accounts.startDate,
      endDate: accounts.endDate,
      durationDays: accounts.durationDays,
    })
    .from(accounts)
    .where(eq(accounts.id, accountRefId))
    .limit(1);

  if (!account) return null;

  const isExpiredByTime = Date.parse(account.endDate) <= nowMs;
  const effectiveStatus =
    account.status === 'active' && isExpiredByTime ? 'expired' : account.status;
  const canUseAddon = effectiveStatus === 'active';

  const [limitRow, activeDevicesList, activeTokenRows, savedPublicUrl] = await Promise.all([
    db
      .select({ maxDevices: accountLimits.maxDevices })
      .from(accountLimits)
      .where(eq(accountLimits.accountRefId, account.id))
      .limit(1),
    getActiveDevicesForAccount(db, account.id),
    db
      .select({
        id: addonTokens.id,
        tokenPrefix: addonTokens.tokenPrefix,
        encryptedToken: addonTokens.encryptedToken,
      })
      .from(addonTokens)
      .where(and(eq(addonTokens.accountRefId, account.id), eq(addonTokens.isActive, true)))
      .orderBy(desc(addonTokens.createdAt))
      .limit(1),
    resolveSavedAddonPublicUrl(db),
  ]);

  const activeToken = activeTokenRows[0] ?? null;
  const rawToken =
    canUseAddon && activeToken?.encryptedToken
      ? decryptClientToken(activeToken.encryptedToken)
      : null;

  const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
  const allInOneManifestUrl = rawToken ? `${baseUrl}/addon/${rawToken}/all/manifest.json` : null;
  const manifestUrl = rawToken ? `${baseUrl}/addon/${rawToken}/manifest.json` : null;
  const webdavManifestUrl = rawToken ? `${baseUrl}/addon/${rawToken}/webdav/manifest.json` : null;

  return {
    account: {
      id: account.id,
      login: account.login,
      accountId: account.accountId,
      status: effectiveStatus,
      startDate: account.startDate,
      endDate: account.endDate,
      durationDays: account.durationDays,
    },
    activeDevices: activeDevicesList.devices.length,
    maxDevices: Number(limitRow[0]?.maxDevices ?? activeDevicesList.maxDevices ?? 0),
    canUseAddon,
    hasActiveLink: Boolean(activeToken),
    canRevealLink: Boolean(rawToken),
    tokenPrefix: activeToken?.tokenPrefix ?? null,
    allInOneManifestUrl,
    manifestUrl,
    webdavManifestUrl,
    effectiveBaseUrl: baseUrl,
    isPrivatePreviewHost: isPrivateOrAuthGatedBaseUrl(baseUrl),
    serverTime: nowIso,
  };
}

app.post('/api/client/login', async (req, res, next) => {
  try {
    const clientIp = getClientIp(req);
    const limit = clientLoginLimiter.check(clientIp);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({
        error: `Zbyt wiele nieudanych prób logowania. Spróbuj ponownie za ${limit.retryAfterSec} s.`,
      });
      return;
    }

    const rawLogin = typeof req.body?.login === 'string' ? req.body.login.trim() : '';
    const rawPassword = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!rawLogin || !rawPassword || rawLogin.length > 100 || rawPassword.length > 200) {
      res.status(400).json({ error: 'Podaj login i hasło konta.' });
      return;
    }

    const [account] = await db
      .select({
        id: accounts.id,
        login: accounts.login,
        passwordHash: accounts.passwordHash,
      })
      .from(accounts)
      .where(sql`lower(${accounts.login}) = ${rawLogin.toLowerCase()}`)
      .limit(1);

    if (!account || !account.passwordHash) {
      clientLoginLimiter.recordFailure(clientIp);
      res.status(401).json({ error: 'Nieprawidłowy login lub hasło.' });
      return;
    }

    const ok = await verifyPassword(rawPassword, account.passwordHash);
    if (!ok) {
      clientLoginLimiter.recordFailure(clientIp);
      res.status(401).json({ error: 'Nieprawidłowy login lub hasło.' });
      return;
    }

    clientLoginLimiter.reset(clientIp);
    const { token, expiresAtMs } = createClientSessionToken(account.id, account.login);
    const portalData = await buildClientPortalPayload(req, account.id);
    if (!portalData) {
      res.status(401).json({ error: 'Nieprawidłowy login lub hasło.' });
      return;
    }

    res.json({
      token,
      expiresAt: new Date(expiresAtMs).toISOString(),
      ...portalData,
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/client/me', requireClient, async (req: ClientAuthRequest, res, next) => {
  try {
    const portalData = await buildClientPortalPayload(req, req.clientSession!.accountRefId);
    if (!portalData) {
      res.status(401).json({ error: 'Konto nie istnieje lub zostało usunięte.' });
      return;
    }
    res.json(portalData);
  } catch (err) {
    next(err);
  }
});

app.post('/api/client/addon-link/rotate', requireClient, async (req: ClientAuthRequest, res, next) => {
  try {
    const accountRefId = req.clientSession!.accountRefId;
    const limit = clientRotateLimiter.check(accountRefId);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({
        error: `Zbyt częste generowanie linku. Spróbuj ponownie za ${limit.retryAfterSec} s.`,
      });
      return;
    }
    clientRotateLimiter.recordFailure(accountRefId);

    const [account] = await db
      .select({
        id: accounts.id,
        login: accounts.login,
        status: accounts.status,
        endDate: accounts.endDate,
      })
      .from(accounts)
      .where(eq(accounts.id, accountRefId))
      .limit(1);

    if (!account) {
      res.status(401).json({ error: 'Konto nie istnieje lub zostało usunięte.' });
      return;
    }
    if (account.status !== 'active' || Date.parse(account.endDate) <= Date.now()) {
      res.status(403).json({ error: 'Konto jest nieaktywne lub wygasło. Skontaktuj się z administratorem.' });
      return;
    }

    const { rawToken, prefix, hash } = generateAddonToken();
    const encryptedToken = encryptClientToken(rawToken);
    const nowIso = new Date().toISOString();
    const actor = `client:${account.login}`;

    const revokedCount = await db.transaction(async (tx) => {
      const revokedRows = await tx
        .update(addonTokens)
        .set({ isActive: false, revokedAt: nowIso })
        .where(and(eq(addonTokens.accountRefId, account.id), eq(addonTokens.isActive, true)))
        .returning({ id: addonTokens.id });

      await tx.insert(addonTokens).values({
        id: crypto.randomUUID(),
        accountRefId: account.id,
        tokenPrefix: prefix,
        tokenHash: hash,
        encryptedToken,
        isActive: true,
        lastAccessedAt: null,
        accessCount: 0,
        createdBy: actor,
        createdAt: nowIso,
        revokedAt: null,
      });

      return revokedRows.length;
    });

    await createAuditLog(db, {
      eventType: 'ADDON_LINK_ROTATED',
      actor,
      accountRefId: account.id,
      accountLogin: account.login,
      summary: `Klient ${account.login} wygenerował nowy link dodatku Nuvio (unieważniono: ${revokedCount}, nowy: ${prefix}...).`,
      details: { prefix, rotated: true, revokedCount, source: 'client_portal' },
    });

    const portalData = await buildClientPortalPayload(req, account.id);
    res.status(201).json({
      ...portalData,
      revokedCount,
    });
  } catch (err) {
    next(err);
  }
});

// Dashboard overview
app.get('/api/dashboard', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const expirationResult = await processExpiredAccounts(db, nuvioAdapter, 'system');
    const stats = await computeStats();
    const nowIso = new Date().toISOString();
    const sevenDaysIso = new Date(Date.now() + 7 * DAY_MS).toISOString();

    const [expiringRows, activeCountdownRows, latestExpiredRows, recentAuditRows, recentHistoryRows, integrationInfo] =
      await Promise.all([
        db
          .select()
          .from(accounts)
          .where(and(eq(accounts.status, 'active'), gt(accounts.endDate, nowIso), lte(accounts.endDate, sevenDaysIso)))
          .orderBy(asc(accounts.endDate))
          .limit(8),
        db
          .select()
          .from(accounts)
          .where(and(eq(accounts.status, 'active'), gt(accounts.endDate, nowIso)))
          .orderBy(asc(accounts.endDate))
          .limit(5),
        db
          .select()
          .from(accounts)
          .where(eq(accounts.status, 'expired'))
          .orderBy(desc(accounts.endDate))
          .limit(1),
        db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(8),
        db.select().from(subscriptionHistory).orderBy(desc(subscriptionHistory.createdAt)).limit(8),
        nuvioAdapter.getInfo(),
      ]);

    res.json({
      stats,
      expiringAccounts: expiringRows.map(sanitizeAccount),
      activeCountdowns: activeCountdownRows.map(sanitizeAccount),
      latestExpiredAccount: latestExpiredRows[0] ? sanitizeAccount(latestExpiredRows[0]) : null,
      recentLogs: recentAuditRows.map(sanitizeAuditLog),
      recentSubscriptions: recentHistoryRows.map(sanitizeSubscriptionHistory),
      integration: integrationInfo,
      newlyExpiredCount: expirationResult.expiredCount,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// List accounts
app.get('/api/accounts', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    await processExpiredAccounts(db, nuvioAdapter, 'system');
    const [rows, stats, usage, activeTokenRows] = await Promise.all([
      parseAccountListQuery(req.query),
      computeStats(),
      getUsageSummary(db).catch(() => ({
        recentSessions: [],
        limitsByAccount: {} as Record<string, number>,
        activeDevicesByAccount: {} as Record<string, number>,
        requestsByAddon: [],
      })),
      db
        .select({
          accountRefId: addonTokens.accountRefId,
          tokenPrefix: addonTokens.tokenPrefix,
          revokedAt: addonTokens.revokedAt,
        })
        .from(addonTokens)
        .where(eq(addonTokens.isActive, true))
        .orderBy(desc(addonTokens.createdAt)),
    ]);

    const activeTokenByAccount = new Map<string, string>();
    for (const tokenRow of activeTokenRows) {
      if (!tokenRow.revokedAt && !activeTokenByAccount.has(tokenRow.accountRefId)) {
        activeTokenByAccount.set(tokenRow.accountRefId, tokenRow.tokenPrefix);
      }
    }

    res.json({
      accounts: rows.map((row) => {
        const prefix = activeTokenByAccount.get(row.id) || null;
        return {
          ...sanitizeAccount(row),
          activeDevices: usage.activeDevicesByAccount[row.id] || 0,
          maxDevices: usage.limitsByAccount[row.id] || 0,
          hasActiveAddonLink: Boolean(prefix),
          activeTokenPrefix: prefix,
        };
      }),
      stats,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Export CSV (authenticated, formula-injection safe, UTF-8 BOM for Polish Excel)
app.get('/api/accounts/export.csv', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    await processExpiredAccounts(db, nuvioAdapter, 'system');
    const rows = await parseAccountListQuery(req.query);

    const headers = [
      'Login',
      'Identyfikator konta',
      'Status konta',
      'Data rozpoczęcia',
      'Data zakończenia',
      'Czas trwania (dni)',
      'Pozostało dni',
      'Status integracji Nuvio TV',
      'Notatki',
      'Utworzono',
    ];

    const nowMs = Date.now();
    const csvLines = [
      headers.map(neutralizeCsvCell).join(';'),
      ...rows.map((row) => {
        const remainingDays = Math.max(0, Math.ceil((Date.parse(row.endDate) - nowMs) / DAY_MS));
        return [
          row.login,
          row.accountId,
          getStatusLabelPl(row.status),
          row.startDate,
          row.endDate,
          row.durationDays,
          row.status === 'active' ? remainingDays : 0,
          getIntegrationLabelPl(row.integrationStatus),
          row.notes,
          row.createdAt,
        ]
          .map(neutralizeCsvCell)
          .join(';');
      }),
    ];

    await createAuditLog(db, {
      eventType: 'CSV_EXPORT',
      actor: getActor(req),
      summary: `Wyeksportowano listę kont do pliku CSV (${rows.length} rekordów).`,
      details: { exportedCount: rows.length },
    });

    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="nuvio-konta-${dateStamp}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(`\uFEFF${csvLines.join('\r\n')}`);
  } catch (err) {
    next(err);
  }
});

// Trigger expiration check manually or from live countdown hit zero
app.post('/api/accounts/check-expirations', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const result = await processExpiredAccounts(db, nuvioAdapter, getActor(req));
    res.json({
      ...result,
      stats: await computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Single account details
app.get('/api/accounts/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    await processExpiredAccounts(db, nuvioAdapter, 'system');
    const accountId = String(req.params.id || '');
    const rows = await db.select().from(accounts).where(eq(accounts.id, accountId)).limit(1);
    const row = rows[0];

    if (!row) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const [historyRows, logRows] = await Promise.all([
      db
        .select()
        .from(subscriptionHistory)
        .where(eq(subscriptionHistory.accountRefId, row.id))
        .orderBy(desc(subscriptionHistory.createdAt))
        .limit(50),
      db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.accountRefId, row.id))
        .orderBy(desc(auditLogs.createdAt))
        .limit(50),
    ]);

    res.json({
      account: sanitizeAccount(row),
      subscriptionHistory: historyRows.map(sanitizeSubscriptionHistory),
      auditLogs: logRows.map(sanitizeAuditLog),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Per-account watch history (titles launched via AIO / WebDAV addon links)
app.get('/api/accounts/:id/watch-history', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const accountId = String(req.params.id || '');
    const rows = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    if (!rows[0]) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }
    const items = await getAccountWatchHistory(db, rows[0].id, 30);
    res.json({
      items,
      retentionDays: WATCH_HISTORY_RETENTION_DAYS,
      maxPerAccount: WATCH_HISTORY_MAX_PER_ACCOUNT,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/accounts/:id/watch-history', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const accountId = String(req.params.id || '');
    const rows = await db
      .select({ id: accounts.id, login: accounts.login })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    const account = rows[0];
    if (!account) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }
    const deletedCount = await clearAccountWatchHistory(db, account.id);
    await createAuditLog(db, {
      eventType: 'WATCH_HISTORY_CLEARED',
      actor: getActor(req),
      accountRefId: account.id,
      accountLogin: account.login,
      summary: `Wyczyszczono historię oglądania konta ${account.login} (usunięto: ${deletedCount}).`,
      details: { deletedCount },
    });
    res.json({ ok: true, deletedCount, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

// Active devices and client IPs for a single account (admin-only, last 30 min)
app.get('/api/accounts/:id/active-devices', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const accountId = String(req.params.id || '');
    const rows = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1);
    if (!rows[0]) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }
    const result = await getActiveDevicesForAccount(db, rows[0].id);
    res.json({ ...result, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

// Quick-create ready-to-send Nuvio client account (account + password + device limit + addon link + message)
app.post('/api/accounts/quick-create', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const rawLogin = typeof req.body?.login === 'string' ? req.body.login.trim() : '';
    const rawAccountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : '';
    const rawPassword = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
    const rawNotes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 500) : '';
    const rawDurationDays = Number(req.body?.durationDays ?? 30);
    const rawMaxDevices = Number(req.body?.maxDevices ?? 2);
    const rawPublicBaseUrl =
      typeof req.body?.publicBaseUrl === 'string' ? req.body.publicBaseUrl.trim() : '';

    if (!Number.isInteger(rawDurationDays) || rawDurationDays < 1 || rawDurationDays > 3650) {
      res.status(400).json({ error: 'Czas trwania musi być liczbą całkowitą od 1 do 3650 dni.' });
      return;
    }
    if (!Number.isInteger(rawMaxDevices) || rawMaxDevices < 0 || rawMaxDevices > 50) {
      res.status(400).json({ error: 'Limit urządzeń musi być liczbą całkowitą od 0 do 50.' });
      return;
    }
    if (rawLogin && (rawLogin.length < 2 || rawLogin.length > 80)) {
      res.status(400).json({ error: 'Login musi mieć od 2 do 80 znaków.' });
      return;
    }
    if (rawAccountId && (rawAccountId.length < 2 || rawAccountId.length > 80)) {
      res.status(400).json({ error: 'Identyfikator konta musi mieć od 2 do 80 znaków.' });
      return;
    }
    if (rawPassword && (rawPassword.length < 6 || rawPassword.length > 128)) {
      res.status(400).json({ error: 'Hasło musi mieć od 6 do 128 znaków.' });
      return;
    }

    let overrideBaseUrl: string | null = null;
    if (rawPublicBaseUrl) {
      overrideBaseUrl = normalizePublicBaseUrl(rawPublicBaseUrl);
      if (!overrideBaseUrl) {
        res.status(400).json({
          error: 'Podaj poprawny publiczny adres serwera (np. https://twoja-domena.pl).',
        });
        return;
      }
    }

    let finalLogin = rawLogin;
    let finalAccountId = rawAccountId;
    if (!finalLogin || !finalAccountId) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidateLogin =
          rawLogin || `klient_${crypto.randomInt(1000, 9999)}${crypto.randomBytes(1).toString('hex')}`;
        const candidateCode =
          rawAccountId || `NUV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const dup = await db
          .select({ id: accounts.id })
          .from(accounts)
          .where(or(eq(accounts.login, candidateLogin), eq(accounts.accountId, candidateCode)))
          .limit(1);
        if (!dup[0]) {
          finalLogin = candidateLogin;
          finalAccountId = candidateCode;
          break;
        }
      }
      if (!finalLogin || !finalAccountId) {
        res.status(409).json({ error: 'Nie udało się wygenerować unikalnego loginu. Spróbuj ponownie.' });
        return;
      }
    } else {
      const existing = await db
        .select({ login: accounts.login, accountId: accounts.accountId })
        .from(accounts)
        .where(or(eq(accounts.login, finalLogin), eq(accounts.accountId, finalAccountId)))
        .limit(1);
      if (existing[0]) {
        const conflictField =
          existing[0].login.toLowerCase() === finalLogin.toLowerCase()
            ? 'loginu'
            : 'identyfikatora konta';
        res.status(409).json({ error: `Konto o podanym ${conflictField} już istnieje w bazie.` });
        return;
      }
    }

    const generatedPassword = rawPassword || crypto.randomBytes(12).toString('base64url');
    const passwordHash = await hashPassword(generatedPassword);
    const { rawToken, prefix, hash: tokenHash } = generateAddonToken();

    const now = new Date();
    const timestamp = now.toISOString();
    const endDateObj = new Date(now.getTime() + rawDurationDays * 24 * 60 * 60 * 1000);
    const endIso = endDateObj.toISOString();
    const accountRefId = crypto.randomUUID();
    const actor = getActor(req);

    const inserted = await db.transaction(async (tx) => {
      const [createdRow] = await tx
        .insert(accounts)
        .values({
          id: accountRefId,
          login: finalLogin,
          accountId: finalAccountId,
          passwordHash,
          startDate: timestamp,
          endDate: endIso,
          durationDays: rawDurationDays,
          status: 'active',
          notes: rawNotes,
          integrationStatus: 'not_configured',
          lastIntegrationSync: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        })
        .returning();

      if (rawMaxDevices > 0) {
        await tx.insert(accountLimits).values({
          accountRefId,
          maxDevices: rawMaxDevices,
          updatedAt: timestamp,
        });
      }

      await tx.insert(addonTokens).values({
        id: crypto.randomUUID(),
        accountRefId,
        tokenPrefix: prefix,
        tokenHash,
        encryptedToken: encryptClientToken(rawToken),
        isActive: true,
        lastAccessedAt: null,
        accessCount: 0,
        createdBy: actor,
        createdAt: timestamp,
        revokedAt: null,
      });

      await createSubscriptionHistory(tx, {
        accountRefId,
        accountLogin: finalLogin,
        accountCode: finalAccountId,
        action: 'Utworzono gotowe konto Nuvio',
        durationDays: rawDurationDays,
        previousEndDate: null,
        newEndDate: endIso,
        performedBy: actor,
      });

      await createAuditLog(tx, {
        eventType: 'ACCOUNT_QUICK_CREATED',
        actor,
        accountRefId,
        accountLogin: finalLogin,
        summary: `Utworzono gotowe konto Nuvio ${finalLogin} (${finalAccountId}) na ${rawDurationDays} dni z linkiem (${prefix}...).`,
        details: {
          accountId: finalAccountId,
          durationDays: rawDurationDays,
          maxDevices: rawMaxDevices,
          tokenPrefix: prefix,
        },
      });

      return createdRow;
    });

    const [savedPublicUrl, enabledProxies, stats] = await Promise.all([
      resolveSavedAddonPublicUrl(db),
      db
        .select({ id: proxiedAddons.id, name: proxiedAddons.name })
        .from(proxiedAddons)
        .where(eq(proxiedAddons.isEnabled, true))
        .orderBy(asc(proxiedAddons.sortOrder), asc(proxiedAddons.createdAt)),
      computeStats(),
    ]);

    const baseUrl = buildAddonBaseUrl(req, overrideBaseUrl, savedPublicUrl);
    const clientPortalUrl = `${baseUrl}/klient`;
    const allInOneManifestUrl = `${baseUrl}/addon/${rawToken}/all/manifest.json`;
    const manifestUrl = `${baseUrl}/addon/${rawToken}/manifest.json`;
    const webdavManifestUrl = `${baseUrl}/addon/${rawToken}/webdav/manifest.json`;
    const endDatePl = new Intl.DateTimeFormat('pl-PL', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(endDateObj);
    const limitText = rawMaxDevices > 0 ? `${rawMaxDevices} urz.` : 'bez limitu';

    const clientMessage = [
      'Twoje gotowe konto Nuvio jest aktywne!',
      `Login: ${finalLogin}`,
      `ID konta: ${finalAccountId}`,
      `Hasło: ${generatedPassword}`,
      `Ważne do: ${endDatePl} (${rawDurationDays} dni)`,
      `Limit urządzeń: ${limitText}`,
      '',
      'Panel klienta (logowanie, status i link):',
      clientPortalUrl,
      '',
      'Link dodatku All-in-One (wklej w Nuvio):',
      allInOneManifestUrl,
      '',
      'Jak zainstalować:',
      '1. Otwórz aplikację Nuvio.',
      '2. Wejdź w Ustawienia -> Dodatki (Addons) -> Dodaj dodatek.',
      '3. Wklej powyższy link i zatwierdź.',
    ].join('\n');

    res.status(201).json({
      account: {
        ...sanitizeAccount(inserted),
        activeDevices: 0,
        maxDevices: rawMaxDevices,
        hasActiveAddonLink: true,
        activeTokenPrefix: prefix,
      },
      generatedPassword,
      maxDevices: rawMaxDevices,
      clientPortalUrl,
      allInOneManifestUrl,
      manifestUrl,
      webdavManifestUrl,
      proxyLinks: enabledProxies.map((proxy) => ({
        proxyId: proxy.id,
        name: proxy.name,
        manifestUrl: `${baseUrl}/addon/${rawToken}/p/${proxy.id}/manifest.json`,
      })),
      clientMessage,
      effectiveBaseUrl: baseUrl,
      isPrivatePreviewHost: isPrivateOrAuthGatedBaseUrl(baseUrl),
      tokenPrefix: prefix,
      stats,
      serverTime: timestamp,
    });
  } catch (err) {
    next(err);
  }
});

// Create new account
app.post('/api/accounts', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const parsed = createAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const existingRows = await db
      .select({ login: accounts.login, accountId: accounts.accountId })
      .from(accounts)
      .where(or(eq(accounts.login, parsed.data.login), eq(accounts.accountId, parsed.data.accountId)))
      .limit(1);
    const existing = existingRows[0];

    if (existing) {
      const conflictField =
        existing.login.toLowerCase() === parsed.data.login.toLowerCase()
          ? 'loginu'
          : 'identyfikatora konta';
      res.status(409).json({ error: `Konto o podanym ${conflictField} już istnieje w bazie.` });
      return;
    }

    const now = new Date();
    const startDateObj = parsed.data.startDate ? new Date(parsed.data.startDate) : now;
    const durationMs = computeDurationMs(parsed.data);
    const storedDurationDays = durationToStoredDays(durationMs);
    const durationLabel = formatDurationPl(parsed.data);
    const endDateObj = new Date(startDateObj.getTime() + durationMs);
    const status = endDateObj.getTime() <= now.getTime() ? 'expired' : 'active';
    const id = crypto.randomUUID();
    const passwordHash = parsed.data.password ? await hashPassword(parsed.data.password) : null;
    const actor = getActor(req);

    const adapterResult = await nuvioAdapter.syncAccount({
      accountId: parsed.data.accountId,
      login: parsed.data.login,
      status,
      endDate: endDateObj.toISOString(),
    });

    const timestamp = now.toISOString();
    const syncTime = adapterResult.executed ? timestamp : null;

    const created = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(accounts)
        .values({
          id,
          login: parsed.data.login,
          accountId: parsed.data.accountId,
          passwordHash,
          startDate: startDateObj.toISOString(),
          endDate: endDateObj.toISOString(),
          durationDays: storedDurationDays,
          status,
          notes: parsed.data.notes || '',
          integrationStatus: adapterResult.integrationStatus,
          lastIntegrationSync: syncTime,
          createdAt: timestamp,
          updatedAt: timestamp,
        })
        .returning();

      await createSubscriptionHistory(tx, {
        accountRefId: id,
        accountLogin: parsed.data.login,
        accountCode: parsed.data.accountId,
        action: 'Utworzono abonament',
        durationDays: parsed.data.durationDays,
        previousEndDate: null,
        newEndDate: endDateObj.toISOString(),
        performedBy: actor,
      });

      await createAuditLog(tx, {
        eventType: 'ACCOUNT_CREATED',
        actor,
        accountRefId: id,
        accountLogin: parsed.data.login,
        summary: `Dodano konto ${parsed.data.login} (${parsed.data.accountId}) na ${durationLabel}.`,
        details: {
          accountId: parsed.data.accountId,
          durationDays: parsed.data.durationDays,
          durationHours: parsed.data.durationHours,
          durationMinutes: parsed.data.durationMinutes,
          status,
          hasPassword: Boolean(passwordHash),
          integrationStatus: adapterResult.integrationStatus,
        },
      });

      if (status === 'expired') {
        await createNotification(tx, {
          type: 'expired',
          title: `Konto utworzone jako wygasłe: ${parsed.data.login}`,
          message: `Wybrany okres abonamentu już minął. Konto ${parsed.data.login} ma status wygasłe.`,
          accountRefId: id,
          accountLogin: parsed.data.login,
        });
      }

      return inserted!;
    });

    res.status(201).json({
      account: sanitizeAccount(created),
      integrationMessage: adapterResult.message,
      stats: await computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Update account
app.patch('/api/accounts/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(accounts).where(eq(accounts.id, targetId)).limit(1);
    const existing = existingRows[0];

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const parsed = updateAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const nextLogin = parsed.data.login ?? existing.login;
    const nextAccountId = parsed.data.accountId ?? existing.accountId;

    const duplicates = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(or(eq(accounts.login, nextLogin), eq(accounts.accountId, nextAccountId)), ne(accounts.id, existing.id)))
      .limit(1);

    if (duplicates.length > 0) {
      res.status(409).json({ error: 'Inne konto używa już tego loginu lub identyfikatora.' });
      return;
    }

    const nextStart = parsed.data.startDate ? new Date(parsed.data.startDate).toISOString() : existing.startDate;
    const nextEnd = parsed.data.endDate ? new Date(parsed.data.endDate).toISOString() : existing.endDate;

    if (Date.parse(nextEnd) <= Date.parse(nextStart)) {
      res.status(400).json({ error: 'Data zakończenia musi być późniejsza niż data rozpoczęcia.' });
      return;
    }

    const nextDurationDays = Math.max(
      1,
      Math.min(3650, Math.round((Date.parse(nextEnd) - Date.parse(nextStart)) / DAY_MS)),
    );
    const nextNotes = parsed.data.notes !== undefined ? parsed.data.notes : existing.notes;
    const nextPasswordHash = parsed.data.newPassword
      ? await hashPassword(parsed.data.newPassword)
      : existing.passwordHash;

    let nextStatus = existing.status;
    if (existing.status === 'expired' && Date.parse(nextEnd) > Date.now()) {
      nextStatus = 'active';
    } else if (existing.status === 'active' && Date.parse(nextEnd) <= Date.now()) {
      nextStatus = 'expired';
    }

    const timestamp = new Date().toISOString();
    const actor = getActor(req);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(accounts)
        .set({
          login: nextLogin,
          accountId: nextAccountId,
          passwordHash: nextPasswordHash,
          startDate: nextStart,
          endDate: nextEnd,
          durationDays: nextDurationDays,
          status: nextStatus,
          notes: nextNotes,
          updatedAt: timestamp,
        })
        .where(eq(accounts.id, existing.id))
        .returning();

      if (nextEnd !== existing.endDate) {
        await createSubscriptionHistory(tx, {
          accountRefId: existing.id,
          accountLogin: nextLogin,
          accountCode: nextAccountId,
          action: 'Zmieniono daty abonamentu',
          durationDays: nextDurationDays,
          previousEndDate: existing.endDate,
          newEndDate: nextEnd,
          performedBy: actor,
        });
      }

      const changedFields: string[] = [];
      if (nextLogin !== existing.login) changedFields.push('login');
      if (nextAccountId !== existing.accountId) changedFields.push('identyfikator');
      if (parsed.data.newPassword) changedFields.push('hasło');
      if (nextStart !== existing.startDate) changedFields.push('data startu');
      if (nextEnd !== existing.endDate) changedFields.push('data zakończenia');
      if (nextNotes !== existing.notes) changedFields.push('notatki');
      if (nextStatus !== existing.status) changedFields.push('status');

      await createAuditLog(tx, {
        eventType: 'ACCOUNT_UPDATED',
        actor,
        accountRefId: existing.id,
        accountLogin: nextLogin,
        summary: `Zaktualizowano konto ${nextLogin}${changedFields.length ? ` (${changedFields.join(', ')})` : ''}.`,
        details: {
          changedFields,
          previousStatus: existing.status,
          newStatus: nextStatus,
        },
      });

      return row!;
    });

    res.json({
      account: sanitizeAccount(updated),
      stats: await computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Renew subscription
app.post('/api/accounts/:id/renew', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(accounts).where(eq(accounts.id, targetId)).limit(1);
    const existing = existingRows[0];

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const parsed = renewAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const nowMs = Date.now();
    const currentEndMs = Date.parse(existing.endDate);
    const baseMs =
      parsed.data.mode === 'extend' && Number.isFinite(currentEndMs) && currentEndMs > nowMs
        ? currentEndMs
        : nowMs;

    const newStartIso = parsed.data.mode === 'from_now' ? new Date(nowMs).toISOString() : existing.startDate;
    const durationMs = computeDurationMs(parsed.data);
    const storedDurationDays = durationToStoredDays(durationMs);
    const durationLabel = formatDurationPl(parsed.data);
    const newEndIso = new Date(baseMs + durationMs).toISOString();

    const adapterResult = await nuvioAdapter.unblockAccount({
      accountId: existing.accountId,
      login: existing.login,
      reason: 'subscription_renewed',
    });

    const timestamp = new Date(nowMs).toISOString();
    const actor = getActor(req);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(accounts)
        .set({
          startDate: newStartIso,
          endDate: newEndIso,
          durationDays: storedDurationDays,
          status: 'active',
          integrationStatus: adapterResult.integrationStatus,
          lastIntegrationSync: adapterResult.executed ? timestamp : existing.lastIntegrationSync,
          updatedAt: timestamp,
        })
        .where(eq(accounts.id, existing.id))
        .returning();

      await createSubscriptionHistory(tx, {
        accountRefId: existing.id,
        accountLogin: existing.login,
        accountCode: existing.accountId,
        action:
          parsed.data.mode === 'extend'
            ? `Przedłużono (+${durationLabel})`
            : `Odnowiono od dziś (${durationLabel})`,
        durationDays: parsed.data.durationDays,
        previousEndDate: existing.endDate,
        newEndDate: newEndIso,
        performedBy: actor,
      });

      await createAuditLog(tx, {
        eventType: 'SUBSCRIPTION_RENEWED',
        actor,
        accountRefId: existing.id,
        accountLogin: existing.login,
        summary: `Odnowiono abonament konta ${existing.login} o ${durationLabel}.`,
        details: {
          mode: parsed.data.mode,
          durationDays: parsed.data.durationDays,
          durationHours: parsed.data.durationHours,
          durationMinutes: parsed.data.durationMinutes,
          previousEndDate: existing.endDate,
          newEndDate: newEndIso,
          integrationMessage: adapterResult.message,
        },
      });

      await createNotification(tx, {
        type: 'info',
        title: `Odnowiono abonament: ${existing.login}`,
        message: `Abonament konta ${existing.login} został ustawiony do ${new Date(newEndIso).toLocaleString('pl-PL')}.`,
        accountRefId: existing.id,
        accountLogin: existing.login,
      });

      return row!;
    });

    res.json({
      account: sanitizeAccount(updated),
      integrationMessage: adapterResult.message,
      stats: await computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Change account status manually (active / suspended / expired)
app.post('/api/accounts/:id/status', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(accounts).where(eq(accounts.id, targetId)).limit(1);
    const existing = existingRows[0];

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const parsed = changeAccountStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    if (parsed.data.status === 'active' && Date.parse(existing.endDate) <= Date.now()) {
      res.status(400).json({
        error: 'Nie można aktywować konta z wygasłą datą abonamentu. Najpierw przedłuż abonament.',
      });
      return;
    }

    const adapterResult =
      parsed.data.status === 'active'
        ? await nuvioAdapter.unblockAccount({
            accountId: existing.accountId,
            login: existing.login,
            reason: parsed.data.reason || 'manual_activation',
          })
        : await nuvioAdapter.blockAccount({
            accountId: existing.accountId,
            login: existing.login,
            reason: parsed.data.reason || `manual_${parsed.data.status}`,
          });

    const timestamp = new Date().toISOString();
    const actor = getActor(req);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(accounts)
        .set({
          status: parsed.data.status,
          integrationStatus: adapterResult.integrationStatus,
          lastIntegrationSync: adapterResult.executed ? timestamp : existing.lastIntegrationSync,
          updatedAt: timestamp,
        })
        .where(eq(accounts.id, existing.id))
        .returning();

      await createAuditLog(tx, {
        eventType: 'STATUS_CHANGED',
        actor,
        accountRefId: existing.id,
        accountLogin: existing.login,
        summary: `Zmieniono status konta ${existing.login}: ${getStatusLabelPl(existing.status)} → ${getStatusLabelPl(parsed.data.status)}.`,
        details: {
          previousStatus: existing.status,
          newStatus: parsed.data.status,
          reason: parsed.data.reason,
          integrationMessage: adapterResult.message,
        },
      });

      await createNotification(tx, {
        type: parsed.data.status === 'active' ? 'info' : 'warning',
        title: `Zmiana statusu: ${existing.login}`,
        message: `Status konta zmieniono na ${getStatusLabelPl(parsed.data.status)}. ${adapterResult.message}`,
        accountRefId: existing.id,
        accountLogin: existing.login,
      });

      return row!;
    });

    res.json({
      account: sanitizeAccount(updated),
      integrationMessage: adapterResult.message,
      stats: await computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Manually rotate account password and revoke active remote sessions
app.post('/api/accounts/:id/rotate-password', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(accounts).where(eq(accounts.id, targetId)).limit(1);
    const existing = existingRows[0];

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const newPassword = crypto.randomBytes(18).toString('base64url');
    const passwordHash = await hashPassword(newPassword);

    const adapterResult = await nuvioAdapter.rotatePasswordAndLogout({
      accountId: existing.accountId,
      login: existing.login,
      newPassword,
      reason: 'admin_manual_rotate',
      alsoBlock: existing.status !== 'active',
    });

    const timestamp = new Date().toISOString();
    const actor = getActor(req);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(accounts)
        .set({
          passwordHash,
          integrationStatus: adapterResult.integrationStatus,
          lastIntegrationSync: adapterResult.executed ? timestamp : existing.lastIntegrationSync,
          updatedAt: timestamp,
        })
        .where(eq(accounts.id, existing.id))
        .returning();

      await createAuditLog(tx, {
        eventType: 'PASSWORD_ROTATED_MANUAL',
        actor,
        accountRefId: existing.id,
        accountLogin: existing.login,
        summary: adapterResult.executed
          ? `Administrator zmienił hasło i wylogował sesje konta ${existing.login}.`
          : `Administrator zrotował lokalny skrót hasła konta ${existing.login}. ${adapterResult.message}`,
        details: {
          accountId: existing.accountId,
          remoteExecuted: adapterResult.executed,
          integrationStatus: adapterResult.integrationStatus,
          alsoBlocked: existing.status !== 'active',
        },
      });

      await createNotification(tx, {
        type: 'info',
        title: `Rotacja hasła: ${existing.login}`,
        message: adapterResult.executed
          ? `Wygenerowano nowe hasło i unieważniono aktywne sesje konta ${existing.login}.`
          : `Zrotowano lokalne hasło konta ${existing.login}. ${adapterResult.message}`,
        accountRefId: existing.id,
        accountLogin: existing.login,
      });

      return row!;
    });

    res.json({
      newPassword,
      account: sanitizeAccount(updated),
      integrationMessage: adapterResult.message,
      remoteExecuted: adapterResult.executed,
      serverTime: timestamp,
    });
  } catch (err) {
    next(err);
  }
});

// Delete account
app.delete('/api/accounts/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(accounts).where(eq(accounts.id, targetId)).limit(1);
    const existing = existingRows[0];

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const actor = getActor(req);

    await db.transaction(async (tx) => {
      await createSubscriptionHistory(tx, {
        accountRefId: existing.id,
        accountLogin: existing.login,
        accountCode: existing.accountId,
        action: 'Usunięto konto',
        durationDays: existing.durationDays,
        previousEndDate: existing.endDate,
        newEndDate: null,
        performedBy: actor,
      });

      await createAuditLog(tx, {
        eventType: 'ACCOUNT_DELETED',
        actor,
        accountRefId: null,
        accountLogin: existing.login,
        summary: `Usunięto konto ${existing.login} (${existing.accountId}).`,
        details: {
          accountId: existing.accountId,
          previousStatus: existing.status,
          endDate: existing.endDate,
        },
      });

      await tx.delete(accounts).where(eq(accounts.id, existing.id));
    });

    res.json({
      ok: true,
      stats: await computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// History (subscription changes + audit logs)
app.get('/api/history', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
    const eventType = typeof req.query.eventType === 'string' ? req.query.eventType.trim() : 'all';
    const pattern = search ? `%${search}%` : '';

    const subWhere = search
      ? or(
          ilike(subscriptionHistory.accountLogin, pattern),
          ilike(subscriptionHistory.accountCode, pattern),
          ilike(subscriptionHistory.action, pattern),
          ilike(subscriptionHistory.performedBy, pattern),
        )
      : undefined;

    const logConditions = [];
    if (search) {
      logConditions.push(
        or(
          ilike(auditLogs.summary, pattern),
          ilike(sql`COALESCE(${auditLogs.accountLogin}, '')`, pattern),
          ilike(auditLogs.actor, pattern),
        ),
      );
    }
    if (eventType && eventType !== 'all') {
      logConditions.push(eq(auditLogs.eventType, eventType));
    }

    const [subRows, logRows] = await Promise.all([
      db
        .select()
        .from(subscriptionHistory)
        .where(subWhere)
        .orderBy(desc(subscriptionHistory.createdAt))
        .limit(200),
      db
        .select()
        .from(auditLogs)
        .where(logConditions.length > 0 ? and(...logConditions) : undefined)
        .orderBy(desc(auditLogs.createdAt))
        .limit(200),
    ]);

    res.json({
      subscriptionHistory: subRows.map(sanitizeSubscriptionHistory),
      auditLogs: logRows.map(sanitizeAuditLog),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Notifications
app.get('/api/notifications', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const [rows, unreadRows] = await Promise.all([
      db.select().from(notifications).orderBy(desc(notifications.createdAt)).limit(100),
      db.select({ total: sql<number>`count(*)::int` }).from(notifications).where(eq(notifications.isRead, false)),
    ]);

    res.json({
      notifications: rows.map(sanitizeNotification),
      unreadCount: Number(unreadRows[0]?.total || 0),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/notifications/:id/read', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    await db.update(notifications).set({ isRead: true }).where(eq(notifications.id, targetId));
    const [unread] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(notifications)
      .where(eq(notifications.isRead, false));
    res.json({ ok: true, unreadCount: Number(unread?.total || 0) });
  } catch (err) {
    next(err);
  }
});

app.post('/api/notifications/read-all', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    await db.update(notifications).set({ isRead: true }).where(eq(notifications.isRead, false));
    res.json({ ok: true, unreadCount: 0 });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/notifications/clear-read', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    await db.delete(notifications).where(eq(notifications.isRead, true));
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Nuvio TV integration adapter info, config, health-check & sync
app.get('/api/integration/nuvio', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const [pendingRows, recentEventRows, integrationInfo] = await Promise.all([
      db
        .select()
        .from(accounts)
        .where(inArray(accounts.integrationStatus, ['pending_manual', 'error']))
        .orderBy(desc(accounts.updatedAt))
        .limit(100),
      db
        .select()
        .from(auditLogs)
        .where(inArray(auditLogs.eventType, ['INTEGRATION_SYNC', 'INTEGRATION_CONFIG_UPDATED', 'AUTO_EXPIRE']))
        .orderBy(desc(auditLogs.createdAt))
        .limit(15),
      nuvioAdapter.getInfo(),
    ]);

    res.json({
      integration: integrationInfo,
      pendingAccounts: pendingRows.map(sanitizeAccount),
      recentEvents: recentEventRows.map(sanitizeAuditLog),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.put('/api/integration/nuvio/config', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    if (config.nuvio.enabled) {
      res.status(409).json({
        error:
          'Konfiguracja integracji jest wymuszona przez zmienne środowiskowe (NUVIO_ADAPTER_ENABLED=true). Zmień ustawienia w konfiguracji serwera.',
      });
      return;
    }

    const parsed = updateNuvioIntegrationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const existingRows = await db
      .select()
      .from(integrationSettings)
      .where(eq(integrationSettings.id, 'nuvio'))
      .limit(1);
    const existing = existingRows[0];

    const trimmedUrl = parsed.data.baseUrl.replace(/\/+$/, '');
    if (parsed.data.mode !== 'disabled') {
      const check = validateExternalHttpsUrl(trimmedUrl);
      if (!check.valid) {
        res.status(400).json({ error: check.reason || 'Podaj poprawny publiczny adres HTTPS.' });
        return;
      }
    }

    const nextApiKey = parsed.data.clearApiKey
      ? ''
      : parsed.data.apiKey && parsed.data.apiKey.length > 0
        ? parsed.data.apiKey
        : existing?.apiKey || '';

    const nextWebhookSecret = parsed.data.clearWebhookSecret
      ? ''
      : parsed.data.webhookSecret && parsed.data.webhookSecret.length > 0
        ? parsed.data.webhookSecret
        : existing?.webhookSecret || '';

    if (parsed.data.mode === 'supabase_admin' && !nextApiKey) {
      res.status(400).json({
        error: 'Tryb Nuvio TV / Supabase Admin API wymaga podania klucza Service Role.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const actor = getActor(req);

    await db
      .insert(integrationSettings)
      .values({
        id: 'nuvio',
        mode: parsed.data.mode,
        baseUrl: trimmedUrl,
        apiKey: nextApiKey,
        webhookSecret: nextWebhookSecret,
        timeoutMs: parsed.data.timeoutMs,
        blockOnExpire: parsed.data.blockOnExpire,
        unblockOnRenew: parsed.data.unblockOnRenew,
        rotatePasswordOnExpire: parsed.data.rotatePasswordOnExpire,
        revokeAddonOnExpire: parsed.data.revokeAddonOnExpire,
        updatedBy: actor,
        updatedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: integrationSettings.id,
        set: {
          mode: parsed.data.mode,
          baseUrl: trimmedUrl,
          apiKey: nextApiKey,
          webhookSecret: nextWebhookSecret,
          timeoutMs: parsed.data.timeoutMs,
          blockOnExpire: parsed.data.blockOnExpire,
          unblockOnRenew: parsed.data.unblockOnRenew,
          rotatePasswordOnExpire: parsed.data.rotatePasswordOnExpire,
          revokeAddonOnExpire: parsed.data.revokeAddonOnExpire,
          updatedBy: actor,
          updatedAt: nowIso,
        },
      });

    await createAuditLog(db, {
      eventType: 'INTEGRATION_CONFIG_UPDATED',
      actor,
      summary: `Zaktualizowano konfigurację integracji Nuvio TV (tryb: ${parsed.data.mode}).`,
      details: {
        mode: parsed.data.mode,
        hasBaseUrl: Boolean(trimmedUrl),
        hasApiKey: Boolean(nextApiKey),
        hasWebhookSecret: Boolean(nextWebhookSecret),
        blockOnExpire: parsed.data.blockOnExpire,
        unblockOnRenew: parsed.data.unblockOnRenew,
        rotatePasswordOnExpire: parsed.data.rotatePasswordOnExpire,
        revokeAddonOnExpire: parsed.data.revokeAddonOnExpire,
      },
    });

    res.json({
      integration: await nuvioAdapter.getInfo(),
      message: 'Konfiguracja integracji Nuvio TV została zapisana.',
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/integration/nuvio/health-check', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const result = await nuvioAdapter.healthCheck();
    await createAuditLog(db, {
      eventType: 'INTEGRATION_SYNC',
      actor: getActor(req),
      summary: `Test połączenia Nuvio TV: ${result.message}`,
      details: {
        reachable: result.reachable,
        httpStatus: result.httpStatus,
        latencyMs: result.latencyMs,
      },
    });
    res.json({
      ...result,
      integration: await nuvioAdapter.getInfo(),
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/integration/nuvio/sync/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const accountRows = await db.select().from(accounts).where(eq(accounts.id, targetId)).limit(1);
    const account = accountRows[0];

    if (!account) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const result = await nuvioAdapter.syncAccount({
      accountId: account.accountId,
      login: account.login,
      status: account.status as 'active' | 'expired' | 'suspended',
      endDate: account.endDate,
    });

    const nowIso = new Date().toISOString();
    await db
      .update(accounts)
      .set({
        integrationStatus: result.integrationStatus,
        lastIntegrationSync: result.executed ? nowIso : account.lastIntegrationSync,
        updatedAt: nowIso,
      })
      .where(eq(accounts.id, account.id));

    await createAuditLog(db, {
      eventType: 'INTEGRATION_SYNC',
      actor: getActor(req),
      accountRefId: account.id,
      accountLogin: account.login,
      summary: `Synchronizacja konta ${account.login} z Nuvio TV: ${result.message}`,
      details: {
        executed: result.executed,
        integrationStatus: result.integrationStatus,
        httpStatus: result.httpStatus,
        latencyMs: result.latencyMs,
      },
    });

    res.json({
      ...result,
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/integration/nuvio/sync-pending', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const pendingRows = await db
      .select()
      .from(accounts)
      .where(inArray(accounts.integrationStatus, ['pending_manual', 'error']))
      .orderBy(asc(accounts.updatedAt))
      .limit(50);

    let syncedCount = 0;
    let failedCount = 0;

    for (const account of pendingRows) {
      const result = await nuvioAdapter.syncAccount({
        accountId: account.accountId,
        login: account.login,
        status: account.status as 'active' | 'expired' | 'suspended',
        endDate: account.endDate,
      });

      const nowIso = new Date().toISOString();
      await db
        .update(accounts)
        .set({
          integrationStatus: result.integrationStatus,
          lastIntegrationSync: result.executed ? nowIso : account.lastIntegrationSync,
          updatedAt: nowIso,
        })
        .where(eq(accounts.id, account.id));

      if (result.executed) {
        syncedCount += 1;
      } else {
        failedCount += 1;
      }
    }

    await createAuditLog(db, {
      eventType: 'INTEGRATION_SYNC',
      actor: getActor(req),
      summary: `Synchronizacja zbiorcza Nuvio TV: zsynchronizowano ${syncedCount}, pozostało/błędy: ${failedCount}.`,
      details: { total: pendingRows.length, syncedCount, failedCount },
    });

    res.json({
      total: pendingRows.length,
      syncedCount,
      failedCount,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Admin API key management routes
app.get('/api/api-keys', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const rows = await db.select().from(apiKeys).orderBy(desc(apiKeys.createdAt));
    res.json({
      apiKeys: rows.map(sanitizeApiKey),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/api-keys', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const parsed = createApiKeySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const { rawKey, prefix, hash } = generateApiKey();
    const id = crypto.randomUUID();
    const now = new Date();
    const expiresAt = parsed.data.expiresInDays
      ? new Date(now.getTime() + parsed.data.expiresInDays * DAY_MS).toISOString()
      : null;
    const uniqueScopes = Array.from(new Set(parsed.data.scopes));
    const actor = getActor(req);

    const [created] = await db
      .insert(apiKeys)
      .values({
        id,
        name: parsed.data.name,
        keyPrefix: prefix,
        keyHash: hash,
        scopesJson: JSON.stringify(uniqueScopes),
        isActive: true,
        expiresAt,
        requestCount: 0,
        createdBy: actor,
        createdAt: now.toISOString(),
      })
      .returning();

    await createAuditLog(db, {
      eventType: 'API_KEY_CREATED',
      actor,
      summary: `Utworzono klucz API "${parsed.data.name}" (${prefix}...).`,
      details: { prefix, scopes: uniqueScopes, expiresAt },
    });

    res.status(201).json({
      apiKey: sanitizeApiKey(created!),
      rawKey,
      serverTime: now.toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/api-keys/:id/revoke', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(apiKeys).where(eq(apiKeys.id, targetId)).limit(1);
    const existing = existingRows[0];

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego klucza API.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const [updated] = await db
      .update(apiKeys)
      .set({ isActive: false, revokedAt: nowIso })
      .where(eq(apiKeys.id, existing.id))
      .returning();

    await createAuditLog(db, {
      eventType: 'API_KEY_REVOKED',
      actor: getActor(req),
      summary: `Unieważniono klucz API "${existing.name}" (${existing.keyPrefix}...).`,
      details: { prefix: existing.keyPrefix },
    });

    res.json({ apiKey: sanitizeApiKey(updated!) });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/api-keys/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(apiKeys).where(eq(apiKeys.id, targetId)).limit(1);
    const existing = existingRows[0];

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego klucza API.' });
      return;
    }

    await db.delete(apiKeys).where(eq(apiKeys.id, existing.id));

    await createAuditLog(db, {
      eventType: 'API_KEY_DELETED',
      actor: getActor(req),
      summary: `Usunięto klucz API "${existing.name}" (${existing.keyPrefix}...).`,
      details: { prefix: existing.keyPrefix },
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Persist public addon server URL in PostgreSQL app_settings
app.put('/api/addon/public-url', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const raw = typeof req.body?.publicBaseUrl === 'string' ? req.body.publicBaseUrl.trim() : '';
    let normalized = '';
    if (raw) {
      const check = normalizePublicBaseUrl(raw);
      if (!check) {
        res.status(400).json({
          error: 'Podaj poprawny publiczny adres serwera (np. https://twoja-domena.pl, bez ścieżki i parametrów).',
        });
        return;
      }
      normalized = check;
    }

    const nowIso = new Date().toISOString();
    const actor = getActor(req);

    await db
      .insert(appSettings)
      .values({
        id: 'default',
        addonPublicUrl: normalized,
        updatedBy: actor,
        updatedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: appSettings.id,
        set: {
          addonPublicUrl: normalized,
          updatedBy: actor,
          updatedAt: nowIso,
        },
      });

    await createAuditLog(db, {
      eventType: 'ADDON_PUBLIC_URL_UPDATED',
      actor,
      summary: normalized
        ? `Zapisano publiczny adres serwera dodatku: ${normalized}.`
        : 'Wyczyszczono zapisany publiczny adres serwera dodatku.',
      details: { addonPublicUrl: normalized || null },
    });

    const effectiveBaseUrl = buildAddonBaseUrl(req, null, normalized || null);
    res.json({
      savedPublicUrl: normalized || null,
      effectiveBaseUrl,
      isPrivatePreviewHost: isPrivateOrAuthGatedBaseUrl(effectiveBaseUrl),
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

// Verify whether the configured public addon server URL actually serves this addon backend
app.get('/api/addon/public-url/check', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
    const effectiveBaseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
    if (!savedPublicUrl) {
      res.json({
        configured: false,
        url: effectiveBaseUrl,
        reachable: false,
        isCurrentVersion: false,
        httpStatus: null,
        message: 'Nie ustawiono jeszcze publicznego adresu serwera.',
      });
      return;
    }

    const urlCheck = validateExternalMediaUrl(`${savedPublicUrl}/addon/info`);
    if (!urlCheck.valid || !urlCheck.url) {
      res.json({
        configured: true,
        url: savedPublicUrl,
        reachable: false,
        isCurrentVersion: false,
        httpStatus: null,
        message: 'Zapisany adres nie jest publicznym adresem HTTPS/HTTP.',
      });
      return;
    }

    try {
      const response = await fetch(urlCheck.url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
      });
      const ct = response.headers.get('content-type') || '';
      if (!response.ok || !ct.includes('application/json')) {
        res.json({
          configured: true,
          url: savedPublicUrl,
          reachable: false,
          isCurrentVersion: false,
          httpStatus: response.status,
          message:
            response.status === 404
              ? `Serwer ${savedPublicUrl} zwrócił HTTP 404 — wdróż najnowszą wersję aplikacji (przez GitHub / Render), zanim Nuvio będzie mogło pobrać dodatek.`
              : `Serwer ${savedPublicUrl} odpowiedział kodem HTTP ${response.status} zamiast manifestu dodatku.`,
        });
        return;
      }

      const data = (await response.json().catch(() => null)) as { protocol?: unknown } | null;
      const hasAddonProtocol = data?.protocol === 'stremio-nuvio-addon-v3';
      let iptvRouteReady = false;
      if (hasAddonProtocol) {
        const iptvProbe = await fetch(`${savedPublicUrl}/addon/probe_check/iptv/manifest.json`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
        }).catch(() => null);
        // Expected 404 JSON {"error": ...} means the Express IPTV route exists; HTML "Cannot GET" means old build
        if (iptvProbe) {
          const probeCt = iptvProbe.headers.get('content-type') || '';
          iptvRouteReady = probeCt.includes('application/json');
        }
      }

      res.json({
        configured: true,
        url: savedPublicUrl,
        reachable: hasAddonProtocol,
        isCurrentVersion: hasAddonProtocol && iptvRouteReady,
        httpStatus: response.status,
        message: !hasAddonProtocol
          ? `Serwer ${savedPublicUrl} nie udostępnia jeszcze protokołu dodatku Nuvio.`
          : iptvRouteReady
            ? 'Publiczny serwer dodatku i IPTV działa poprawnie.'
            : `Serwer ${savedPublicUrl} działa, ale nie ma jeszcze wdrożonej wersji z obsługą IPTV. Zaktualizuj wdrożenie na Render.`,
      });
    } catch {
      res.json({
        configured: true,
        url: savedPublicUrl,
        reachable: false,
        isCurrentVersion: false,
        httpStatus: null,
        message: `Nie udało się połączyć z adresem ${savedPublicUrl}. Sprawdź, czy serwer jest uruchomiony.`,
      });
    }
  } catch (err) {
    next(err);
  }
});

// Admin Nuvio addon link management
app.get('/api/addon/links', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const [rows, savedPublicUrl] = await Promise.all([
      db
        .select({
          id: accounts.id,
          login: accounts.login,
          accountId: accounts.accountId,
          status: accounts.status,
          endDate: accounts.endDate,
          tokenId: addonTokens.id,
          tokenPrefix: addonTokens.tokenPrefix,
          isActive: addonTokens.isActive,
          lastAccessedAt: addonTokens.lastAccessedAt,
          accessCount: addonTokens.accessCount,
          tokenCreatedAt: addonTokens.createdAt,
          revokedAt: addonTokens.revokedAt,
        })
        .from(accounts)
        .leftJoin(addonTokens, eq(addonTokens.accountRefId, accounts.id))
        .orderBy(asc(accounts.endDate)),
      resolveSavedAddonPublicUrl(db),
    ]);

    const effectiveBaseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);

    // Deduplicate per account since one account can now hold multiple active addon tokens (e.g. IPTV + VOD).
    const grouped = new Map<
      string,
      {
        accountRefId: string;
        login: string;
        accountId: string;
        accountStatus: string;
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
    >();

    for (const row of rows) {
      const rowActive = row.isActive === true && !row.revokedAt;
      const existing = grouped.get(row.id);
      if (!existing) {
        grouped.set(row.id, {
          accountRefId: row.id,
          login: row.login,
          accountId: row.accountId,
          accountStatus: row.status,
          endDate: row.endDate,
          hasToken: Boolean(row.tokenId),
          isActive: rowActive,
          isRevoked: Boolean(row.tokenId) && !rowActive,
          tokenPrefix: row.tokenPrefix,
          lastAccessedAt: row.lastAccessedAt,
          accessCount: Number(row.accessCount || 0),
          createdAt: row.tokenCreatedAt,
          revokedAt: row.revokedAt,
        });
        continue;
      }

      existing.hasToken = existing.hasToken || Boolean(row.tokenId);
      existing.accessCount += Number(row.accessCount || 0);
      if (row.lastAccessedAt && (!existing.lastAccessedAt || row.lastAccessedAt > existing.lastAccessedAt)) {
        existing.lastAccessedAt = row.lastAccessedAt;
      }
      const existingIsActive = existing.isActive;
      const rowIsNewer = (row.tokenCreatedAt || '') > (existing.createdAt || '');
      if ((rowActive && !existingIsActive) || (rowActive === existingIsActive && rowIsNewer)) {
        existing.tokenPrefix = row.tokenPrefix;
        existing.createdAt = row.tokenCreatedAt;
        existing.revokedAt = row.revokedAt;
      }
      existing.isActive = existing.isActive || rowActive;
      existing.isRevoked = existing.hasToken && !existing.isActive;
    }

    res.json({
      links: Array.from(grouped.values()),
      effectiveBaseUrl,
      envPublicUrl: savedPublicUrl,
      savedPublicUrl,
      isPrivatePreviewHost: isPrivateOrAuthGatedBaseUrl(effectiveBaseUrl),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/addon/links/:accountId/generate', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const rawPublicBaseUrl =
      typeof req.body?.publicBaseUrl === 'string' ? req.body.publicBaseUrl.trim() : '';
    let overrideBaseUrl: string | null = null;
    if (rawPublicBaseUrl) {
      overrideBaseUrl = normalizePublicBaseUrl(rawPublicBaseUrl);
      if (!overrideBaseUrl) {
        res.status(400).json({
          error: 'Podaj poprawny publiczny adres serwera (np. https://twoja-domena.pl, bez ścieżki i parametrów).',
        });
        return;
      }
    }

    const targetAccountId = String(req.params.accountId || '');
    const accountRows = await db.select().from(accounts).where(eq(accounts.id, targetAccountId)).limit(1);
    const account = accountRows[0];

    if (!account) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const shouldRotate = req.body?.rotate === true;
    const { rawToken, prefix, hash } = generateAddonToken();
    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const actor = getActor(req);

    // Only revoke previous tokens when rotation is explicitly requested so generating module links
    // separately never invalidates already-installed addons for the same account.
    const revokedCount = await db.transaction(async (tx) => {
      let count = 0;
      if (shouldRotate) {
        const revokedRows = await tx
          .update(addonTokens)
          .set({ isActive: false, revokedAt: nowIso })
          .where(and(eq(addonTokens.accountRefId, account.id), eq(addonTokens.isActive, true)))
          .returning({ id: addonTokens.id });
        count = revokedRows.length;
      }

      await tx.insert(addonTokens).values({
        id,
        accountRefId: account.id,
        tokenPrefix: prefix,
        tokenHash: hash,
        encryptedToken: encryptClientToken(rawToken),
        isActive: true,
        lastAccessedAt: null,
        accessCount: 0,
        createdBy: actor,
        createdAt: nowIso,
        revokedAt: null,
      });

      return count;
    });

    await createAuditLog(db, {
      eventType: shouldRotate ? 'ADDON_LINK_ROTATED' : 'ADDON_LINK_GENERATED',
      actor,
      accountRefId: account.id,
      accountLogin: account.login,
      summary: shouldRotate
        ? `Zrotowano link dodatku Nuvio dla konta ${account.login} (unieważniono: ${revokedCount}, nowy: ${prefix}...).`
        : `Wygenerowano link dodatku Nuvio dla konta ${account.login} (${prefix}...).`,
      details: shouldRotate ? { prefix, rotated: true, revokedCount } : { prefix, rotated: false },
    });

    const [savedPublicUrl, enabledProxies] = await Promise.all([
      resolveSavedAddonPublicUrl(db),
      db
        .select({ id: proxiedAddons.id, name: proxiedAddons.name })
        .from(proxiedAddons)
        .where(eq(proxiedAddons.isEnabled, true))
        .orderBy(asc(proxiedAddons.sortOrder), asc(proxiedAddons.createdAt)),
    ]);

    const baseUrl = buildAddonBaseUrl(req, overrideBaseUrl, savedPublicUrl);

    res.status(201).json({
      allInOneManifestUrl: `${baseUrl}/addon/${rawToken}/all/manifest.json`,
      manifestUrl: `${baseUrl}/addon/${rawToken}/manifest.json`,
      iptvManifestUrl: `${baseUrl}/addon/${rawToken}/iptv/manifest.json`,
      iptvM3uUrl: `${baseUrl}/addon/${rawToken}/iptv/playlist.m3u`,
      iptvEpgUrl: `${baseUrl}/addon/${rawToken}/iptv/epg.xml`,
      vodManifestUrl: `${baseUrl}/addon/${rawToken}/vod/manifest.json`,
      tmdbManifestUrl: `${baseUrl}/addon/${rawToken}/tmdb/manifest.json`,
      torboxManifestUrl: `${baseUrl}/addon/${rawToken}/torbox/manifest.json`,
      torboxM3uUrl: `${baseUrl}/addon/${rawToken}/torbox/playlist.m3u`,
      jellyfinM3uUrl: `${baseUrl}/addon/${rawToken}/jellyfin/playlist.m3u`,
      debridlinkManifestUrl: `${baseUrl}/addon/${rawToken}/debridlink/manifest.json`,
      webdavManifestUrl: `${baseUrl}/addon/${rawToken}/webdav/manifest.json`,
      subtitlesManifestUrl: `${baseUrl}/addon/${rawToken}/subtitles/manifest.json`,
      traktManifestUrl: `${baseUrl}/addon/${rawToken}/trakt/manifest.json`,
      xtream: {
        serverUrl: baseUrl,
        username: 'nuvio',
        password: rawToken,
        xmltvUrl: `${baseUrl}/xmltv.php?username=nuvio&password=${encodeURIComponent(rawToken)}`,
        m3uUrl: `${baseUrl}/get.php?username=nuvio&password=${encodeURIComponent(rawToken)}&type=m3u_plus`,
      },
      proxyLinks: enabledProxies.map((proxy) => ({
        proxyId: proxy.id,
        name: proxy.name,
        manifestUrl: `${baseUrl}/addon/${rawToken}/p/${proxy.id}/manifest.json`,
      })),
      effectiveBaseUrl: baseUrl,
      isPrivatePreviewHost: isPrivateOrAuthGatedBaseUrl(baseUrl),
      tokenPrefix: prefix,
      rotated: shouldRotate,
      revokedCount,
      accountLogin: account.login,
      accountId: account.accountId,
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/addon/proxies', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const rows = await db
      .select()
      .from(proxiedAddons)
      .orderBy(asc(proxiedAddons.sortOrder), asc(proxiedAddons.createdAt));
    res.json({
      proxies: rows.map(sanitizeProxiedAddon),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/addon/proxies/reorder', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const rawOrderedIds = req.body?.orderedIds;
    if (
      !Array.isArray(rawOrderedIds) ||
      rawOrderedIds.length === 0 ||
      rawOrderedIds.length > 100 ||
      !rawOrderedIds.every((id) => typeof id === 'string' && id.trim().length > 0 && id.length <= 64)
    ) {
      res.status(400).json({ error: 'Podaj poprawną listę identyfikatorów dodatków do ułożenia.' });
      return;
    }

    const orderedIds = Array.from(new Set(rawOrderedIds.map((id: string) => id.trim())));
    const nowIso = new Date().toISOString();

    await db.transaction(async (tx) => {
      for (let index = 0; index < orderedIds.length; index++) {
        await tx
          .update(proxiedAddons)
          .set({ sortOrder: index, updatedAt: nowIso })
          .where(eq(proxiedAddons.id, orderedIds[index]!));
      }
    });

    await createAuditLog(db, {
      eventType: 'ADDON_PROXY_REORDERED',
      actor: getActor(req),
      summary: `Zmieniono kolejność dodatków we wspólnym linku All-in-One (${orderedIds.length} poz.).`,
      details: { orderedIds },
    });

    const rows = await db
      .select()
      .from(proxiedAddons)
      .orderBy(asc(proxiedAddons.sortOrder), asc(proxiedAddons.createdAt));

    res.json({
      proxies: rows.map(sanitizeProxiedAddon),
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/addon/proxies', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const parsed = createProxiedAddonSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const check = validateUpstreamManifestUrl(parsed.data.upstreamManifestUrl);
    if (!check.valid || !check.manifestUrl) {
      res.status(400).json({ error: check.reason || 'Nieprawidłowy adres manifestu źródłowego.' });
      return;
    }

    const id = crypto.randomBytes(8).toString('hex');
    const nowIso = new Date().toISOString();
    const actor = getActor(req);

    const [maxRow] = await db
      .select({ maxOrder: sql<number>`coalesce(max(${proxiedAddons.sortOrder}), -1)::int` })
      .from(proxiedAddons);
    const nextSortOrder = Number(maxRow?.maxOrder ?? -1) + 1;

    const [created] = await db
      .insert(proxiedAddons)
      .values({
        id,
        name: parsed.data.name,
        upstreamManifestUrl: check.manifestUrl,
        isEnabled: parsed.data.isEnabled ?? true,
        sortOrder: nextSortOrder,
        lastStatus: null,
        lastCheckedAt: null,
        lastError: null,
        createdBy: actor,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .returning();

    await createAuditLog(db, {
      eventType: 'ADDON_PROXY_CREATED',
      actor,
      summary: `Dodano bramkę proxy dla dodatku „${parsed.data.name}” (${check.host}).`,
      details: { proxyId: id, host: check.host },
    });

    res.status(201).json({ proxy: sanitizeProxiedAddon(created!), serverTime: nowIso });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/addon/proxies/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(proxiedAddons).where(eq(proxiedAddons.id, targetId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej bramki proxy.' });
      return;
    }

    const parsed = updateProxiedAddonSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    let nextUrl = existing.upstreamManifestUrl;
    if (parsed.data.upstreamManifestUrl !== undefined) {
      const check = validateUpstreamManifestUrl(parsed.data.upstreamManifestUrl);
      if (!check.valid || !check.manifestUrl) {
        res.status(400).json({ error: check.reason || 'Nieprawidłowy adres manifestu źródłowego.' });
        return;
      }
      nextUrl = check.manifestUrl;
    }

    const nextName = parsed.data.name ?? existing.name;
    const nextEnabled = parsed.data.isEnabled === undefined ? existing.isEnabled : parsed.data.isEnabled;
    const nowIso = new Date().toISOString();

    const [updated] = await db
      .update(proxiedAddons)
      .set({
        name: nextName,
        upstreamManifestUrl: nextUrl,
        isEnabled: nextEnabled,
        updatedAt: nowIso,
      })
      .where(eq(proxiedAddons.id, existing.id))
      .returning();

    await createAuditLog(db, {
      eventType: 'ADDON_PROXY_UPDATED',
      actor: getActor(req),
      summary: `Zaktualizowano bramkę proxy „${nextName}” (${nextEnabled ? 'aktywna' : 'wyłączona'}).`,
      details: { proxyId: existing.id, isEnabled: nextEnabled },
    });

    res.json({ proxy: sanitizeProxiedAddon(updated!), serverTime: nowIso });
  } catch (err) {
    next(err);
  }
});

app.post('/api/addon/proxies/:id/test', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(proxiedAddons).where(eq(proxiedAddons.id, targetId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej bramki proxy.' });
      return;
    }

    const check = validateUpstreamManifestUrl(existing.upstreamManifestUrl);
    const nowIso = new Date().toISOString();
    if (!check.valid || !check.manifestUrl) {
      const reason = check.reason || 'Nieprawidłowy adres HTTPS.';
      const [updated] = await db
        .update(proxiedAddons)
        .set({ lastStatus: 'error', lastCheckedAt: nowIso, lastError: reason, updatedAt: nowIso })
        .where(eq(proxiedAddons.id, existing.id))
        .returning();
      res.json({
        reachable: false,
        latencyMs: 0,
        message: reason,
        proxy: sanitizeProxiedAddon(updated!),
      });
      return;
    }

    const result = await fetchUpstreamJson(check.manifestUrl, 10_000);
    if (!result.ok || !result.data || typeof result.data !== 'object' || Array.isArray(result.data)) {
      const errMsg = result.error || 'Nie udało się odczytać manifestu źródłowego.';
      const [updated] = await db
        .update(proxiedAddons)
        .set({ lastStatus: 'error', lastCheckedAt: nowIso, lastError: errMsg, updatedAt: nowIso })
        .where(eq(proxiedAddons.id, existing.id))
        .returning();
      res.json({
        reachable: false,
        latencyMs: result.latencyMs,
        message: errMsg,
        proxy: sanitizeProxiedAddon(updated!),
      });
      return;
    }

    const manifest = result.data as Record<string, unknown>;
    const upstreamName = typeof manifest.name === 'string' ? manifest.name : existing.name;
    const resources = Array.isArray(manifest.resources)
      ? manifest.resources
          .map((item) => (typeof item === 'string' ? item : String((item as Record<string, unknown>)?.name || '')))
          .filter(Boolean)
      : [];
    const types = Array.isArray(manifest.types) ? manifest.types.map(String) : [];

    const [updated] = await db
      .update(proxiedAddons)
      .set({ lastStatus: 'ok', lastCheckedAt: nowIso, lastError: null, updatedAt: nowIso })
      .where(eq(proxiedAddons.id, existing.id))
      .returning();

    res.json({
      reachable: true,
      upstreamName,
      resources,
      types,
      latencyMs: result.latencyMs,
      message: `Połączono z „${upstreamName}” (${result.latencyMs} ms).`,
      proxy: sanitizeProxiedAddon(updated!),
    });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/addon/proxies/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(proxiedAddons).where(eq(proxiedAddons.id, targetId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej bramki proxy.' });
      return;
    }

    await db.delete(proxiedAddons).where(eq(proxiedAddons.id, existing.id));

    await createAuditLog(db, {
      eventType: 'ADDON_PROXY_DELETED',
      actor: getActor(req),
      summary: `Usunięto bramkę proxy „${existing.name}”.`,
      details: { proxyId: existing.id },
    });

    res.json({ ok: true, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.post('/api/addon/links/:accountId/revoke', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetAccountId = String(req.params.accountId || '');
    const accountRows = await db.select().from(accounts).where(eq(accounts.id, targetAccountId)).limit(1);
    const account = accountRows[0];

    if (!account) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const tokenRows = await db
      .select()
      .from(addonTokens)
      .where(and(eq(addonTokens.accountRefId, account.id), eq(addonTokens.isActive, true)));

    if (tokenRows.length === 0) {
      res.status(404).json({ error: 'To konto nie posiada aktywnego linku dodatku.' });
      return;
    }

    const nowIso = new Date().toISOString();
    await db
      .update(addonTokens)
      .set({ isActive: false, revokedAt: nowIso })
      .where(and(eq(addonTokens.accountRefId, account.id), eq(addonTokens.isActive, true)));

    await createAuditLog(db, {
      eventType: 'ADDON_LINK_REVOKED',
      actor: getActor(req),
      accountRefId: account.id,
      accountLogin: account.login,
      summary: `Unieważniono aktywne linki dodatku Nuvio (${tokenRows.length}) dla konta ${account.login}.`,
      details: { count: tokenRows.length, prefixes: tokenRows.map((t) => t.tokenPrefix) },
    });

    res.json({ ok: true, serverTime: nowIso });
  } catch (err) {
    next(err);
  }
});

app.get('/api/addon/preview/:accountId', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetAccountId = String(req.params.accountId || '');
    const accountRows = await db.select().from(accounts).where(eq(accounts.id, targetAccountId)).limit(1);
    const account = accountRows[0];

    if (!account) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const [tokenRows, savedPublicUrl] = await Promise.all([
      db
        .select({ tokenPrefix: addonTokens.tokenPrefix })
        .from(addonTokens)
        .where(eq(addonTokens.accountRefId, account.id))
        .limit(1),
      resolveSavedAddonPublicUrl(db),
    ]);

    const rawPublicBaseUrl =
      typeof req.query.publicBaseUrl === 'string' ? req.query.publicBaseUrl.trim() : '';
    const overrideBaseUrl = rawPublicBaseUrl ? normalizePublicBaseUrl(rawPublicBaseUrl) : null;
    const baseUrl = buildAddonBaseUrl(req, overrideBaseUrl, savedPublicUrl);

    res.json({
      manifest: buildAccountManifest(account, baseUrl, tokenRows[0]?.tokenPrefix || 'preview'),
      meta: buildStatusCardMeta(account, baseUrl),
    });
  } catch (err) {
    next(err);
  }
});

// =========================================================
// Admin IPTV Playlist & Channel Management API
// =========================================================
async function recountPlaylistChannels(playlistId: string): Promise<number> {
  const [agg] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(iptvChannels)
    .where(eq(iptvChannels.playlistId, playlistId));
  const total = Number(agg?.total || 0);
  await db
    .update(iptvPlaylists)
    .set({ channelCount: total, updatedAt: new Date().toISOString() })
    .where(eq(iptvPlaylists.id, playlistId));
  return total;
}

async function batchInsertIptvChannels(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  playlistId: string,
  items: Array<{
    name: string;
    groupTitle: string;
    logoUrl: string;
    tvgId: string;
    streamUrl: string;
    sortOrder: number;
  }>,
  nowIso: string,
) {
  const chunkSize = 250;
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize).map((item) => ({
      id: crypto.randomUUID(),
      playlistId,
      name: item.name,
      groupTitle: item.groupTitle || 'Ogólne',
      logoUrl: item.logoUrl || '',
      tvgId: item.tvgId || '',
      streamUrl: item.streamUrl,
      sortOrder: item.sortOrder,
      isEnabled: true,
      createdAt: nowIso,
    }));
    if (chunk.length > 0) {
      await tx.insert(iptvChannels).values(chunk);
    }
  }
}

app.get('/api/iptv/playlists', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const [playlistRows, groupRows, activeChannelAgg] = await Promise.all([
      db.select().from(iptvPlaylists).orderBy(asc(iptvPlaylists.createdAt)),
      db
        .select({ groupTitle: iptvChannels.groupTitle, cnt: sql<number>`count(*)::int` })
        .from(iptvChannels)
        .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
        .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)))
        .groupBy(iptvChannels.groupTitle)
        .orderBy(asc(iptvChannels.groupTitle)),
      db.select({ total: sql<number>`count(*)::int` }).from(iptvChannels),
    ]);

    const enabledChannels = groupRows.reduce((sum, r) => sum + Number(r.cnt || 0), 0);
    res.json({
      playlists: playlistRows.map(sanitizeIptvPlaylist),
      summary: {
        totalPlaylists: playlistRows.length,
        enabledPlaylists: playlistRows.filter((p) => p.isEnabled).length,
        totalChannels: Number(activeChannelAgg[0]?.total || 0),
        enabledChannels,
        groups: groupRows.map((g) => ({ name: g.groupTitle, count: Number(g.cnt || 0) })),
      },
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/iptv/playlists', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const parsed = createIptvPlaylistSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const { name, sourceType, isEnabled } = parsed.data;
    const rawEpg = parsed.data.epgUrl.trim();
    let epgUrl: string | null = null;
    if (rawEpg) {
      const epgCheck = validateExternalMediaUrl(rawEpg);
      if (!epgCheck.valid) {
        res.status(400).json({ error: epgCheck.reason || 'Nieprawidłowy adres EPG.' });
        return;
      }
      epgUrl = epgCheck.url!.toString();
    }

    let effectiveSourceType = sourceType;
    let sourceUrl: string | null = null;
    let parsedChannels: ReturnType<typeof parseM3uPlaylist> = [];
    let lastSyncError: string | null = null;
    const nowIso = new Date().toISOString();
    let lastSyncedAt: string | null = null;

    const trimmedM3uContent = parsed.data.m3uContent.trim();
    const looksLikeSingleUrl =
      sourceType === 'm3u_text' &&
      /^https?:\/\/\S+$/i.test(trimmedM3uContent) &&
      !trimmedM3uContent.includes('\n');

    if (sourceType === 'xtream') {
      const xtreamResult = await fetchXtreamLiveChannels(
        {
          serverUrl: parsed.data.xtreamServerUrl,
          username: parsed.data.xtreamUsername,
          password: parsed.data.xtreamPassword,
          output: parsed.data.xtreamOutput,
        },
        15_000,
      );
      if (!xtreamResult.ok || !xtreamResult.channels || !xtreamResult.normalizedServerUrl) {
        res.status(400).json({ error: xtreamResult.error || 'Nie udało się pobrać listy z serwera Xtream Codes.' });
        return;
      }
      const normalizedCreds = {
        serverUrl: xtreamResult.normalizedServerUrl,
        username: parsed.data.xtreamUsername.trim(),
        password: parsed.data.xtreamPassword,
        output: parsed.data.xtreamOutput,
      };
      effectiveSourceType = 'xtream';
      sourceUrl = buildXtreamM3uUrl(normalizedCreds);
      if (!epgUrl) {
        epgUrl = buildXtreamEpgUrl(normalizedCreds);
      }
      parsedChannels = xtreamResult.channels;
      lastSyncedAt = nowIso;
    } else if (sourceType === 'm3u_url' || looksLikeSingleUrl) {
      effectiveSourceType = 'm3u_url';
      const candidateUrl = sourceType === 'm3u_url' ? parsed.data.sourceUrl : trimmedM3uContent;
      const urlCheck = validateExternalMediaUrl(candidateUrl);
      if (!urlCheck.valid || !urlCheck.url) {
        res.status(400).json({ error: urlCheck.reason || 'Podaj poprawny publiczny adres playlisty M3U.' });
        return;
      }
      sourceUrl = urlCheck.url.toString();
      const fetched = await fetchM3uContent(sourceUrl, 15_000);
      if (!fetched.ok || !fetched.content) {
        res.status(400).json({ error: fetched.error || 'Nie udało się pobrać playlisty M3U.' });
        return;
      }
      parsedChannels = parseM3uPlaylist(fetched.content);
      if (parsedChannels.length === 0) {
        res.status(400).json({
          error: 'Podany plik M3U nie zawiera żadnych prawidłowych kanałów (HTTP/HTTPS).',
        });
        return;
      }
      lastSyncedAt = nowIso;
    } else if (sourceType === 'm3u_text') {
      if (!trimmedM3uContent) {
        res.status(400).json({ error: 'Wklej zawartość playlisty M3U.' });
        return;
      }
      parsedChannels = parseM3uPlaylist(parsed.data.m3uContent);
      if (parsedChannels.length === 0) {
        res.status(400).json({
          error: 'Wklejony tekst M3U nie zawiera żadnych prawidłowych linków HTTP/HTTPS do kanałów.',
        });
        return;
      }
      lastSyncedAt = nowIso;
    }

    const id = crypto.randomUUID();
    const actor = getActor(req);

    const created = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(iptvPlaylists)
        .values({
          id,
          name,
          sourceType: effectiveSourceType,
          sourceUrl,
          epgUrl,
          isEnabled,
          channelCount: parsedChannels.length,
          lastSyncedAt,
          lastSyncError,
          createdBy: actor,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning();

      if (parsedChannels.length > 0) {
        await batchInsertIptvChannels(tx, id, parsedChannels, nowIso);
      }

      await createAuditLog(tx, {
        eventType: 'IPTV_PLAYLIST_CREATED',
        actor,
        summary: `Utworzono playlistę IPTV „${name}” (${parsedChannels.length} kanałów).`,
        details: { playlistId: id, sourceType, channelCount: parsedChannels.length },
      });

      return inserted!;
    });

    res.status(201).json({
      playlist: sanitizeIptvPlaylist(created),
      importedChannels: parsedChannels.length,
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/iptv/playlists/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(iptvPlaylists).where(eq(iptvPlaylists.id, targetId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej playlisty IPTV.' });
      return;
    }

    const parsed = updateIptvPlaylistSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    let nextSourceUrl = existing.sourceUrl;
    if (parsed.data.sourceUrl !== undefined) {
      const trimmed = parsed.data.sourceUrl.trim();
      if (!trimmed) {
        nextSourceUrl = null;
      } else if (!isRedactedUrl(trimmed)) {
        const check = validateExternalMediaUrl(trimmed);
        if (!check.valid || !check.url) {
          res.status(400).json({ error: check.reason || 'Nieprawidłowy adres playlisty M3U.' });
          return;
        }
        nextSourceUrl = check.url.toString();
      }
    }

    let nextEpgUrl = existing.epgUrl;
    if (parsed.data.epgUrl !== undefined) {
      const trimmed = parsed.data.epgUrl.trim();
      if (!trimmed) {
        nextEpgUrl = null;
      } else if (!isRedactedUrl(trimmed)) {
        const check = validateExternalMediaUrl(trimmed);
        if (!check.valid || !check.url) {
          res.status(400).json({ error: check.reason || 'Nieprawidłowy adres EPG.' });
          return;
        }
        nextEpgUrl = check.url.toString();
      }
    }

    const nowIso = new Date().toISOString();
    const [updated] = await db
      .update(iptvPlaylists)
      .set({
        name: parsed.data.name ?? existing.name,
        sourceUrl: nextSourceUrl,
        epgUrl: nextEpgUrl,
        isEnabled: parsed.data.isEnabled ?? existing.isEnabled,
        updatedAt: nowIso,
      })
      .where(eq(iptvPlaylists.id, existing.id))
      .returning();

    res.json({ playlist: sanitizeIptvPlaylist(updated!), serverTime: nowIso });
  } catch (err) {
    next(err);
  }
});

app.post('/api/iptv/playlists/:id/sync', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(iptvPlaylists).where(eq(iptvPlaylists.id, targetId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej playlisty IPTV.' });
      return;
    }
    if (!existing.sourceUrl) {
      res.status(400).json({ error: 'Ta playlista nie posiada adresu URL do automatycznego odświeżania.' });
      return;
    }

    const nowIso = new Date().toISOString();
    let parsedChannels: ReturnType<typeof parseM3uPlaylist> = [];
    let latencyMs = 0;

    const xtreamCreds = existing.sourceType === 'xtream' ? parseXtreamCredentialsFromUrl(existing.sourceUrl) : null;
    if (xtreamCreds) {
      const xtreamResult = await fetchXtreamLiveChannels(xtreamCreds, 15_000);
      latencyMs = xtreamResult.latencyMs;
      if (!xtreamResult.ok || !xtreamResult.channels) {
        const errMsg = xtreamResult.error || 'Nie udało się odświeżyć listy z serwera Xtream Codes.';
        const [updated] = await db
          .update(iptvPlaylists)
          .set({ lastSyncError: errMsg, updatedAt: nowIso })
          .where(eq(iptvPlaylists.id, existing.id))
          .returning();
        res.status(502).json({
          error: errMsg,
          playlist: sanitizeIptvPlaylist(updated!),
        });
        return;
      }
      parsedChannels = xtreamResult.channels;
    } else {
      const fetched = await fetchM3uContent(existing.sourceUrl, 15_000);
      latencyMs = fetched.latencyMs;
      if (!fetched.ok || !fetched.content) {
        const errMsg = fetched.error || 'Nie udało się pobrać playlisty M3U.';
        const [updated] = await db
          .update(iptvPlaylists)
          .set({ lastSyncError: errMsg, updatedAt: nowIso })
          .where(eq(iptvPlaylists.id, existing.id))
          .returning();
        res.status(502).json({
          error: errMsg,
          playlist: sanitizeIptvPlaylist(updated!),
        });
        return;
      }

      parsedChannels = parseM3uPlaylist(fetched.content);
      if (parsedChannels.length === 0) {
        const errMsg = 'Pobrany plik M3U nie zawiera żadnych prawidłowych kanałów.';
        const [updated] = await db
          .update(iptvPlaylists)
          .set({ lastSyncError: errMsg, updatedAt: nowIso })
          .where(eq(iptvPlaylists.id, existing.id))
          .returning();
        res.status(400).json({
          error: errMsg,
          playlist: sanitizeIptvPlaylist(updated!),
        });
        return;
      }
    }

    const updated = await db.transaction(async (tx) => {
      await tx.delete(iptvChannels).where(eq(iptvChannels.playlistId, existing.id));
      await batchInsertIptvChannels(tx, existing.id, parsedChannels, nowIso);
      const [row] = await tx
        .update(iptvPlaylists)
        .set({
          channelCount: parsedChannels.length,
          lastSyncedAt: nowIso,
          lastSyncError: null,
          updatedAt: nowIso,
        })
        .where(eq(iptvPlaylists.id, existing.id))
        .returning();
      return row!;
    });

    await createAuditLog(db, {
      eventType: 'IPTV_PLAYLIST_SYNCED',
      actor: getActor(req),
      summary: `Odświeżono playlistę IPTV „${existing.name}” (${parsedChannels.length} kanałów).`,
      details: { playlistId: existing.id, channelCount: parsedChannels.length },
    });

    res.json({
      playlist: sanitizeIptvPlaylist(updated),
      syncedChannels: parsedChannels.length,
      latencyMs,
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/iptv/epg/status', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const pls = await db
      .select({ id: iptvPlaylists.id, name: iptvPlaylists.name, epgUrl: iptvPlaylists.epgUrl, isEnabled: iptvPlaylists.isEnabled })
      .from(iptvPlaylists)
      .orderBy(asc(iptvPlaylists.createdAt));

    const statuses = pls
      .filter((p) => Boolean(p.epgUrl))
      .map((p) => ({
        playlistId: p.id,
        playlistName: p.name,
        isEnabled: p.isEnabled,
        ...getCachedEpgStatus(p.epgUrl!),
      }));

    res.json({ statuses, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.post('/api/iptv/playlists/:id/epg/sync', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const plRows = await db.select().from(iptvPlaylists).where(eq(iptvPlaylists.id, targetId)).limit(1);
    const playlist = plRows[0];
    if (!playlist) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej playlisty IPTV.' });
      return;
    }
    if (!playlist.epgUrl) {
      res.status(400).json({ error: 'Ta playlista nie ma ustawionego adresu EPG (XMLTV). Wklej adres EPG i zapisz.' });
      return;
    }

    const cached = await ensureEpgCached(playlist.epgUrl, true);
    if (cached.lastError && !cached.lastUpdatedAt) {
      res.status(502).json({
        error: cached.lastError,
        status: getCachedEpgStatus(playlist.epgUrl),
      });
      return;
    }

    const chRows = await db
      .select({ id: iptvChannels.id, tvgId: iptvChannels.tvgId, name: iptvChannels.name })
      .from(iptvChannels)
      .where(eq(iptvChannels.playlistId, playlist.id));
    const epgMap = await getEpgScheduleMap([playlist.epgUrl], chRows, false);

    res.json({
      ok: true,
      matchedChannels: epgMap.size,
      totalChannels: chRows.length,
      status: getCachedEpgStatus(playlist.epgUrl),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/iptv/playlists/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(iptvPlaylists).where(eq(iptvPlaylists.id, targetId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej playlisty IPTV.' });
      return;
    }

    await db.delete(iptvPlaylists).where(eq(iptvPlaylists.id, existing.id));
    await createAuditLog(db, {
      eventType: 'IPTV_PLAYLIST_DELETED',
      actor: getActor(req),
      summary: `Usunięto playlistę IPTV „${existing.name}”.`,
      details: { playlistId: existing.id },
    });

    res.json({ ok: true, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.get('/api/iptv/playlists/:id/channels', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const playlistId = String(req.params.id || '');
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
    const group = typeof req.query.group === 'string' ? req.query.group.trim().slice(0, 80) : '';
    const limitRaw = Number.parseInt(String(req.query.limit ?? '100'), 10);
    const offsetRaw = Number.parseInt(String(req.query.offset ?? '0'), 10);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, limitRaw)) : 100;
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;

    const conditions = [eq(iptvChannels.playlistId, playlistId)];
    if (group && group !== 'all') {
      conditions.push(eq(iptvChannels.groupTitle, group));
    }
    if (search) {
      const pattern = `%${search}%`;
      conditions.push(or(ilike(iptvChannels.name, pattern), ilike(iptvChannels.groupTitle, pattern))!);
    }

    const [rows, countRows, groupRows] = await Promise.all([
      db
        .select()
        .from(iptvChannels)
        .where(and(...conditions))
        .orderBy(asc(iptvChannels.sortOrder), asc(iptvChannels.name))
        .limit(limit)
        .offset(offset),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(iptvChannels)
        .where(and(...conditions)),
      db
        .select({ name: iptvChannels.groupTitle, count: sql<number>`count(*)::int` })
        .from(iptvChannels)
        .where(eq(iptvChannels.playlistId, playlistId))
        .groupBy(iptvChannels.groupTitle)
        .orderBy(asc(iptvChannels.groupTitle)),
    ]);

    const playlistRows = await db
      .select({ epgUrl: iptvPlaylists.epgUrl })
      .from(iptvPlaylists)
      .where(eq(iptvPlaylists.id, playlistId))
      .limit(1);
    const playlistEpgUrl = playlistRows[0]?.epgUrl?.trim() || '';
    const epgMap = playlistEpgUrl
      ? await getEpgScheduleMap([playlistEpgUrl], rows, false)
      : new Map();

    res.json({
      channels: rows.map((row) => {
        const sched = epgMap.get(row.id);
        return {
          ...sanitizeIptvChannel(row),
          epgNow: sched?.current
            ? { title: sched.current.title, start: sched.current.startLabel, stop: sched.current.stopLabel }
            : null,
          epgNext: sched?.next
            ? { title: sched.next.title, start: sched.next.startLabel, stop: sched.next.stopLabel }
            : null,
        };
      }),
      total: Number(countRows[0]?.total || 0),
      groups: groupRows.map((g) => ({ name: g.name, count: Number(g.count || 0) })),
      limit,
      offset,
      epgConfigured: Boolean(playlistEpgUrl),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/iptv/playlists/:id/channels', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const playlistId = String(req.params.id || '');
    const playlistRows = await db.select().from(iptvPlaylists).where(eq(iptvPlaylists.id, playlistId)).limit(1);
    if (!playlistRows[0]) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej playlisty IPTV.' });
      return;
    }

    const parsed = createIptvChannelSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const streamCheck = validateExternalMediaUrl(parsed.data.streamUrl);
    if (!streamCheck.valid || !streamCheck.url) {
      res.status(400).json({ error: streamCheck.reason || 'Nieprawidłowy adres strumienia.' });
      return;
    }

    const logoUrl = parsed.data.logoUrl ? sanitizeLogoUrl(parsed.data.logoUrl) : '';
    const [maxRow] = await db
      .select({ maxOrder: sql<number>`COALESCE(MAX(${iptvChannels.sortOrder}), -1)::int` })
      .from(iptvChannels)
      .where(eq(iptvChannels.playlistId, playlistId));

    const nowIso = new Date().toISOString();
    const [created] = await db
      .insert(iptvChannels)
      .values({
        id: crypto.randomUUID(),
        playlistId,
        name: parsed.data.name,
        groupTitle: parsed.data.groupTitle || 'Ogólne',
        logoUrl,
        tvgId: parsed.data.tvgId || '',
        streamUrl: streamCheck.url.toString(),
        sortOrder: Number(maxRow?.maxOrder ?? -1) + 1,
        isEnabled: parsed.data.isEnabled ?? true,
        createdAt: nowIso,
      })
      .returning();

    const channelCount = await recountPlaylistChannels(playlistId);
    res.status(201).json({
      channel: sanitizeIptvChannel(created!),
      channelCount,
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/iptv/channels/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const channelId = String(req.params.id || '');
    const existingRows = await db.select().from(iptvChannels).where(eq(iptvChannels.id, channelId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego kanału.' });
      return;
    }

    const parsed = updateIptvChannelSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    let nextStreamUrl = existing.streamUrl;
    if (parsed.data.streamUrl !== undefined && !isRedactedUrl(parsed.data.streamUrl)) {
      const check = validateExternalMediaUrl(parsed.data.streamUrl);
      if (!check.valid || !check.url) {
        res.status(400).json({ error: check.reason || 'Nieprawidłowy adres strumienia.' });
        return;
      }
      nextStreamUrl = check.url.toString();
    }

    const nextLogoUrl =
      parsed.data.logoUrl !== undefined ? sanitizeLogoUrl(parsed.data.logoUrl) : existing.logoUrl;

    const [updated] = await db
      .update(iptvChannels)
      .set({
        name: parsed.data.name ?? existing.name,
        groupTitle:
          parsed.data.groupTitle !== undefined ? parsed.data.groupTitle || 'Ogólne' : existing.groupTitle,
        logoUrl: nextLogoUrl,
        tvgId: parsed.data.tvgId ?? existing.tvgId,
        streamUrl: nextStreamUrl,
        isEnabled: parsed.data.isEnabled ?? existing.isEnabled,
      })
      .where(eq(iptvChannels.id, existing.id))
      .returning();

    res.json({ channel: sanitizeIptvChannel(updated!), serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/iptv/channels/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const channelId = String(req.params.id || '');
    const existingRows = await db.select().from(iptvChannels).where(eq(iptvChannels.id, channelId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego kanału.' });
      return;
    }

    await db.delete(iptvChannels).where(eq(iptvChannels.id, existing.id));
    const channelCount = await recountPlaylistChannels(existing.playlistId);
    res.json({ ok: true, channelCount, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.get('/api/iptv/preview', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const [savedPublicUrl, groupRows, sampleChannels] = await Promise.all([
      resolveSavedAddonPublicUrl(db),
      db
        .select({ groupTitle: iptvChannels.groupTitle, cnt: sql<number>`count(*)::int` })
        .from(iptvChannels)
        .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
        .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)))
        .groupBy(iptvChannels.groupTitle)
        .orderBy(asc(iptvChannels.groupTitle)),
      db
        .select({
          id: iptvChannels.id,
          name: iptvChannels.name,
          groupTitle: iptvChannels.groupTitle,
          logoUrl: iptvChannels.logoUrl,
        })
        .from(iptvChannels)
        .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
        .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)))
        .orderBy(asc(iptvPlaylists.createdAt), asc(iptvChannels.sortOrder))
        .limit(12),
    ]);

    const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
    const groups = groupRows.map((g) => g.groupTitle);
    const totalChannels = groupRows.reduce((s, g) => s + Number(g.cnt || 0), 0);

    res.json({
      manifest: buildIptvManifest(null, baseUrl, 'preview', groups, totalChannels),
      sampleChannels,
      effectiveBaseUrl: baseUrl,
      totalChannels,
    });
  } catch (err) {
    next(err);
  }
});

// =========================================================
// Admin VOD Library Management (Movies & Series)
// =========================================================
async function batchInsertVodLibrary(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  libraryId: string,
  parsed: ReturnType<typeof parseVodM3u>,
  nowIso: string,
) {
  const movieRows = parsed.movies.map((m) => ({
    id: crypto.randomUUID(),
    libraryId,
    externalKey: m.externalKey,
    type: 'movie',
    title: m.title,
    groupTitle: m.groupTitle,
    genres: m.genres,
    description: m.description,
    posterUrl: m.posterUrl,
    year: m.year,
    rating: m.rating,
    imdbId: m.imdbId,
    tmdbId: m.tmdbId,
    director: m.director,
    castList: m.castList,
    audioInfo: m.audioInfo,
    videoInfo: m.videoInfo,
    durationSec: m.durationSec,
    streamUrl: m.streamUrl,
    episodeCount: 0,
    addedTs: m.addedTs,
    isEnabled: true,
    createdAt: nowIso,
  }));

  for (let i = 0; i < movieRows.length; i += 200) {
    await tx.insert(vodItems).values(movieRows.slice(i, i + 200));
  }

  const seriesRows: Array<typeof vodItems.$inferInsert> = [];
  const episodeRows: Array<typeof vodEpisodes.$inferInsert> = [];

  for (const s of parsed.series) {
    const seriesId = crypto.randomUUID();
    seriesRows.push({
      id: seriesId,
      libraryId,
      externalKey: s.externalKey,
      type: 'series',
      title: s.title,
      groupTitle: s.groupTitle,
      genres: s.genres,
      description: s.description,
      posterUrl: s.posterUrl,
      year: s.year,
      rating: s.rating,
      imdbId: s.imdbId,
      tmdbId: s.tmdbId,
      director: s.director,
      castList: s.castList,
      audioInfo: s.audioInfo,
      videoInfo: s.videoInfo,
      durationSec: 0,
      streamUrl: '',
      episodeCount: s.episodes.length,
      addedTs: s.addedTs,
      isEnabled: true,
      createdAt: nowIso,
    });
    for (const ep of s.episodes) {
      episodeRows.push({
        id: crypto.randomUUID(),
        libraryId,
        seriesItemId: seriesId,
        season: ep.season,
        episode: ep.episode,
        title: ep.title,
        thumbnailUrl: ep.thumbnailUrl,
        durationSec: ep.durationSec,
        streamUrl: ep.streamUrl,
        createdAt: nowIso,
      });
    }
  }

  for (let i = 0; i < seriesRows.length; i += 200) {
    await tx.insert(vodItems).values(seriesRows.slice(i, i + 200));
  }
  for (let i = 0; i < episodeRows.length; i += 300) {
    await tx.insert(vodEpisodes).values(episodeRows.slice(i, i + 300));
  }
}

async function computeVodSummary() {
  const libs = await db.select().from(vodLibraries).orderBy(asc(vodLibraries.createdAt));
  const groupRows = await db
    .select({
      type: vodItems.type,
      groupTitle: vodItems.groupTitle,
      cnt: sql<number>`count(*)::int`,
    })
    .from(vodItems)
    .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
    .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true)))
    .groupBy(vodItems.type, vodItems.groupTitle)
    .orderBy(asc(vodItems.groupTitle));

  let enabledMovies = 0;
  let enabledSeries = 0;
  const movieGroups: Array<{ name: string; count: number }> = [];
  const seriesGroups: Array<{ name: string; count: number }> = [];

  for (const r of groupRows) {
    const cnt = Number(r.cnt || 0);
    if (r.type === 'movie') {
      enabledMovies += cnt;
      if (r.groupTitle) movieGroups.push({ name: r.groupTitle, count: cnt });
    } else {
      enabledSeries += cnt;
      if (r.groupTitle) seriesGroups.push({ name: r.groupTitle, count: cnt });
    }
  }

  return {
    libraries: libs.map(sanitizeVodLibrary),
    summary: {
      totalLibraries: libs.length,
      enabledLibraries: libs.filter((l) => l.isEnabled).length,
      totalMovies: libs.reduce((s, l) => s + l.movieCount, 0),
      totalSeries: libs.reduce((s, l) => s + l.seriesCount, 0),
      totalEpisodes: libs.reduce((s, l) => s + l.episodeCount, 0),
      enabledMovies,
      enabledSeries,
      movieGroups,
      seriesGroups,
    },
  };
}

app.get('/api/vod/libraries', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const data = await computeVodSummary();
    res.json({ ...data, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.post('/api/vod/libraries/detect', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const playlists = await db
      .select({ id: iptvPlaylists.id, name: iptvPlaylists.name, sourceUrl: iptvPlaylists.sourceUrl })
      .from(iptvPlaylists)
      .where(eq(iptvPlaylists.isEnabled, true));

    const detected: Array<{ playlistId: string; playlistName: string; vodUrl: string }> = [];
    for (const pl of playlists) {
      if (!pl.sourceUrl) continue;
      const vodUrl = await detectVodLibraryFromIptvUrl(pl.sourceUrl);
      if (vodUrl) {
        detected.push({ playlistId: pl.id, playlistName: pl.name, vodUrl });
      }
    }
    res.json({ detected });
  } catch (err) {
    next(err);
  }
});

app.post('/api/vod/libraries', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const parsed = createVodLibrarySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const { name, sourceType, isEnabled } = parsed.data;
    const nowIso = new Date().toISOString();
    let effectiveSourceType = sourceType;
    let sourceUrl: string | null = null;
    let parsedVod = { movies: [], series: [], totalEpisodes: 0 } as ReturnType<typeof parseVodM3u>;
    let lastSyncedAt: string | null = null;

    const trimmedM3uContent = parsed.data.m3uContent.trim();
    const looksLikeSingleUrl =
      sourceType === 'm3u_text' &&
      /^https?:\/\/\S+$/i.test(trimmedM3uContent) &&
      !trimmedM3uContent.includes('\n');

    if (sourceType === 'm3u_url' || looksLikeSingleUrl) {
      effectiveSourceType = 'm3u_url';
      const candidateUrl = sourceType === 'm3u_url' ? parsed.data.sourceUrl : trimmedM3uContent;
      const urlCheck = validateExternalMediaUrl(candidateUrl);
      if (!urlCheck.valid || !urlCheck.url) {
        res.status(400).json({ error: urlCheck.reason || 'Podaj poprawny publiczny adres biblioteki VOD.' });
        return;
      }
      sourceUrl = urlCheck.url.toString();
      const fetched = await fetchVodM3uContent(sourceUrl, 30_000);
      if (!fetched.ok || !fetched.content) {
        res.status(400).json({ error: fetched.error || 'Nie udało się pobrać biblioteki VOD.' });
        return;
      }
      parsedVod = parseVodM3u(fetched.content);
      if (parsedVod.movies.length === 0 && parsedVod.series.length === 0) {
        res.status(400).json({ error: 'Podany plik M3U VOD nie zawiera filmów ani seriali.' });
        return;
      }
      lastSyncedAt = nowIso;
    } else if (sourceType === 'm3u_text') {
      if (!trimmedM3uContent) {
        res.status(400).json({ error: 'Wklej treść pliku M3U lub wybierz plik .m3u / .m3u8.' });
        return;
      }
      parsedVod = parseVodM3u(trimmedM3uContent);
      if (parsedVod.movies.length === 0 && parsedVod.series.length === 0) {
        res.status(400).json({ error: 'Wgrany plik M3U VOD nie zawiera poprawnych pozycji filmów ani seriali.' });
        return;
      }
      lastSyncedAt = nowIso;
    }

    const id = crypto.randomUUID();
    const actor = getActor(req);

    const created = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(vodLibraries)
        .values({
          id,
          name,
          sourceType: effectiveSourceType,
          sourceUrl,
          isEnabled,
          movieCount: parsedVod.movies.length,
          seriesCount: parsedVod.series.length,
          episodeCount: parsedVod.totalEpisodes,
          lastSyncedAt,
          lastSyncError: null,
          createdBy: actor,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning();

      if (parsedVod.movies.length > 0 || parsedVod.series.length > 0) {
        await batchInsertVodLibrary(tx, id, parsedVod, nowIso);
      }

      await createAuditLog(tx, {
        eventType: 'VOD_LIBRARY_CREATED',
        actor,
        summary: `Utworzono bibliotekę VOD „${name}” (${parsedVod.movies.length} filmów, ${parsedVod.series.length} seriali).`,
        details: {
          libraryId: id,
          sourceType,
          movieCount: parsedVod.movies.length,
          seriesCount: parsedVod.series.length,
          episodeCount: parsedVod.totalEpisodes,
        },
      });

      return inserted!;
    });

    res.status(201).json({
      library: sanitizeVodLibrary(created),
      importedMovies: parsedVod.movies.length,
      importedSeries: parsedVod.series.length,
      importedEpisodes: parsedVod.totalEpisodes,
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/vod/libraries/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(vodLibraries).where(eq(vodLibraries.id, targetId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej biblioteki VOD.' });
      return;
    }

    const parsed = updateVodLibrarySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    let nextSourceUrl = existing.sourceUrl;
    if (parsed.data.sourceUrl !== undefined) {
      const trimmed = parsed.data.sourceUrl.trim();
      if (!trimmed) {
        nextSourceUrl = null;
      } else {
        const check = validateExternalMediaUrl(trimmed);
        if (!check.valid || !check.url) {
          res.status(400).json({ error: check.reason || 'Nieprawidłowy adres URL VOD.' });
          return;
        }
        nextSourceUrl = check.url.toString();
      }
    }

    const nowIso = new Date().toISOString();
    const [updated] = await db
      .update(vodLibraries)
      .set({
        name: parsed.data.name ?? existing.name,
        sourceUrl: nextSourceUrl,
        isEnabled: parsed.data.isEnabled ?? existing.isEnabled,
        updatedAt: nowIso,
      })
      .where(eq(vodLibraries.id, targetId))
      .returning();

    res.json({ library: sanitizeVodLibrary(updated!), serverTime: nowIso });
  } catch (err) {
    next(err);
  }
});

app.post('/api/vod/libraries/:id/sync', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(vodLibraries).where(eq(vodLibraries.id, targetId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej biblioteki VOD.' });
      return;
    }
    if (!existing.sourceUrl) {
      res.status(400).json({ error: 'Ta biblioteka VOD nie ma przypisanego adresu źródłowego M3U.' });
      return;
    }

    const fetched = await fetchVodM3uContent(existing.sourceUrl, 30_000);
    const nowIso = new Date().toISOString();
    if (!fetched.ok || !fetched.content) {
      await db
        .update(vodLibraries)
        .set({ lastSyncError: fetched.error || 'Błąd pobierania VOD.', updatedAt: nowIso })
        .where(eq(vodLibraries.id, targetId));
      res.status(502).json({ error: fetched.error || 'Nie udało się odświeżyć biblioteki VOD.' });
      return;
    }

    const parsedVod = parseVodM3u(fetched.content);
    if (parsedVod.movies.length === 0 && parsedVod.series.length === 0) {
      await db
        .update(vodLibraries)
        .set({ lastSyncError: 'Brak prawidłowych filmów lub seriali w pliku M3U VOD.', updatedAt: nowIso })
        .where(eq(vodLibraries.id, targetId));
      res.status(400).json({ error: 'Pobrany plik M3U VOD nie zawiera filmów ani seriali.' });
      return;
    }

    const updated = await db.transaction(async (tx) => {
      await tx.delete(vodEpisodes).where(eq(vodEpisodes.libraryId, targetId));
      await tx.delete(vodItems).where(eq(vodItems.libraryId, targetId));
      await batchInsertVodLibrary(tx, targetId, parsedVod, nowIso);
      const [row] = await tx
        .update(vodLibraries)
        .set({
          movieCount: parsedVod.movies.length,
          seriesCount: parsedVod.series.length,
          episodeCount: parsedVod.totalEpisodes,
          lastSyncedAt: nowIso,
          lastSyncError: null,
          updatedAt: nowIso,
        })
        .where(eq(vodLibraries.id, targetId))
        .returning();
      return row!;
    });

    res.json({
      library: sanitizeVodLibrary(updated),
      syncedMovies: parsedVod.movies.length,
      syncedSeries: parsedVod.series.length,
      syncedEpisodes: parsedVod.totalEpisodes,
      latencyMs: fetched.latencyMs,
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/vod/libraries/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const existingRows = await db.select().from(vodLibraries).where(eq(vodLibraries.id, targetId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej biblioteki VOD.' });
      return;
    }
    await db.delete(vodLibraries).where(eq(vodLibraries.id, targetId));
    await createAuditLog(db, {
      eventType: 'VOD_LIBRARY_DELETED',
      actor: getActor(req),
      summary: `Usunięto bibliotekę VOD „${existing.name}”.`,
      details: { libraryId: targetId },
    });
    res.json({ ok: true, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.get('/api/vod/libraries/:id/items', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const libraryId = String(req.params.id || '');
    const typeFilter = String(req.query.type || 'all');
    const search = String(req.query.search || '').trim();
    const group = String(req.query.group || '').trim();
    const limit = Math.min(100, Math.max(10, Number.parseInt(String(req.query.limit || '40'), 10) || 40));
    const offset = Math.max(0, Number.parseInt(String(req.query.offset || '0'), 10) || 0);

    const conditions = [eq(vodItems.libraryId, libraryId)];
    if (typeFilter === 'movie' || typeFilter === 'series') {
      conditions.push(eq(vodItems.type, typeFilter));
    }
    if (group && group !== 'all') {
      conditions.push(eq(vodItems.groupTitle, group));
    }
    if (search) {
      conditions.push(ilike(vodItems.title, `%${search}%`));
    }

    const [rows, countRows, groupRows] = await Promise.all([
      db
        .select()
        .from(vodItems)
        .where(and(...conditions))
        .orderBy(desc(vodItems.addedTs), asc(vodItems.title))
        .limit(limit)
        .offset(offset),
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(vodItems)
        .where(and(...conditions)),
      db
        .select({ name: vodItems.groupTitle, count: sql<number>`count(*)::int` })
        .from(vodItems)
        .where(
          typeFilter === 'movie' || typeFilter === 'series'
            ? and(eq(vodItems.libraryId, libraryId), eq(vodItems.type, typeFilter))
            : eq(vodItems.libraryId, libraryId),
        )
        .groupBy(vodItems.groupTitle)
        .orderBy(asc(vodItems.groupTitle)),
    ]);

    res.json({
      items: rows.map(sanitizeVodItem),
      total: Number(countRows[0]?.total || 0),
      groups: groupRows.map((g) => ({ name: g.name, count: Number(g.count || 0) })),
      limit,
      offset,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/vod/libraries/:id/movies', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const libraryId = String(req.params.id || '');
    const libRows = await db.select().from(vodLibraries).where(eq(vodLibraries.id, libraryId)).limit(1);
    const lib = libRows[0];
    if (!lib) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej biblioteki VOD.' });
      return;
    }

    const parsed = createVodMovieSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const streamCheck = validateExternalMediaUrl(parsed.data.streamUrl);
    if (!streamCheck.valid || !streamCheck.url) {
      res.status(400).json({ error: streamCheck.reason || 'Nieprawidłowy adres strumienia.' });
      return;
    }

    const posterUrl = sanitizeLogoUrl(parsed.data.posterUrl);
    const nowIso = new Date().toISOString();
    const movieId = crypto.randomUUID();

    const inserted = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(vodItems)
        .values({
          id: movieId,
          libraryId,
          externalKey: `manual:${movieId}`,
          type: 'movie',
          title: parsed.data.title,
          groupTitle: parsed.data.groupTitle || 'Inne',
          genres: parsed.data.genres || parsed.data.groupTitle || 'Inne',
          description: parsed.data.description || '',
          posterUrl,
          year: parsed.data.year.replace(/[^0-9]/g, '').slice(0, 4),
          rating: parsed.data.rating.slice(0, 10),
          streamUrl: streamCheck.url!.toString(),
          addedTs: Math.floor(Date.now() / 1000),
          isEnabled: parsed.data.isEnabled,
          createdAt: nowIso,
        })
        .returning();

      await tx
        .update(vodLibraries)
        .set({ movieCount: sql`${vodLibraries.movieCount} + 1`, updatedAt: nowIso })
        .where(eq(vodLibraries.id, libraryId));

      return row!;
    });

    res.status(201).json({ item: sanitizeVodItem(inserted), serverTime: nowIso });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/vod/items/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const itemId = String(req.params.id || '');
    const existingRows = await db.select().from(vodItems).where(eq(vodItems.id, itemId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej pozycji VOD.' });
      return;
    }

    const parsed = updateVodItemSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    let nextStreamUrl = existing.streamUrl;
    if (parsed.data.streamUrl !== undefined && existing.type === 'movie') {
      const check = validateExternalMediaUrl(parsed.data.streamUrl);
      if (!check.valid || !check.url) {
        res.status(400).json({ error: check.reason || 'Nieprawidłowy adres strumienia.' });
        return;
      }
      nextStreamUrl = check.url.toString();
    }

    const [updated] = await db
      .update(vodItems)
      .set({
        title: parsed.data.title ?? existing.title,
        groupTitle: parsed.data.groupTitle ?? existing.groupTitle,
        genres: parsed.data.genres ?? existing.genres,
        year: parsed.data.year !== undefined ? parsed.data.year.replace(/[^0-9]/g, '').slice(0, 4) : existing.year,
        rating: parsed.data.rating ?? existing.rating,
        description: parsed.data.description ?? existing.description,
        posterUrl: parsed.data.posterUrl !== undefined ? sanitizeLogoUrl(parsed.data.posterUrl) : existing.posterUrl,
        streamUrl: nextStreamUrl,
        isEnabled: parsed.data.isEnabled ?? existing.isEnabled,
      })
      .where(eq(vodItems.id, itemId))
      .returning();

    res.json({ item: sanitizeVodItem(updated!), serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/vod/items/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const itemId = String(req.params.id || '');
    const existingRows = await db.select().from(vodItems).where(eq(vodItems.id, itemId)).limit(1);
    const existing = existingRows[0];
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanej pozycji VOD.' });
      return;
    }

    await db.transaction(async (tx) => {
      await tx.delete(vodItems).where(eq(vodItems.id, itemId));
      const counterRows = await tx
        .select({
          movies: sql<number>`count(*) filter (where ${vodItems.type} = 'movie')::int`,
          series: sql<number>`count(*) filter (where ${vodItems.type} = 'series')::int`,
        })
        .from(vodItems)
        .where(eq(vodItems.libraryId, existing.libraryId));
      const epRows = await tx
        .select({ episodes: sql<number>`count(*)::int` })
        .from(vodEpisodes)
        .where(eq(vodEpisodes.libraryId, existing.libraryId));

      await tx
        .update(vodLibraries)
        .set({
          movieCount: Number(counterRows[0]?.movies || 0),
          seriesCount: Number(counterRows[0]?.series || 0),
          episodeCount: Number(epRows[0]?.episodes || 0),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(vodLibraries.id, existing.libraryId));
    });

    res.json({ ok: true, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.get('/api/vod/preview', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const [savedPublicUrl, vodData, sampleItems] = await Promise.all([
      resolveSavedAddonPublicUrl(db),
      computeVodSummary(),
      db
        .select({
          id: vodItems.id,
          type: vodItems.type,
          title: vodItems.title,
          groupTitle: vodItems.groupTitle,
          posterUrl: vodItems.posterUrl,
          year: vodItems.year,
          rating: vodItems.rating,
          episodeCount: vodItems.episodeCount,
        })
        .from(vodItems)
        .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
        .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true)))
        .orderBy(desc(vodItems.addedTs), asc(vodItems.title))
        .limit(12),
    ]);

    const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
    res.json({
      manifest: buildVodManifest(
        null,
        baseUrl,
        'preview',
        vodData.summary.movieGroups.map((g) => g.name),
        vodData.summary.seriesGroups.map((g) => g.name),
        vodData.summary.enabledMovies,
        vodData.summary.enabledSeries,
      ),
      sampleItems,
      effectiveBaseUrl: baseUrl,
      movieCount: vodData.summary.enabledMovies,
      seriesCount: vodData.summary.enabledSeries,
    });
  } catch (err) {
    next(err);
  }
});

// =========================================================
// Admin TMDB (pl-PL) Catalog Addon API
// =========================================================
app.get('/api/tmdb/status', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const status = await testTmdbConnection();
    res.json({ ...status, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.get('/api/tmdb/browse', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    if (!isTmdbConfigured()) {
      res.json({
        configured: false,
        items: [],
        genres: [],
        serverTime: new Date().toISOString(),
      });
      return;
    }

    const type = req.query.type === 'series' ? 'series' : 'movie';
    const rawKind = String(req.query.kind || 'trending');
    const kind: TmdbCatalogKind =
      rawKind === 'top_rated' || rawKind === 'now_playing' || rawKind === 'popular'
        ? rawKind
        : 'trending';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
    const genre = typeof req.query.genre === 'string' ? req.query.genre.trim().slice(0, 60) : '';

    const [items, genres] = await Promise.all([
      fetchTmdbCatalog({ type, kind, search, genreName: genre }),
      getTmdbGenres(type),
    ]);

    res.json({
      configured: true,
      items,
      genres,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

function sanitizeTmdbCustomList(row: typeof tmdbCustomLists.$inferSelect) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    tmdbListId: row.tmdbListId,
    contentType: (row.contentType === 'movie' || row.contentType === 'series' ? row.contentType : 'both') as
      | 'movie'
      | 'series'
      | 'both',
    isEnabled: row.isEnabled,
    sortOrder: row.sortOrder,
    itemCount: row.itemCount,
    lastSyncedAt: row.lastSyncedAt,
    lastSyncError: row.lastSyncError,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

app.get('/api/tmdb/lists', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const rows = await db
      .select()
      .from(tmdbCustomLists)
      .orderBy(asc(tmdbCustomLists.sortOrder), desc(tmdbCustomLists.createdAt));

    res.json({
      builtInCatalogs: BUILT_IN_TMDB_CATALOGS,
      lists: rows.map(sanitizeTmdbCustomList),
      tmdbConfigured: isTmdbConfigured(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/tmdb/lists', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const rawListRef = typeof req.body?.listUrlOrId === 'string' ? req.body.listUrlOrId.trim() : '';
    const tmdbListId = parseTmdbListId(rawListRef);
    if (!tmdbListId) {
      res.status(400).json({
        error: 'Podaj poprawny numer ID listy TMDB lub link z serwisu themoviedb.org/list/...',
      });
      return;
    }

    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
    const rawDescription =
      typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 500) : '';
    const rawContentType = req.body?.contentType;
    const contentType: 'movie' | 'series' | 'both' =
      rawContentType === 'movie' || rawContentType === 'series' ? rawContentType : 'both';
    const isEnabled = req.body?.isEnabled !== false;

    let finalName = rawName || `Lista TMDB #${tmdbListId}`;
    let finalDescription = rawDescription;
    let itemCount = 0;
    let lastSyncedAt: string | null = null;
    let lastSyncError: string | null = null;

    if (isTmdbConfigured()) {
      try {
        const fetched = await fetchTmdbCustomList(tmdbListId, undefined, true);
        if (!rawName && fetched.name) {
          finalName = fetched.name.slice(0, 120);
        }
        if (!rawDescription && fetched.description) {
          finalDescription = fetched.description.slice(0, 500);
        }
        itemCount = fetched.itemCount;
        lastSyncedAt = new Date().toISOString();
      } catch (err) {
        lastSyncError =
          err instanceof Error
            ? err.message.slice(0, 240)
            : 'Nie udało się odczytać listy z TMDB.';
      }
    }

    const nowIso = new Date().toISOString();
    const id = crypto.randomUUID();
    const [existingMax] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(tmdbCustomLists);
    const sortOrder = Number(existingMax?.count ?? 0);

    const [created] = await db
      .insert(tmdbCustomLists)
      .values({
        id,
        name: finalName,
        description: finalDescription,
        tmdbListId,
        contentType,
        isEnabled,
        sortOrder,
        itemCount,
        lastSyncedAt,
        lastSyncError,
        createdBy: getActor(req),
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .returning();

    if (!created) {
      res.status(500).json({ error: 'Nie udało się zapisać listy TMDB.' });
      return;
    }

    await createAuditLog(db, {
      eventType: 'TMDB_LIST_CREATED',
      actor: getActor(req),
      summary: `Dodano własną listę TMDB: ${finalName} (ID ${tmdbListId})`,
      details: { listId: created.id, tmdbListId, contentType },
    });

    res.status(201).json({
      list: sanitizeTmdbCustomList(created),
      tmdbConfigured: isTmdbConfigured(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/tmdb/lists/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const id = String(req.params.id || '').trim();
    const [existing] = await db
      .select()
      .from(tmdbCustomLists)
      .where(eq(tmdbCustomLists.id, id))
      .limit(1);

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono listy TMDB.' });
      return;
    }

    const updates: Partial<typeof tmdbCustomLists.$inferInsert> = {
      updatedAt: new Date().toISOString(),
    };

    if (typeof req.body?.name === 'string') {
      const trimmed = req.body.name.trim().slice(0, 120);
      if (!trimmed) {
        res.status(400).json({ error: 'Nazwa listy nie może być pusta.' });
        return;
      }
      updates.name = trimmed;
    }
    if (typeof req.body?.description === 'string') {
      updates.description = req.body.description.trim().slice(0, 500);
    }
    if (req.body?.contentType === 'movie' || req.body?.contentType === 'series' || req.body?.contentType === 'both') {
      updates.contentType = req.body.contentType;
    }
    if (typeof req.body?.isEnabled === 'boolean') {
      updates.isEnabled = req.body.isEnabled;
    }
    if (typeof req.body?.listUrlOrId === 'string' && req.body.listUrlOrId.trim()) {
      const parsedId = parseTmdbListId(req.body.listUrlOrId);
      if (!parsedId) {
        res.status(400).json({ error: 'Nieprawidłowy numer ID lub link listy TMDB.' });
        return;
      }
      updates.tmdbListId = parsedId;
    }

    const [updated] = await db
      .update(tmdbCustomLists)
      .set(updates)
      .where(eq(tmdbCustomLists.id, id))
      .returning();

    res.json({
      list: sanitizeTmdbCustomList(updated!),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/tmdb/lists/:id/sync', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const id = String(req.params.id || '').trim();
    const [existing] = await db
      .select()
      .from(tmdbCustomLists)
      .where(eq(tmdbCustomLists.id, id))
      .limit(1);

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono listy TMDB.' });
      return;
    }

    if (!isTmdbConfigured()) {
      res.status(400).json({
        error: 'Klucz TMDB_API_KEY nie jest jeszcze ustawiony na serwerze. Lista zsynchronizuje się po jego dodaniu.',
      });
      return;
    }

    try {
      const fetched = await fetchTmdbCustomList(existing.tmdbListId, undefined, true);
      const nowIso = new Date().toISOString();
      const [updated] = await db
        .update(tmdbCustomLists)
        .set({
          itemCount: fetched.itemCount,
          lastSyncedAt: nowIso,
          lastSyncError: null,
          updatedAt: nowIso,
        })
        .where(eq(tmdbCustomLists.id, id))
        .returning();

      res.json({
        list: sanitizeTmdbCustomList(updated!),
        fetchedCount: fetched.itemCount,
        serverTime: nowIso,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message.slice(0, 240) : 'Nie udało się zsynchronizować listy z TMDB.';
      const nowIso = new Date().toISOString();
      await db
        .update(tmdbCustomLists)
        .set({
          lastSyncError: message,
          updatedAt: nowIso,
        })
        .where(eq(tmdbCustomLists.id, id));
      res.status(502).json({ error: message });
    }
  } catch (err) {
    next(err);
  }
});

app.delete('/api/tmdb/lists/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const id = String(req.params.id || '').trim();
    const [existing] = await db
      .select()
      .from(tmdbCustomLists)
      .where(eq(tmdbCustomLists.id, id))
      .limit(1);

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono listy TMDB.' });
      return;
    }

    await db.delete(tmdbCustomLists).where(eq(tmdbCustomLists.id, id));
    await createAuditLog(db, {
      eventType: 'TMDB_LIST_DELETED',
      actor: getActor(req),
      summary: `Usunięto własną listę TMDB: ${existing.name} (ID ${existing.tmdbListId})`,
      details: { listId: id, tmdbListId: existing.tmdbListId },
    });

    res.json({ ok: true, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.get('/api/tmdb/preview', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
    const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
    const enabledLists = await db
      .select()
      .from(tmdbCustomLists)
      .where(eq(tmdbCustomLists.isEnabled, true))
      .orderBy(asc(tmdbCustomLists.sortOrder), desc(tmdbCustomLists.createdAt));

    let movieGenres: string[] = [];
    let seriesGenres: string[] = [];
    let sampleItems: Awaited<ReturnType<typeof fetchTmdbCatalog>> = [];
    if (isTmdbConfigured()) {
      const [mg, sg, movies] = await Promise.all([
        getTmdbGenres('movie').catch(() => []),
        getTmdbGenres('series').catch(() => []),
        fetchTmdbCatalog({ type: 'movie', kind: 'trending' }).catch(() => []),
      ]);
      movieGenres = mg.map((g) => g.name);
      seriesGenres = sg.map((g) => g.name);
      sampleItems = movies.slice(0, 12);
    }

    res.json({
      configured: isTmdbConfigured(),
      manifest: buildTmdbManifest(null, baseUrl, 'preview', movieGenres, seriesGenres, enabledLists),
      builtInCatalogs: BUILT_IN_TMDB_CATALOGS,
      customListCount: enabledLists.length,
      sampleItems,
      effectiveBaseUrl: baseUrl,
    });
  } catch (err) {
    next(err);
  }
});

// =========================================================
// Admin TorBox (PL) Account, Library & Unified Search API
// =========================================================
app.get('/api/torbox/status', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const refresh = req.query.refresh === 'true';
    const status = await getTorboxAccountStatus(refresh);
    res.json({
      ...status,
      tmdbConfigured: isTmdbConfigured(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/torbox/library', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    if (!isTorboxConfigured()) {
      res.json({ configured: false, items: [], total: 0, serverTime: new Date().toISOString() });
      return;
    }

    const refresh = req.query.refresh === 'true';
    const plOnly = req.query.plOnly === 'true';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const allItems = await getTorboxLibrary(refresh);

    let filtered = allItems;
    if (plOnly) {
      filtered = filtered.filter((item) => item.polishTag !== 'none');
    }
    if (search) {
      filtered = filtered.filter(
        (item) =>
          item.name.toLowerCase().includes(search) ||
          item.videoFiles.some((vf) => vf.shortName.toLowerCase().includes(search)),
      );
    }

    res.json({
      configured: true,
      items: filtered.map((item) => ({
        ...item,
        displayTitle: cleanDisplayTitleWithoutTags(item.name) || item.name,
      })),
      total: allItems.length,
      plCount: allItems.filter((i) => i.polishTag !== 'none').length,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/torbox/torrents', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    if (!isTorboxConfigured()) {
      res.status(400).json({ error: 'Najpierw ustaw zmienną TORBOX_API_KEY po stronie serwera.' });
      return;
    }

    const magnet = typeof req.body?.magnet === 'string' ? req.body.magnet.trim() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 180) : undefined;
    const addOnlyIfCached = Boolean(req.body?.addOnlyIfCached);

    try {
      const added = await addTorboxMagnet(magnet, { name, addOnlyIfCached });
      await createAuditLog(db, {
        eventType: 'TORBOX_TORRENT_ADDED',
        actor: getActor(req),
        summary: `Dodano pozycję do chmury TorBox (${added.hash.slice(0, 10)}...).`,
        details: { torrentId: added.torrentId, hash: added.hash, addOnlyIfCached },
      });
      res.status(201).json({ ...added, serverTime: new Date().toISOString() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Nie udało się dodać linku magnet do TorBox.',
      });
    }
  } catch (err) {
    next(err);
  }
});

app.delete('/api/torbox/torrents/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    if (!isTorboxConfigured()) {
      res.status(400).json({ error: 'Brak klucza TORBOX_API_KEY po stronie serwera.' });
      return;
    }

    const torrentId = Number(req.params.id);
    if (!Number.isInteger(torrentId) || torrentId <= 0) {
      res.status(400).json({ error: 'Nieprawidłowy identyfikator torrenta.' });
      return;
    }

    await deleteTorboxTorrent(torrentId);
    await createAuditLog(db, {
      eventType: 'TORBOX_TORRENT_DELETED',
      actor: getActor(req),
      summary: `Usunięto pozycję #${torrentId} z chmury TorBox.`,
      details: { torrentId },
    });

    res.json({ ok: true, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.get('/api/torbox/search', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    if (!isTorboxConfigured()) {
      res.json({
        configured: false,
        resolvedTitle: null,
        resolvedImdbId: null,
        libraryMatches: [],
        externalMatches: [],
        externalSearchAvailable: false,
        externalNote: 'Ustaw zmienną środowiskową TORBOX_API_KEY po stronie serwera.',
        serverTime: new Date().toISOString(),
      });
      return;
    }

    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
    const type: 'movie' | 'series' = req.query.type === 'series' ? 'series' : 'movie';
    const season = req.query.season ? Number(req.query.season) || null : null;
    const episode = req.query.episode ? Number(req.query.episode) || null : null;
    const plOnly = req.query.plOnly === 'true';

    let resolvedImdbId = /^tt\d{5,12}$/i.test(rawQ) ? rawQ.toLowerCase() : '';
    let resolvedTitle = resolvedImdbId ? '' : rawQ;

    // If user typed a Polish/English movie/series title and TMDB is configured, resolve to IMDb ID
    if (!resolvedImdbId && rawQ && isTmdbConfigured()) {
      const tmdbResults = await fetchTmdbCatalog({ type, kind: 'trending', search: rawQ }).catch(() => []);
      const first = tmdbResults[0];
      if (first) {
        resolvedTitle = first.name;
        if (first.imdbId && /^tt\d+$/i.test(first.imdbId)) {
          resolvedImdbId = first.imdbId;
        } else {
          const detail = await fetchTmdbMeta(first.id, type).catch(() => null);
          if (detail?.imdbId) resolvedImdbId = detail.imdbId;
        }
      }
    } else if (resolvedImdbId && isTmdbConfigured()) {
      const detail = await fetchTmdbMeta(resolvedImdbId, type).catch(() => null);
      if (detail?.name) resolvedTitle = detail.name;
    }

    const results = await searchTorboxCombined({
      query: resolvedTitle || rawQ,
      imdbId: resolvedImdbId || undefined,
      season,
      episode,
      plOnly,
    });

    res.json({
      configured: true,
      resolvedTitle: resolvedTitle || null,
      resolvedImdbId: resolvedImdbId || null,
      ...results,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/torbox/preview', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
    const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
    res.json({
      configured: isTorboxConfigured(),
      manifest: buildTorboxManifest(null, baseUrl, 'preview'),
      effectiveBaseUrl: baseUrl,
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/torbox/playlist-summary', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    if (!isTorboxConfigured()) {
      res.json({
        configured: false,
        counts: { Filmy: 0, Seriale: 0, Inne: 0, total: 0, dedupedCount: 0 },
        duplicateCount: 0,
        serverTime: new Date().toISOString(),
      });
      return;
    }

    const refresh = req.query.refresh === 'true';
    const dedupe = req.query.dedupe !== 'false';
    const items = await getTorboxLibrary(refresh);
    const { counts } = buildTorboxM3uPlaylist(
      items,
      (torrentId, fileId) => `https://placeholder.invalid/${torrentId}/${fileId}`,
      { dedupe },
    );
    const dupSummary = findTorboxDuplicates(items);

    res.json({
      configured: true,
      counts,
      duplicateCount: dupSummary.duplicateCount,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/torbox/posters/refresh', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    if (!isTorboxConfigured()) {
      res.json({ configured: false, matchedCount: 0, eligibleCount: 0, serverTime: new Date().toISOString() });
      return;
    }
    clearReleaseMatchCache();
    clearTorboxM3uPosterCache();
    const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
    const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
    const items = await getTorboxLibrary(true);
    const result = await resolveTorboxM3uPosters(items, `${baseUrl}/addon/poster-active.png`);
    res.json({
      configured: true,
      matchedCount: result.matchedCount,
      eligibleCount: result.eligibleCount,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/torbox/duplicates', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    if (!isTorboxConfigured()) {
      res.json({
        configured: false,
        groups: [],
        duplicateCount: 0,
        reclaimableBytes: 0,
        serverTime: new Date().toISOString(),
      });
      return;
    }
    const refresh = req.query.refresh === 'true';
    const items = await getTorboxLibrary(refresh);
    const dup = findTorboxDuplicates(items);
    res.json({
      configured: true,
      groups: dup.groups,
      duplicateCount: dup.duplicateCount,
      reclaimableBytes: dup.reclaimableBytes,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/torbox/duplicates/cleanup', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    if (!isTorboxConfigured()) {
      res.status(400).json({ error: 'Najpierw ustaw zmienną TORBOX_API_KEY po stronie serwera.' });
      return;
    }
    const rawIds = req.body?.torrentIds;
    if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 100) {
      res.status(400).json({ error: 'Wybierz od 1 do 100 duplikatów do usunięcia.' });
      return;
    }
    const torrentIds = Array.from(
      new Set(rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0)),
    );
    if (torrentIds.length === 0) {
      res.status(400).json({ error: 'Brak prawidłowych identyfikatorów torrentów do usunięcia.' });
      return;
    }

    let deletedCount = 0;
    const errors: Array<{ torrentId: number; message: string }> = [];
    for (const tid of torrentIds) {
      try {
        await deleteTorboxTorrent(tid);
        deletedCount += 1;
      } catch (err) {
        errors.push({
          torrentId: tid,
          message: err instanceof Error ? err.message : 'Nie udało się usunąć pozycji.',
        });
      }
    }

    await createAuditLog(db, {
      eventType: 'TORBOX_DUPLICATES_CLEANED',
      actor: getActor(req),
      summary: `Usunięto ${deletedCount} duplikatów z chmury TorBox${errors.length > 0 ? ` (błędy: ${errors.length})` : ''}.`,
      details: { deletedCount, failedCount: errors.length, torrentIds },
    });

    const refreshedItems = await getTorboxLibrary(true).catch(() => []);
    const dupAfter = findTorboxDuplicates(refreshedItems);

    res.json({
      deletedCount,
      failedCount: errors.length,
      errors,
      groups: dupAfter.groups,
      duplicateCount: dupAfter.duplicateCount,
      reclaimableBytes: dupAfter.reclaimableBytes,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/torbox/list-lock', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const stored = await loadTorboxListLock(db);
    res.json({
      lock: computeTorboxListLockStatus(stored),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.put('/api/torbox/list-lock', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const action = typeof req.body?.action === 'string' ? req.body.action : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
    const current = await loadTorboxListLock(db);
    const nowMs = Date.now();
    let nextState = { isLocked: current.isLocked, expiresAt: current.expiresAt, reason: reason || current.reason };

    if (action === 'lock') {
      nextState = { isLocked: true, expiresAt: current.expiresAt, reason: reason || 'Blokada ręczna' };
    } else if (action === 'unlock') {
      const currentExpMs = current.expiresAt ? Date.parse(current.expiresAt) : NaN;
      nextState = {
        isLocked: false,
        expiresAt: Number.isFinite(currentExpMs) && currentExpMs <= nowMs ? null : current.expiresAt,
        reason: '',
      };
    } else if (action === 'clear_timer') {
      nextState = { isLocked: false, expiresAt: null, reason: '' };
    } else if (action === 'add_duration') {
      const mins = Math.min(365 * 24 * 60, Math.max(1, Math.floor(Number(req.body?.durationMinutes) || 0)));
      if (!Number.isFinite(mins) || mins <= 0) {
        res.status(400).json({ error: 'Podaj poprawny czas w minutach.' });
        return;
      }
      const existingExpMs = current.expiresAt ? Date.parse(current.expiresAt) : NaN;
      const baseMs = Number.isFinite(existingExpMs) && existingExpMs > nowMs ? existingExpMs : nowMs;
      nextState = {
        isLocked: false,
        expiresAt: new Date(baseMs + mins * 60 * 1000).toISOString(),
        reason: '',
      };
    } else if (action === 'set_duration') {
      const mins = Math.min(365 * 24 * 60, Math.max(1, Math.floor(Number(req.body?.durationMinutes) || 0)));
      nextState = {
        isLocked: false,
        expiresAt: new Date(nowMs + mins * 60 * 1000).toISOString(),
        reason: '',
      };
    } else if (action === 'set_expires_at') {
      const rawDate = typeof req.body?.expiresAt === 'string' ? req.body.expiresAt : '';
      const parsedMs = Date.parse(rawDate);
      if (!Number.isFinite(parsedMs)) {
        res.status(400).json({ error: 'Podaj poprawną datę i godzinę wygaśnięcia listy.' });
        return;
      }
      nextState = {
        isLocked: false,
        expiresAt: new Date(parsedMs).toISOString(),
        reason: '',
      };
    } else {
      res.status(400).json({ error: 'Nieprawidłowa akcja blokady listy.' });
      return;
    }

    const updated = await saveTorboxListLock(db, nextState, getActor(req));
    await createAuditLog(db, {
      eventType: 'TORBOX_LIST_LOCK_UPDATED',
      actor: getActor(req),
      summary: `Zaktualizowano blokadę listy TorBox M3U (${action}).`,
      details: { action, isLocked: updated.isLocked, expiresAt: updated.expiresAt },
    });

    res.json({
      lock: updated,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// =========================================================
// Admin Account Generator PRO (DB-backed, AES-256-GCM passwords)
// =========================================================
const GEN_LOWER = 'abcdefghijkmnopqrstuvwxyz';
const GEN_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const GEN_DIGITS = '23456789';
const GEN_SYMBOLS = '!@#$%&*-_';
const GEN_ALL = GEN_LOWER + GEN_UPPER + GEN_DIGITS + GEN_SYMBOLS;

function generateStrongServerPassword(length: number): string {
  const safeLen = Math.min(32, Math.max(12, Math.floor(length) || 16));
  const chars: string[] = [
    GEN_LOWER[crypto.randomInt(GEN_LOWER.length)]!,
    GEN_UPPER[crypto.randomInt(GEN_UPPER.length)]!,
    GEN_DIGITS[crypto.randomInt(GEN_DIGITS.length)]!,
    GEN_SYMBOLS[crypto.randomInt(GEN_SYMBOLS.length)]!,
  ];
  while (chars.length < safeLen) {
    chars.push(GEN_ALL[crypto.randomInt(GEN_ALL.length)]!);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const tmp = chars[i]!;
    chars[i] = chars[j]!;
    chars[j] = tmp;
  }
  return chars.join('');
}

function sanitizeGeneratorStatus(raw: string): 'pending' | 'created' | 'inactive' {
  if (raw === 'created' || raw === 'inactive') return raw;
  return 'pending';
}

function mapGeneratorRecord(row: typeof generatorRecords.$inferSelect) {
  let password = '';
  try {
    password = decryptClientToken(row.encryptedPassword) ?? '';
  } catch {
    password = '';
  }
  return {
    id: row.id,
    login: row.login,
    accountId: row.accountId,
    email: row.email,
    password,
    status: sanitizeGeneratorStatus(row.status),
    savedAccountRefId: row.savedAccountRefId,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function formatGeneratorStatusPl(status: 'pending' | 'created' | 'inactive'): string {
  if (status === 'created') return 'Utworzone';
  if (status === 'inactive') return 'Nieaktywne';
  return 'Do rejestracji';
}

app.get('/api/generator/records', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const rows = await db
      .select()
      .from(generatorRecords)
      .orderBy(desc(generatorRecords.createdAt), asc(generatorRecords.login));
    res.json({
      records: rows.map(mapGeneratorRecord),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/generator/generate', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const rawCount = Number(req.body?.count);
    const count = Number.isFinite(rawCount) ? Math.min(50, Math.max(1, Math.floor(rawCount))) : 10;
    const rawPwLen = Number(req.body?.passwordLength);
    const passwordLength = Number.isFinite(rawPwLen) ? Math.min(32, Math.max(12, Math.floor(rawPwLen))) : 16;

    const rawPrefix = typeof req.body?.prefix === 'string' ? req.body.prefix : 'nuvio';
    const prefix =
      rawPrefix
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '')
        .slice(0, 24) || 'nuvio';

    const rawEmailDomain = typeof req.body?.emailDomain === 'string' ? req.body.emailDomain : '';
    const emailDomain = rawEmailDomain
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9.-]+/g, '')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 64);

    const [existingGenRows, existingAccRows] = await Promise.all([
      db.select({ login: generatorRecords.login, accountId: generatorRecords.accountId }).from(generatorRecords),
      db.select({ login: accounts.login, accountId: accounts.accountId }).from(accounts),
    ]);

    const usedLogins = new Set<string>();
    const usedCodes = new Set<string>();
    for (const r of existingGenRows) {
      usedLogins.add(r.login.toLowerCase());
      usedCodes.add(r.accountId.toUpperCase());
    }
    for (const a of existingAccRows) {
      usedLogins.add(a.login.toLowerCase());
      usedCodes.add(a.accountId.toUpperCase());
    }

    const actor = getActor(req);
    const nowIso = new Date().toISOString();
    const toInsert: Array<typeof generatorRecords.$inferInsert> = [];

    for (let i = 0; i < count; i++) {
      let login = '';
      let accountId = '';
      for (let attempt = 0; attempt < 40; attempt++) {
        const suffix = crypto.randomBytes(3).toString('hex');
        const candidateLogin = `${prefix}_${suffix}`;
        const candidateCode = `NUV-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        if (!usedLogins.has(candidateLogin.toLowerCase()) && !usedCodes.has(candidateCode)) {
          login = candidateLogin;
          accountId = candidateCode;
          usedLogins.add(candidateLogin.toLowerCase());
          usedCodes.add(candidateCode);
          break;
        }
      }
      if (!login) continue;

      const password = generateStrongServerPassword(passwordLength);
      const email = emailDomain ? `${login}@${emailDomain}` : '';

      toInsert.push({
        id: crypto.randomUUID(),
        login,
        accountId,
        email,
        encryptedPassword: encryptClientToken(password),
        status: 'pending',
        savedAccountRefId: null,
        createdBy: actor,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    if (toInsert.length > 0) {
      await db.transaction(async (tx) => {
        await tx.insert(generatorRecords).values(toInsert);
      });
    }

    await createAuditLog(db, {
      eventType: 'GENERATOR_BATCH_CREATED',
      actor,
      summary: `Wygenerowano ${toInsert.length} rekordów w Account Generator PRO.`,
      details: { count: toInsert.length, passwordLength, prefix, hasEmailDomain: Boolean(emailDomain) },
    });

    const allRows = await db
      .select()
      .from(generatorRecords)
      .orderBy(desc(generatorRecords.createdAt), asc(generatorRecords.login));

    res.status(201).json({
      createdCount: toInsert.length,
      records: allRows.map(mapGeneratorRecord),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/generator/records/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) {
      res.status(400).json({ error: 'Brak identyfikatora rekordu.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(generatorRecords)
      .where(eq(generatorRecords.id, id))
      .limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono rekordu.' });
      return;
    }

    const updates: Partial<typeof generatorRecords.$inferInsert> = {
      updatedAt: new Date().toISOString(),
    };

    if (typeof req.body?.email === 'string') {
      const trimmedEmail = req.body.email.trim().slice(0, 120);
      if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        res.status(400).json({ error: 'Podaj poprawny adres e-mail lub zostaw pole puste.' });
        return;
      }
      updates.email = trimmedEmail;
    }

    if (typeof req.body?.status === 'string') {
      if (
        req.body.status !== 'pending' &&
        req.body.status !== 'created' &&
        req.body.status !== 'inactive'
      ) {
        res.status(400).json({ error: 'Nieprawidłowy status rekordu.' });
        return;
      }
      updates.status = req.body.status;
    }

    if (req.body?.savedAccountRefId === null || typeof req.body?.savedAccountRefId === 'string') {
      updates.savedAccountRefId =
        typeof req.body.savedAccountRefId === 'string' && req.body.savedAccountRefId.trim()
          ? req.body.savedAccountRefId.trim().slice(0, 80)
          : null;
    }

    const [updated] = await db
      .update(generatorRecords)
      .set(updates)
      .where(eq(generatorRecords.id, id))
      .returning();

    res.json({
      record: mapGeneratorRecord(updated!),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/generator/records/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const id = String(req.params.id || '').trim();
    const deleted = await db
      .delete(generatorRecords)
      .where(eq(generatorRecords.id, id))
      .returning({ id: generatorRecords.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Nie znaleziono rekordu.' });
      return;
    }
    res.json({ ok: true, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/generator/records', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const deleted = await db.delete(generatorRecords).returning({ id: generatorRecords.id });
    await createAuditLog(db, {
      eventType: 'GENERATOR_RECORDS_CLEARED',
      actor: getActor(req),
      summary: `Usunięto wszystkie rekordy Account Generator PRO (${deleted.length}).`,
      details: { deletedCount: deleted.length },
    });
    res.json({ ok: true, deletedCount: deleted.length, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

app.get('/api/generator/export.csv', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const rows = await db
      .select()
      .from(generatorRecords)
      .orderBy(desc(generatorRecords.createdAt), asc(generatorRecords.login));

    const header = ['Login', 'ID konta', 'E-mail', 'Hasło', 'Status', 'Utworzono']
      .map(neutralizeCsvCell)
      .join(',');

    const lines = rows.map((row) => {
      const mapped = mapGeneratorRecord(row);
      return [
        mapped.login,
        mapped.accountId,
        mapped.email,
        mapped.password,
        formatGeneratorStatusPl(mapped.status),
        mapped.createdAt,
      ]
        .map(neutralizeCsvCell)
        .join(',');
    });

    const csv = `\uFEFF${[header, ...lines].join('\r\n')}\r\n`;
    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="nuvio-generator-pro-${dateStamp}.csv"`);
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

// =========================================================
// Admin Jellyfin / AIOStreams Servers Management API
// =========================================================
app.get('/api/jellyfin/servers', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const servers = await loadJellyfinServers(db);
    res.json({
      servers: servers.map(toPublicJellyfinServer),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/jellyfin/servers', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const name = String(body.name || '').trim().slice(0, 80);
    const rawUrl = String(body.baseUrl || '').trim();
    const username = String(body.username || '').trim().slice(0, 160);
    const password = typeof body.password === 'string' ? body.password.slice(0, 300) : '';
    const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim().slice(0, 400) : '';
    const userId = String(body.userId || '').trim().slice(0, 120);
    const includeLiveTv = body.includeLiveTv !== false;
    const includeMovies = body.includeMovies !== false;
    const includeSeries = body.includeSeries !== false;
    const isEnabled = body.isEnabled !== false;

    if (name.length < 2) {
      res.status(400).json({ error: 'Nazwa serwera musi mieć co najmniej 2 znaki.' });
      return;
    }
    const norm = normalizeJellyfinBaseUrl(rawUrl);
    if (!norm.valid || !norm.baseUrl) {
      res.status(400).json({ error: norm.reason || 'Nieprawidłowy adres serwera Jellyfin.' });
      return;
    }

    const probe = await probeJellyfinPublicInfo(norm.baseUrl);
    if (!probe.ok) {
      res.status(400).json({ error: probe.error || 'Serwer nie odpowiada jako Jellyfin API.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const newServer: StoredJellyfinServer = {
      id: crypto.randomUUID(),
      name,
      baseUrl: norm.baseUrl,
      username,
      passwordEnc: password ? encryptJellyfinSecret(password) : '',
      accessTokenEnc: accessToken ? encryptJellyfinSecret(accessToken) : '',
      userId,
      serverName: probe.serverName || name,
      serverVersion: probe.serverVersion || '',
      productName: probe.productName || 'Jellyfin Server',
      includeLiveTv,
      includeMovies,
      includeSeries,
      isEnabled,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    let previewCounts: { live: number; movie: number; series: number; total: number } | null = null;
    let authWarning: string | null = null;
    if (newServer.accessTokenEnc || (newServer.username && newServer.passwordEnc)) {
      const preview = await fetchJellyfinServerPreview(newServer, true);
      if (!preview.ok) {
        res.status(400).json({
          error: preview.error || 'Połączono z serwerem, ale logowanie nie powiodło się.',
        });
        return;
      }
      previewCounts = preview.counts;
    } else {
      authWarning = 'Serwer zapisany i zweryfikowany. Uzupełnij login i hasło (lub token API), aby wygenerować listę IPTV.';
    }

    const existing = await loadJellyfinServers(db);
    await saveJellyfinServers(db, [...existing, newServer], getActor(req));
    await createAuditLog(db, {
      eventType: 'JELLYFIN_SERVER_CREATED',
      actor: getActor(req),
      summary: `Dodano serwer Jellyfin „${name}”.`,
      details: { serverId: newServer.id, host: toPublicJellyfinServer(newServer).host },
    });

    res.status(201).json({
      server: toPublicJellyfinServer(newServer),
      probe,
      counts: previewCounts,
      authWarning,
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/jellyfin/servers/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const servers = await loadJellyfinServers(db);
    const idx = servers.findIndex((s) => s.id === targetId);
    if (idx === -1) {
      res.status(404).json({ error: 'Serwer Jellyfin nie został znaleziony.' });
      return;
    }
    const existing = servers[idx]!;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

    const nextBaseUrl =
      typeof body.baseUrl === 'string' && body.baseUrl.trim()
        ? (() => {
            const norm = normalizeJellyfinBaseUrl(body.baseUrl);
            if (!norm.valid || !norm.baseUrl) {
              throw Object.assign(new Error(norm.reason || 'Nieprawidłowy adres URL.'), { statusCode: 400 });
            }
            return norm.baseUrl;
          })()
        : existing.baseUrl;

    const updated: StoredJellyfinServer = {
      ...existing,
      name:
        typeof body.name === 'string' && body.name.trim().length >= 2
          ? body.name.trim().slice(0, 80)
          : existing.name,
      baseUrl: nextBaseUrl,
      username: typeof body.username === 'string' ? body.username.trim().slice(0, 160) : existing.username,
      passwordEnc:
        typeof body.password === 'string' && body.password.length > 0
          ? encryptJellyfinSecret(body.password.slice(0, 300))
          : body.clearPassword === true
            ? ''
            : existing.passwordEnc,
      accessTokenEnc:
        typeof body.accessToken === 'string' && body.accessToken.trim().length > 0
          ? encryptJellyfinSecret(body.accessToken.trim().slice(0, 400))
          : body.clearAccessToken === true
            ? ''
            : existing.accessTokenEnc,
      userId: typeof body.userId === 'string' ? body.userId.trim().slice(0, 120) : existing.userId,
      includeLiveTv: typeof body.includeLiveTv === 'boolean' ? body.includeLiveTv : existing.includeLiveTv,
      includeMovies: typeof body.includeMovies === 'boolean' ? body.includeMovies : existing.includeMovies,
      includeSeries: typeof body.includeSeries === 'boolean' ? body.includeSeries : existing.includeSeries,
      isEnabled: typeof body.isEnabled === 'boolean' ? body.isEnabled : existing.isEnabled,
      updatedAt: new Date().toISOString(),
    };

    const nextList = [...servers];
    nextList[idx] = updated;
    await saveJellyfinServers(db, nextList, getActor(req));
    clearJellyfinCache(updated.id);

    await createAuditLog(db, {
      eventType: 'JELLYFIN_SERVER_UPDATED',
      actor: getActor(req),
      summary: `Zaktualizowano serwer Jellyfin „${updated.name}”.`,
      details: { serverId: updated.id },
    });

    res.json({
      server: toPublicJellyfinServer(updated),
      serverTime: updated.updatedAt,
    });
  } catch (err) {
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode === 400) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Nieprawidłowe dane.' });
      return;
    }
    next(err);
  }
});

app.post('/api/jellyfin/servers/:id/test', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const servers = await loadJellyfinServers(db);
    const server = servers.find((s) => s.id === targetId);
    if (!server) {
      res.status(404).json({ error: 'Serwer Jellyfin nie został znaleziony.' });
      return;
    }

    const probe = await probeJellyfinPublicInfo(server.baseUrl);
    if (!probe.ok) {
      res.status(400).json({ error: probe.error || 'Serwer nie odpowiada.' });
      return;
    }

    if (!server.accessTokenEnc && !(server.username && server.passwordEnc)) {
      res.json({
        ok: true,
        authenticated: false,
        probe,
        counts: { live: 0, movie: 0, series: 0, total: 0 },
        message: 'Serwer działa! Uzupełnij login/hasło lub token API, aby pobrać kanały i listę IPTV.',
        serverTime: new Date().toISOString(),
      });
      return;
    }

    const preview = await fetchJellyfinServerPreview(server, true);
    if (!preview.ok) {
      res.status(400).json({
        error: preview.error || 'Połączenie działa, ale logowanie nie powiodło się.',
      });
      return;
    }

    res.json({
      ok: true,
      authenticated: true,
      probe,
      counts: preview.counts,
      viewsCount: preview.views.length,
      latencyMs: preview.latencyMs,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/jellyfin/servers/:id/items', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const servers = await loadJellyfinServers(db);
    const server = servers.find((s) => s.id === targetId);
    if (!server) {
      res.status(404).json({ error: 'Serwer Jellyfin nie został znaleziony.' });
      return;
    }
    const preview = await fetchJellyfinServerPreview(server, refresh);
    if (!preview.ok) {
      res.status(400).json({ error: preview.error || 'Nie udało się pobrać listy z serwera Jellyfin.' });
      return;
    }
    res.json({
      entries: preview.entries,
      views: preview.views,
      counts: preview.counts,
      diagnostics: preview.diagnostics || null,
      latencyMs: preview.latencyMs,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/jellyfin/servers/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const servers = await loadJellyfinServers(db);
    const target = servers.find((s) => s.id === targetId);
    if (!target) {
      res.status(404).json({ error: 'Serwer Jellyfin nie został znaleziony.' });
      return;
    }
    const nextList = servers.filter((s) => s.id !== targetId);
    await saveJellyfinServers(db, nextList, getActor(req));
    clearJellyfinCache(targetId);

    await createAuditLog(db, {
      eventType: 'JELLYFIN_SERVER_DELETED',
      actor: getActor(req),
      summary: `Usunięto serwer Jellyfin „${target.name}”.`,
      details: { serverId: target.id },
    });

    res.json({ ok: true, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

// =========================================================
// Admin WebDAV Servers Management API
// =========================================================
app.get('/api/webdav/servers', requireAdmin, async (_req: AuthRequest, res, next) => {
  try {
    const servers = await loadWebdavServers(db);
    res.json({
      servers: servers.map(toPublicWebdavServer),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/webdav/servers', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const name = String(body.name || '').trim().slice(0, 80);
    const rawUrl = String(body.baseUrl || '').trim();
    const username = String(body.username || '').trim().slice(0, 160);
    const password = typeof body.password === 'string' ? body.password.slice(0, 300) : '';
    const isEnabled = body.isEnabled !== false;

    if (name.length < 2) {
      res.status(400).json({ error: 'Nazwa serwera WebDAV musi mieć co najmniej 2 znaki.' });
      return;
    }
    const norm = normalizeWebdavBaseUrl(rawUrl);
    if (!norm.valid || !norm.baseUrl) {
      res.status(400).json({ error: norm.reason || 'Nieprawidłowy adres serwera WebDAV.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const newServer = {
      id: crypto.randomUUID(),
      name,
      baseUrl: norm.baseUrl,
      username,
      passwordEnc: password ? encryptWebdavPassword(password) : '',
      isEnabled,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const probe = await listWebdavDirectory(newServer, '/', 12_000, true);
    if (!probe.ok) {
      res.status(400).json({ error: probe.error || 'Nie udało się połączyć z serwerem WebDAV.' });
      return;
    }

    const existing = await loadWebdavServers(db);
    const nextList = [...existing, newServer];
    await saveWebdavServers(db, nextList, getActor(req));
    await createAuditLog(db, {
      eventType: 'WEBDAV_SERVER_CREATED',
      actor: getActor(req),
      summary: `Dodano serwer WebDAV „${name}”.`,
      details: { serverId: newServer.id, host: toPublicWebdavServer(newServer).host },
    });

    res.status(201).json({
      server: toPublicWebdavServer(newServer),
      entriesCount: probe.entries?.length || 0,
      latencyMs: probe.latencyMs,
      serverTime: nowIso,
    });
  } catch (err) {
    next(err);
  }
});

app.patch('/api/webdav/servers/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const servers = await loadWebdavServers(db);
    const idx = servers.findIndex((s) => s.id === targetId);
    if (idx === -1) {
      res.status(404).json({ error: 'Nie znaleziono serwera WebDAV.' });
      return;
    }
    const current = servers[idx]!;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

    let nextName = current.name;
    if (typeof body.name === 'string') {
      const trimmed = body.name.trim().slice(0, 80);
      if (trimmed.length < 2) {
        res.status(400).json({ error: 'Nazwa serwera WebDAV musi mieć co najmniej 2 znaki.' });
        return;
      }
      nextName = trimmed;
    }

    let nextBaseUrl = current.baseUrl;
    let originChanged = false;
    if (typeof body.baseUrl === 'string') {
      const norm = normalizeWebdavBaseUrl(body.baseUrl);
      if (!norm.valid || !norm.baseUrl) {
        res.status(400).json({ error: norm.reason || 'Nieprawidłowy adres serwera WebDAV.' });
        return;
      }
      try {
        originChanged = new URL(norm.baseUrl).origin !== new URL(current.baseUrl).origin;
      } catch {
        originChanged = true;
      }
      nextBaseUrl = norm.baseUrl;
    }

    const hasNewPassword = typeof body.password === 'string' && body.password.length > 0;
    if (originChanged && current.passwordEnc && !hasNewPassword) {
      res.status(400).json({
        error: 'Po zmianie adresu hosta WebDAV wpisz ponownie hasło, aby nie wysyłać poprzednich danych logowania na inny serwer.',
      });
      return;
    }

    const nextUsername =
      typeof body.username === 'string' ? body.username.trim().slice(0, 160) : current.username;
    const nextPasswordEnc = hasNewPassword
      ? encryptWebdavPassword((body.password as string).slice(0, 300))
      : current.passwordEnc;
    const nextEnabled = typeof body.isEnabled === 'boolean' ? body.isEnabled : current.isEnabled;

    const updated = {
      ...current,
      name: nextName,
      baseUrl: nextBaseUrl,
      username: nextUsername,
      passwordEnc: nextPasswordEnc,
      isEnabled: nextEnabled,
      updatedAt: new Date().toISOString(),
    };
    const nextList = [...servers];
    nextList[idx] = updated;
    await saveWebdavServers(db, nextList, getActor(req));
    clearWebdavCache(updated.id);

    res.json({
      server: toPublicWebdavServer(updated),
      serverTime: updated.updatedAt,
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/webdav/servers/:id/test', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const servers = await loadWebdavServers(db);
    const server = servers.find((s) => s.id === targetId);
    if (!server) {
      res.status(404).json({ error: 'Nie znaleziono serwera WebDAV.' });
      return;
    }
    const probe = await listWebdavDirectory(server, '/', 12_000, true);
    if (!probe.ok) {
      res.status(400).json({ error: probe.error || 'Błąd połączenia z serwerem WebDAV.' });
      return;
    }
    res.json({
      ok: true,
      entriesCount: probe.entries?.length || 0,
      latencyMs: probe.latencyMs,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.get('/api/webdav/servers/:id/browse', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const servers = await loadWebdavServers(db);
    const server = servers.find((s) => s.id === targetId);
    if (!server) {
      res.status(404).json({ error: 'Nie znaleziono serwera WebDAV.' });
      return;
    }
    const relPath = typeof req.query.path === 'string' && req.query.path.trim() ? req.query.path.trim() : '/';
    const listed = await listWebdavDirectory(server, relPath, 12_000, req.query.refresh === '1');
    if (!listed.ok) {
      res.status(400).json({ error: listed.error || 'Nie udało się odczytać katalogu WebDAV.' });
      return;
    }
    res.json({
      path: relPath.startsWith('/') ? relPath : `/${relPath}`,
      entries: listed.entries || [],
      latencyMs: listed.latencyMs,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/webdav/servers/:id', requireAdmin, async (req: AuthRequest, res, next) => {
  try {
    const targetId = String(req.params.id || '');
    const servers = await loadWebdavServers(db);
    const target = servers.find((s) => s.id === targetId);
    if (!target) {
      res.status(404).json({ error: 'Nie znaleziono serwera WebDAV.' });
      return;
    }
    const nextList = servers.filter((s) => s.id !== targetId);
    await saveWebdavServers(db, nextList, getActor(req));
    clearWebdavCache(targetId);
    await createAuditLog(db, {
      eventType: 'WEBDAV_SERVER_DELETED',
      actor: getActor(req),
      summary: `Usunięto serwer WebDAV „${target.name}”.`,
      details: { serverId: targetId },
    });
    res.json({ ok: true, serverTime: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

// Mount admin extras API router (alerts, usage/limits, groups, favorites, backups, subtitles PL, Trakt)
app.use('/api', createExtrasRouter({ db, getActor }));

// Mount public Stremio/Nuvio-compatible addon router
app.use('/addon', createAddonRouter({ db, nuvioAdapter }));

// Mount subscription-gated Xtream Codes API router (TiviMate / IPTV Smarters / XCIPTV)
app.use(createXtreamRouter({ db, nuvioAdapter }));

// Mount external REST API v1
app.use(
  '/api/v1',
  createApiV1Router({
    db,
    nuvioAdapter,
    sanitizeAccount,
    sanitizeAuditLog,
    sanitizeSubscriptionHistory,
    computeStats,
    getClientIp,
  }),
);

// Catch unknown API routes
app.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'Nie znaleziono zasobu API.' });
});

// Centralized error handler (no stack traces or internal DB details leaked)
app.use((err: Error & { code?: string; status?: number; statusCode?: number; cause?: { code?: string } }, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof URIError || err?.status === 400 || err?.statusCode === 400) {
    res.status(400).json({ error: 'Nieprawidłowy format żądania lub adresu URL.' });
    return;
  }
  console.error('[Nuvio API Error]:', err);
  const pgCode = err?.code || err?.cause?.code || '';
  if (pgCode === '42P01') {
    res.status(500).json({
      error: 'Brakuje tabel w bazie danych (42P01). Sprawdź logi Render lub ponownie uruchom usługę.',
    });
    return;
  }
  if (pgCode === '42703') {
    res.status(500).json({
      error: 'Struktura starej bazy danych nie pasuje do nowej wersji (42703). Utwórz czystą bazę PostgreSQL w Renderze i podmień DATABASE_URL.',
    });
    return;
  }
  if (pgCode === '28P01' || pgCode === '3D000') {
    res.status(500).json({
      error: `Błąd dostępu do bazy danych (${pgCode}). Sprawdź DATABASE_URL w Render → Environment.`,
    });
    return;
  }
  if (pgCode === 'ECONNREFUSED' || pgCode === 'ENOTFOUND' || pgCode === 'ETIMEDOUT' || pgCode === 'ERR_INVALID_URL') {
    res.status(500).json({
      error: `Nie można połączyć się z bazą danych (${pgCode}). Sprawdź Internal Database URL w DATABASE_URL.`,
    });
    return;
  }
  res.status(500).json({
    error: pgCode
      ? `Wystąpił wewnętrzny błąd serwera (${pgCode}).`
      : 'Wystąpił wewnętrzny błąd serwera.',
  });
});

async function startServer() {
  try {
    await ensureDatabaseSchema();
  } catch (err) {
    console.error('[Nuvio DB Init Error]: Nie udało się zweryfikować schematu bazy danych:', err);
  }

  if (!config.isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Brak zbudowanej aplikacji frontendowej (dist/index.html).');
      }
    });
  }

  const server = app.listen(config.port, config.host, () => {
    console.log(
      `[Nuvio Account Manager PRO] Serwer uruchomiony na http://${config.host}:${config.port} (${config.nodeEnv})`,
    );
  });

  // Production keep-alive self-ping (helps prevent idle sleep on free hosting tiers)
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  if (config.isProduction && process.env.KEEP_ALIVE_ENABLED !== 'false') {
    const rawKeepAliveBase =
      process.env.RENDER_EXTERNAL_URL?.trim() || process.env.ADDON_PUBLIC_URL?.trim() || '';
    const keepAliveBase = rawKeepAliveBase ? normalizePublicBaseUrl(rawKeepAliveBase) : null;
    if (keepAliveBase && keepAliveBase.startsWith('https://') && !isPrivateOrAuthGatedBaseUrl(keepAliveBase)) {
      const healthUrl = `${keepAliveBase}/api/health`;
      const pingSelf = () => {
        fetch(healthUrl, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
          headers: { 'User-Agent': 'NuvioKeepAlive/1.0' },
        }).catch(() => undefined);
      };
      keepAliveTimer = setInterval(pingSelf, 10 * 60 * 1000);
      keepAliveTimer.unref?.();
    }
  }

  // Background TorBox library auto-refresh (keeps M3U playlist & Stremio cache warm every 10 min)
  let torboxRefreshTimer: ReturnType<typeof setInterval> | null = null;
  if (isTorboxConfigured()) {
    const refreshTorboxCache = () => {
      void getTorboxLibrary(true).catch(() => undefined);
    };
    torboxRefreshTimer = setInterval(refreshTorboxCache, 10 * 60 * 1000);
    torboxRefreshTimer.unref?.();
  }

  const shutdown = () => {
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
    if (torboxRefreshTimer) {
      clearInterval(torboxRefreshTimer);
      torboxRefreshTimer = null;
    }
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void startServer();
