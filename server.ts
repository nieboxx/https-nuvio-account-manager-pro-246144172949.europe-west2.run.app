import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { loadConfig } from './server/config.ts';
import { initDatabase } from './server/db.ts';
import type {
  AccountRow,
  AddonTokenRow,
  AdminRow,
  ApiKeyRow,
  AuditLogRow,
  IntegrationSettingsRow,
  NotificationRow,
  SessionRow,
  SubscriptionHistoryRow,
} from './server/db.ts';
import { createNuvioAdapter } from './server/integrations/nuvioAdapter.ts';
import {
  buildAccountManifest,
  buildAddonBaseUrl,
  buildStatusCardMeta,
  createAddonRouter,
  isPrivateOrAuthGatedBaseUrl,
  normalizePublicBaseUrl,
} from './server/routes/addon.ts';
import { createApiV1Router } from './server/routes/apiV1.ts';
import {
  SlidingWindowRateLimiter,
  generateAddonToken,
  generateApiKey,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  neutralizeCsvCell,
  safeTextEquals,
  validateExternalHttpsUrl,
  verifyPassword,
} from './server/security.ts';
import {
  createAuditLog,
  createNotification,
  createSubscriptionHistory,
  processExpiredAccounts,
} from './server/services/expirationService.ts';
import {
  changeAccountStatusSchema,
  changePasswordSchema,
  computeDurationMs,
  createAccountSchema,
  createApiKeySchema,
  durationToStoredDays,
  formatDurationPl,
  formatZodError,
  loginSchema,
  renewAccountSchema,
  setupAdminSchema,
  updateAccountSchema,
  updateNuvioIntegrationSchema,
} from './server/validation.ts';

dotenv.config();

interface AuthContext {
  adminId: string;
  username: string;
  role: 'admin';
  authMode: 'env' | 'database';
  tokenHash: string;
}

type AuthedRequest = Request & { auth?: AuthContext };

const config = loadConfig();
const db = initDatabase(config.databasePath);
const nuvioAdapter = createNuvioAdapter(config, db);
const loginLimiter = new SlidingWindowRateLimiter(10, 15 * 60 * 1000);
const setupLimiter = new SlidingWindowRateLimiter(5, 15 * 60 * 1000);

const DAY_MS = 24 * 60 * 60 * 1000;

function isEnvAdminConfigured(): boolean {
  return config.adminPasswordEnv.length > 0;
}

function getEnvAdminUsername(): string {
  return config.adminUsernameEnv || 'admin';
}

function hasDatabaseAdmin(): boolean {
  const row = db.prepare('SELECT COUNT(*) as total FROM admins').get() as { total: number } | undefined;
  return Boolean(row && row.total > 0);
}

function purgeExpiredSessions(): void {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
}

function sanitizeAccount(row: AccountRow) {
  const nowMs = Date.now();
  const endMs = Date.parse(row.end_date);
  const remainingMs = Number.isFinite(endMs) ? Math.max(0, endMs - nowMs) : 0;
  const isExpiringSoon = row.status === 'active' && remainingMs > 0 && remainingMs <= 7 * DAY_MS;

  return {
    id: row.id,
    login: row.login,
    accountId: row.account_id,
    hasPassword: Boolean(row.password_hash),
    startDate: row.start_date,
    endDate: row.end_date,
    durationDays: row.duration_days,
    status: row.status,
    isExpiringSoon,
    remainingMs,
    notes: row.notes,
    integrationStatus: row.integration_status,
    lastIntegrationSync: row.last_integration_sync,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sanitizeAuditLog(row: AuditLogRow) {
  let details: Record<string, unknown> = {};
  try {
    details = JSON.parse(row.details_json) as Record<string, unknown>;
  } catch {
    details = {};
  }
  return {
    id: row.id,
    eventType: row.event_type,
    actor: row.actor,
    accountRefId: row.account_ref_id,
    accountLogin: row.account_login,
    summary: row.summary,
    details,
    createdAt: row.created_at,
  };
}

function sanitizeSubscriptionHistory(row: SubscriptionHistoryRow) {
  return {
    id: row.id,
    accountRefId: row.account_ref_id,
    accountLogin: row.account_login,
    accountCode: row.account_code,
    action: row.action,
    durationDays: row.duration_days,
    previousEndDate: row.previous_end_date,
    newEndDate: row.new_end_date,
    performedBy: row.performed_by,
    createdAt: row.created_at,
  };
}

function sanitizeNotification(row: NotificationRow) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    message: row.message,
    accountRefId: row.account_ref_id,
    accountLogin: row.account_login,
    isRead: row.is_read === 1,
    createdAt: row.created_at,
  };
}

function sanitizeApiKey(row: ApiKeyRow) {
  let scopes: string[] = [];
  try {
    const parsed = JSON.parse(row.scopes_json);
    if (Array.isArray(parsed)) scopes = parsed.filter((s): s is string => typeof s === 'string');
  } catch {
    scopes = [];
  }
  const isExpired = Boolean(row.expires_at && Date.parse(row.expires_at) <= Date.now());
  return {
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    scopes,
    isActive: row.is_active === 1 && !row.revoked_at && !isExpired,
    isRevoked: Boolean(row.revoked_at) || row.is_active !== 1,
    isExpired,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    lastUsedIp: row.last_used_ip,
    requestCount: row.request_count,
    createdBy: row.created_by,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  };
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown';
  }
  return req.socket.remoteAddress || 'unknown';
}

function issueSession(req: Request, adminId: string, username: string): { token: string; expiresAt: string } {
  purgeExpiredSessions();
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + config.sessionTtlHours * 60 * 60 * 1000).toISOString();
  const userAgent = String(req.headers['user-agent'] || '').slice(0, 240);
  const ipAddress = getClientIp(req).slice(0, 64);

  db.prepare(`
    INSERT INTO sessions (token_hash, admin_id, username, role, expires_at, created_at, user_agent, ip_address)
    VALUES (?, ?, ?, 'admin', ?, ?, ?, ?)
  `).run(tokenHash, adminId, username, expiresAt, now.toISOString(), userAgent, ipAddress);

  return { token, expiresAt };
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Wymagane uwierzytelnienie administratora.' });
    return;
  }

  const rawToken = header.slice('Bearer '.length).trim();
  if (!rawToken || rawToken.length < 20) {
    res.status(401).json({ error: 'Nieprawidłowy token sesji.' });
    return;
  }

  const tokenHash = hashSessionToken(rawToken);
  const session = db
    .prepare('SELECT * FROM sessions WHERE token_hash = ?')
    .get(tokenHash) as unknown as SessionRow | undefined;

  if (!session) {
    res.status(401).json({ error: 'Sesja wygasła lub została zakończona.' });
    return;
  }

  if (Date.parse(session.expires_at) <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    res.status(401).json({ error: 'Sesja wygasła. Zaloguj się ponownie.' });
    return;
  }

  if (session.role !== 'admin') {
    res.status(403).json({ error: 'Brak uprawnień administratora.' });
    return;
  }

  const authMode: 'env' | 'database' = session.admin_id === 'env-admin' ? 'env' : 'database';
  req.auth = {
    adminId: session.admin_id,
    username: session.username,
    role: 'admin',
    authMode,
    tokenHash,
  };
  next();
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

function computeStats() {
  const nowIso = new Date().toISOString();
  const sevenDaysIso = new Date(Date.now() + 7 * DAY_MS).toISOString();

  const row = db
    .prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) as active,
        SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END) as expired,
        SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END) as suspended,
        SUM(CASE WHEN status = 'active' AND end_date > ? AND end_date <= ? THEN 1 ELSE 0 END) as expiringSoon,
        SUM(CASE WHEN integration_status = 'pending_manual' THEN 1 ELSE 0 END) as pendingManualBlock
      FROM accounts
    `)
    .get(nowIso, sevenDaysIso) as {
      total: number;
      active: number | null;
      expired: number | null;
      suspended: number | null;
      expiringSoon: number | null;
      pendingManualBlock: number | null;
    };

  const unreadRow = db
    .prepare('SELECT COUNT(*) as total FROM notifications WHERE is_read = 0')
    .get() as { total: number };

  return {
    totalAccounts: Number(row?.total || 0),
    activeAccounts: Number(row?.active || 0),
    expiredAccounts: Number(row?.expired || 0),
    suspendedAccounts: Number(row?.suspended || 0),
    expiringIn7Days: Number(row?.expiringSoon || 0),
    pendingManualBlock: Number(row?.pendingManualBlock || 0),
    unreadNotifications: Number(unreadRow?.total || 0),
  };
}

function parseAccountListQuery(query: Request['query']) {
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '';
  const status = typeof query.status === 'string' ? query.status.trim() : 'all';
  const sort = typeof query.sort === 'string' ? query.sort.trim() : 'end_date';
  const dir = query.dir === 'desc' ? 'DESC' : 'ASC';

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (search) {
    const pattern = `%${search}%`;
    clauses.push('(login LIKE ? OR account_id LIKE ? OR notes LIKE ?)');
    params.push(pattern, pattern, pattern);
  }

  const nowIso = new Date().toISOString();
  const sevenDaysIso = new Date(Date.now() + 7 * DAY_MS).toISOString();

  if (status === 'active') {
    clauses.push("status = 'active'");
  } else if (status === 'expired') {
    clauses.push("status = 'expired'");
  } else if (status === 'suspended') {
    clauses.push("status = 'suspended'");
  } else if (status === 'expiring_soon') {
    clauses.push("status = 'active' AND end_date > ? AND end_date <= ?");
    params.push(nowIso, sevenDaysIso);
  } else if (status === 'pending_manual') {
    clauses.push("integration_status = 'pending_manual'");
  }

  const sortMap: Record<string, string> = {
    end_date: 'end_date',
    start_date: 'start_date',
    login: 'login',
    account_id: 'account_id',
    status: 'status',
    created_at: 'created_at',
  };
  const orderCol = sortMap[sort] || 'end_date';
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const rows = db
    .prepare(`SELECT * FROM accounts ${whereSql} ORDER BY ${orderCol} ${dir}`)
    .all(...params) as unknown as AccountRow[];

  return rows;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  const origin = req.headers.origin;
  if (origin && config.allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});

app.use(express.json({ limit: '100kb' }));

// Public health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Public auth status (does not expose sensitive account data)
app.get('/api/auth/status', (_req, res) => {
  const envManaged = isEnvAdminConfigured();
  const dbAdminExists = hasDatabaseAdmin();
  res.json({
    needsSetup: !envManaged && !dbAdminExists,
    envManaged,
    serverTime: new Date().toISOString(),
  });
});

// One-time first-run admin setup
app.post('/api/auth/setup', async (req, res, next) => {
  try {
    const ip = getClientIp(req);
    const rate = setupLimiter.check(ip);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Zbyt wiele prób konfiguracji. Spróbuj ponownie za ${rate.retryAfterSec} sek.`,
      });
      return;
    }

    if (isEnvAdminConfigured()) {
      res.status(409).json({
        error: 'Konto administratora jest zarządzane przez zmienne środowiskowe (ADMIN_PASSWORD).',
      });
      return;
    }

    if (hasDatabaseAdmin()) {
      setupLimiter.recordFailure(ip);
      res.status(409).json({
        error: 'Konto administratora zostało już skonfigurowane. Użyj formularza logowania.',
      });
      return;
    }

    const parsed = setupAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      setupLimiter.recordFailure(ip);
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const nowIso = new Date().toISOString();
    const adminId = crypto.randomUUID();

    db.exec('BEGIN IMMEDIATE;');
    try {
      const current = db.prepare('SELECT COUNT(*) as total FROM admins').get() as { total: number };
      if (current.total > 0) {
        db.exec('ROLLBACK;');
        res.status(409).json({ error: 'Administrator został już utworzony.' });
        return;
      }

      db.prepare(`
        INSERT INTO admins (id, username, password_hash, role, created_at, updated_at)
        VALUES (?, ?, ?, 'admin', ?, ?)
      `).run(adminId, parsed.data.username, passwordHash, nowIso, nowIso);

      createAuditLog(db, {
        eventType: 'ADMIN_INITIALIZED',
        actor: parsed.data.username,
        summary: `Utworzono pierwsze konto administratora (${parsed.data.username}).`,
        details: { username: parsed.data.username },
      });

      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    setupLimiter.reset(ip);
    const session = issueSession(req, adminId, parsed.data.username);

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      admin: {
        id: adminId,
        username: parsed.data.username,
        role: 'admin',
        authMode: 'database',
      },
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Admin login
app.post('/api/auth/login', async (req, res, next) => {
  try {
    const ip = getClientIp(req);
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const rateKey = `${ip}:${parsed.data.username.toLowerCase()}`;
    const rate = loginLimiter.check(rateKey);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Zbyt wiele nieudanych prób logowania. Spróbuj ponownie za ${rate.retryAfterSec} sek.`,
      });
      return;
    }

    if (isEnvAdminConfigured()) {
      const expectedUser = getEnvAdminUsername();
      const userOk = safeTextEquals(parsed.data.username.toLowerCase(), expectedUser.toLowerCase());
      const passOk = safeTextEquals(parsed.data.password, config.adminPasswordEnv);
      if (!userOk || !passOk) {
        loginLimiter.recordFailure(rateKey);
        res.status(401).json({ error: 'Nieprawidłowy login lub hasło administratora.' });
        return;
      }

      loginLimiter.reset(rateKey);
      const session = issueSession(req, 'env-admin', expectedUser);
      createAuditLog(db, {
        eventType: 'ADMIN_LOGIN',
        actor: expectedUser,
        summary: `Administrator ${expectedUser} zalogował się do panelu.`,
        details: { authMode: 'env' },
      });

      res.json({
        token: session.token,
        expiresAt: session.expiresAt,
        admin: {
          id: 'env-admin',
          username: expectedUser,
          role: 'admin',
          authMode: 'env',
        },
        serverTime: new Date().toISOString(),
      });
      return;
    }

    const admin = db
      .prepare('SELECT * FROM admins WHERE username = ?')
      .get(parsed.data.username) as unknown as AdminRow | undefined;

    if (!admin) {
      // Constant-ish delay to reduce user enumeration timing leak
      await hashPassword(parsed.data.password);
      loginLimiter.recordFailure(rateKey);
      res.status(401).json({ error: 'Nieprawidłowy login lub hasło administratora.' });
      return;
    }

    const valid = await verifyPassword(parsed.data.password, admin.password_hash);
    if (!valid) {
      loginLimiter.recordFailure(rateKey);
      res.status(401).json({ error: 'Nieprawidłowy login lub hasło administratora.' });
      return;
    }

    loginLimiter.reset(rateKey);
    const session = issueSession(req, admin.id, admin.username);
    createAuditLog(db, {
      eventType: 'ADMIN_LOGIN',
      actor: admin.username,
      summary: `Administrator ${admin.username} zalogował się do panelu.`,
      details: { authMode: 'database' },
    });

    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      admin: {
        id: admin.id,
        username: admin.username,
        role: 'admin',
        authMode: 'database',
      },
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Logout
app.post('/api/auth/logout', requireAdmin, (req: AuthedRequest, res) => {
  if (req.auth) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.auth.tokenHash);
    createAuditLog(db, {
      eventType: 'ADMIN_LOGOUT',
      actor: req.auth.username,
      summary: `Administrator ${req.auth.username} wylogował się z panelu.`,
    });
  }
  res.json({ ok: true });
});

// Current session
app.get('/api/auth/me', requireAdmin, (req: AuthedRequest, res) => {
  res.json({
    admin: {
      id: req.auth!.adminId,
      username: req.auth!.username,
      role: req.auth!.role,
      authMode: req.auth!.authMode,
    },
    serverTime: new Date().toISOString(),
  });
});

// Change admin password (DB-stored admin only)
app.post('/api/auth/change-password', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    if (req.auth!.authMode === 'env') {
      res.status(400).json({
        error: 'Hasło jest zarządzane przez zmienną środowiskową ADMIN_PASSWORD i musi zostać zmienione w konfiguracji serwera.',
      });
      return;
    }

    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const admin = db
      .prepare('SELECT * FROM admins WHERE id = ?')
      .get(req.auth!.adminId) as unknown as AdminRow | undefined;

    if (!admin) {
      res.status(404).json({ error: 'Nie znaleziono konta administratora.' });
      return;
    }

    const matches = await verifyPassword(parsed.data.currentPassword, admin.password_hash);
    if (!matches) {
      res.status(401).json({ error: 'Obecne hasło jest nieprawidłowe.' });
      return;
    }

    const newHash = await hashPassword(parsed.data.newPassword);
    db.prepare('UPDATE admins SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      newHash,
      new Date().toISOString(),
      admin.id
    );

    // Revoke other active sessions for security
    db.prepare('DELETE FROM sessions WHERE admin_id = ? AND token_hash != ?').run(
      admin.id,
      req.auth!.tokenHash
    );

    createAuditLog(db, {
      eventType: 'ADMIN_PASSWORD_CHANGED',
      actor: admin.username,
      summary: 'Zmieniono hasło administratora i unieważniono pozostałe sesje.',
    });

    res.json({ ok: true, message: 'Hasło zostało zaktualizowane.' });
  } catch (err) {
    next(err);
  }
});

// Dashboard overview
app.get('/api/dashboard', requireAdmin, async (_req: AuthedRequest, res, next) => {
  try {
    const expirationResult = await processExpiredAccounts(db, nuvioAdapter, 'system');
    const stats = computeStats();
    const nowIso = new Date().toISOString();
    const sevenDaysIso = new Date(Date.now() + 7 * DAY_MS).toISOString();

    const expiringRows = db
      .prepare(`
        SELECT * FROM accounts
        WHERE status = 'active' AND end_date > ? AND end_date <= ?
        ORDER BY end_date ASC
        LIMIT 8
      `)
      .all(nowIso, sevenDaysIso) as unknown as AccountRow[];

    const activeCountdownRows = db
      .prepare(`
        SELECT * FROM accounts
        WHERE status = 'active' AND end_date > ?
        ORDER BY end_date ASC
        LIMIT 5
      `)
      .all(nowIso) as unknown as AccountRow[];

    const recentAuditRows = db
      .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 8')
      .all() as unknown as AuditLogRow[];

    const recentHistoryRows = db
      .prepare('SELECT * FROM subscription_history ORDER BY created_at DESC LIMIT 8')
      .all() as unknown as SubscriptionHistoryRow[];

    res.json({
      stats,
      expiringAccounts: expiringRows.map(sanitizeAccount),
      activeCountdowns: activeCountdownRows.map(sanitizeAccount),
      recentLogs: recentAuditRows.map(sanitizeAuditLog),
      recentSubscriptions: recentHistoryRows.map(sanitizeSubscriptionHistory),
      integration: nuvioAdapter.getInfo(),
      newlyExpiredCount: expirationResult.expiredCount,
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// List accounts
app.get('/api/accounts', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    await processExpiredAccounts(db, nuvioAdapter, 'system');
    const rows = parseAccountListQuery(req.query);
    res.json({
      accounts: rows.map(sanitizeAccount),
      stats: computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Export CSV (authenticated, formula-injection safe, UTF-8 BOM for Polish Excel)
app.get('/api/accounts/export.csv', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    await processExpiredAccounts(db, nuvioAdapter, 'system');
    const rows = parseAccountListQuery(req.query);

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
        const remainingDays = Math.max(0, Math.ceil((Date.parse(row.end_date) - nowMs) / DAY_MS));
        return [
          row.login,
          row.account_id,
          getStatusLabelPl(row.status),
          row.start_date,
          row.end_date,
          row.duration_days,
          row.status === 'active' ? remainingDays : 0,
          getIntegrationLabelPl(row.integration_status),
          row.notes,
          row.created_at,
        ]
          .map(neutralizeCsvCell)
          .join(';');
      }),
    ];

    createAuditLog(db, {
      eventType: 'CSV_EXPORT',
      actor: req.auth!.username,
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
app.post('/api/accounts/check-expirations', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    const result = await processExpiredAccounts(db, nuvioAdapter, req.auth!.username);
    res.json({
      ...result,
      stats: computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Single account details
app.get('/api/accounts/:id', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    await processExpiredAccounts(db, nuvioAdapter, 'system');
    const row = db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .get(req.params.id) as unknown as AccountRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const historyRows = db
      .prepare('SELECT * FROM subscription_history WHERE account_ref_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(row.id) as unknown as SubscriptionHistoryRow[];

    const logRows = db
      .prepare('SELECT * FROM audit_logs WHERE account_ref_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(row.id) as unknown as AuditLogRow[];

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

// Create new account
app.post('/api/accounts', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    const parsed = createAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const existing = db
      .prepare('SELECT login, account_id FROM accounts WHERE login = ? OR account_id = ?')
      .get(parsed.data.login, parsed.data.accountId) as { login: string; account_id: string } | undefined;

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

    const adapterResult = await nuvioAdapter.syncAccount({
      accountId: parsed.data.accountId,
      login: parsed.data.login,
      status,
      endDate: endDateObj.toISOString(),
    });

    const timestamp = now.toISOString();
    const syncTime = adapterResult.executed ? timestamp : null;

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        INSERT INTO accounts (
          id, login, account_id, password_hash, start_date, end_date, duration_days,
          status, notes, integration_status, last_integration_sync, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        parsed.data.login,
        parsed.data.accountId,
        passwordHash,
        startDateObj.toISOString(),
        endDateObj.toISOString(),
        storedDurationDays,
        status,
        parsed.data.notes || '',
        adapterResult.integrationStatus,
        syncTime,
        timestamp,
        timestamp
      );

      createSubscriptionHistory(db, {
        accountRefId: id,
        accountLogin: parsed.data.login,
        accountCode: parsed.data.accountId,
        action: 'Utworzono abonament',
        durationDays: parsed.data.durationDays,
        previousEndDate: null,
        newEndDate: endDateObj.toISOString(),
        performedBy: req.auth!.username,
      });

      createAuditLog(db, {
        eventType: 'ACCOUNT_CREATED',
        actor: req.auth!.username,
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
        createNotification(db, {
          type: 'expired',
          title: `Konto utworzone jako wygasłe: ${parsed.data.login}`,
          message: `Wybrany okres abonamentu już minął. Konto ${parsed.data.login} ma status wygasłe.`,
          accountRefId: id,
          accountLogin: parsed.data.login,
        });
      }

      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const created = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as AccountRow;
    res.status(201).json({
      account: sanitizeAccount(created),
      integrationMessage: adapterResult.message,
      stats: computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Update account
app.patch('/api/accounts/:id', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    const existing = db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .get(req.params.id) as unknown as AccountRow | undefined;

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
    const nextAccountId = parsed.data.accountId ?? existing.account_id;

    const duplicate = db
      .prepare('SELECT id, login, account_id FROM accounts WHERE (login = ? OR account_id = ?) AND id != ?')
      .get(nextLogin, nextAccountId, existing.id) as { id: string; login: string; account_id: string } | undefined;

    if (duplicate) {
      res.status(409).json({ error: 'Inne konto używa już tego loginu lub identyfikatora.' });
      return;
    }

    const nextStart = parsed.data.startDate ? new Date(parsed.data.startDate).toISOString() : existing.start_date;
    const nextEnd = parsed.data.endDate ? new Date(parsed.data.endDate).toISOString() : existing.end_date;

    if (Date.parse(nextEnd) <= Date.parse(nextStart)) {
      res.status(400).json({ error: 'Data zakończenia musi być późniejsza niż data rozpoczęcia.' });
      return;
    }

    const nextDurationDays = Math.max(
      1,
      Math.min(3650, Math.round((Date.parse(nextEnd) - Date.parse(nextStart)) / DAY_MS))
    );
    const nextNotes = parsed.data.notes !== undefined ? parsed.data.notes : existing.notes;
    const nextPasswordHash = parsed.data.newPassword
      ? await hashPassword(parsed.data.newPassword)
      : existing.password_hash;

    let nextStatus = existing.status;
    if (existing.status === 'expired' && Date.parse(nextEnd) > Date.now()) {
      nextStatus = 'active';
    } else if (existing.status === 'active' && Date.parse(nextEnd) <= Date.now()) {
      nextStatus = 'expired';
    }

    const timestamp = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        UPDATE accounts
        SET login = ?, account_id = ?, password_hash = ?, start_date = ?, end_date = ?,
            duration_days = ?, status = ?, notes = ?, updated_at = ?
        WHERE id = ?
      `).run(
        nextLogin,
        nextAccountId,
        nextPasswordHash,
        nextStart,
        nextEnd,
        nextDurationDays,
        nextStatus,
        nextNotes,
        timestamp,
        existing.id
      );

      if (nextEnd !== existing.end_date) {
        createSubscriptionHistory(db, {
          accountRefId: existing.id,
          accountLogin: nextLogin,
          accountCode: nextAccountId,
          action: 'Zmieniono daty abonamentu',
          durationDays: nextDurationDays,
          previousEndDate: existing.end_date,
          newEndDate: nextEnd,
          performedBy: req.auth!.username,
        });
      }

      const changedFields: string[] = [];
      if (nextLogin !== existing.login) changedFields.push('login');
      if (nextAccountId !== existing.account_id) changedFields.push('identyfikator');
      if (parsed.data.newPassword) changedFields.push('hasło');
      if (nextStart !== existing.start_date) changedFields.push('data startu');
      if (nextEnd !== existing.end_date) changedFields.push('data zakończenia');
      if (nextNotes !== existing.notes) changedFields.push('notatki');
      if (nextStatus !== existing.status) changedFields.push('status');

      createAuditLog(db, {
        eventType: 'ACCOUNT_UPDATED',
        actor: req.auth!.username,
        accountRefId: existing.id,
        accountLogin: nextLogin,
        summary: `Zaktualizowano konto ${nextLogin}${changedFields.length ? ` (${changedFields.join(', ')})` : ''}.`,
        details: {
          changedFields,
          previousStatus: existing.status,
          newStatus: nextStatus,
        },
      });

      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const updated = db.prepare('SELECT * FROM accounts WHERE id = ?').get(existing.id) as unknown as AccountRow;
    res.json({
      account: sanitizeAccount(updated),
      stats: computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Renew subscription
app.post('/api/accounts/:id/renew', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    const existing = db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .get(req.params.id) as unknown as AccountRow | undefined;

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
    const currentEndMs = Date.parse(existing.end_date);
    const baseMs =
      parsed.data.mode === 'extend' && Number.isFinite(currentEndMs) && currentEndMs > nowMs
        ? currentEndMs
        : nowMs;

    const newStartIso = parsed.data.mode === 'from_now' ? new Date(nowMs).toISOString() : existing.start_date;
    const durationMs = computeDurationMs(parsed.data);
    const storedDurationDays = durationToStoredDays(durationMs);
    const durationLabel = formatDurationPl(parsed.data);
    const newEndIso = new Date(baseMs + durationMs).toISOString();

    const adapterResult = await nuvioAdapter.unblockAccount({
      accountId: existing.account_id,
      login: existing.login,
      reason: 'subscription_renewed',
    });

    const timestamp = new Date(nowMs).toISOString();

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        UPDATE accounts
        SET start_date = ?,
            end_date = ?,
            duration_days = ?,
            status = 'active',
            integration_status = ?,
            last_integration_sync = ?,
            updated_at = ?
        WHERE id = ?
      `).run(
        newStartIso,
        newEndIso,
        storedDurationDays,
        adapterResult.integrationStatus,
        adapterResult.executed ? timestamp : existing.last_integration_sync,
        timestamp,
        existing.id
      );

      createSubscriptionHistory(db, {
        accountRefId: existing.id,
        accountLogin: existing.login,
        accountCode: existing.account_id,
        action:
          parsed.data.mode === 'extend'
            ? `Przedłużono (+${durationLabel})`
            : `Odnowiono od dziś (${durationLabel})`,
        durationDays: parsed.data.durationDays,
        previousEndDate: existing.end_date,
        newEndDate: newEndIso,
        performedBy: req.auth!.username,
      });

      createAuditLog(db, {
        eventType: 'SUBSCRIPTION_RENEWED',
        actor: req.auth!.username,
        accountRefId: existing.id,
        accountLogin: existing.login,
        summary: `Odnowiono abonament konta ${existing.login} o ${durationLabel}.`,
        details: {
          mode: parsed.data.mode,
          durationDays: parsed.data.durationDays,
          durationHours: parsed.data.durationHours,
          durationMinutes: parsed.data.durationMinutes,
          previousEndDate: existing.end_date,
          newEndDate: newEndIso,
          integrationMessage: adapterResult.message,
        },
      });

      createNotification(db, {
        type: 'info',
        title: `Odnowiono abonament: ${existing.login}`,
        message: `Abonament konta ${existing.login} został ustawiony do ${new Date(newEndIso).toLocaleString('pl-PL')}.`,
        accountRefId: existing.id,
        accountLogin: existing.login,
      });

      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const updated = db.prepare('SELECT * FROM accounts WHERE id = ?').get(existing.id) as unknown as AccountRow;
    res.json({
      account: sanitizeAccount(updated),
      integrationMessage: adapterResult.message,
      stats: computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Change account status manually (active / suspended / expired)
app.post('/api/accounts/:id/status', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    const existing = db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .get(req.params.id) as unknown as AccountRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const parsed = changeAccountStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    if (parsed.data.status === 'active' && Date.parse(existing.end_date) <= Date.now()) {
      res.status(400).json({
        error: 'Nie można aktywować konta z wygasłą datą abonamentu. Najpierw przedłuż abonament.',
      });
      return;
    }

    const adapterResult =
      parsed.data.status === 'active'
        ? await nuvioAdapter.unblockAccount({
            accountId: existing.account_id,
            login: existing.login,
            reason: parsed.data.reason || 'manual_activation',
          })
        : await nuvioAdapter.blockAccount({
            accountId: existing.account_id,
            login: existing.login,
            reason: parsed.data.reason || `manual_${parsed.data.status}`,
          });

    const timestamp = new Date().toISOString();

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        UPDATE accounts
        SET status = ?,
            integration_status = ?,
            last_integration_sync = ?,
            updated_at = ?
        WHERE id = ?
      `).run(
        parsed.data.status,
        adapterResult.integrationStatus,
        adapterResult.executed ? timestamp : existing.last_integration_sync,
        timestamp,
        existing.id
      );

      createAuditLog(db, {
        eventType: 'STATUS_CHANGED',
        actor: req.auth!.username,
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

      createNotification(db, {
        type: parsed.data.status === 'active' ? 'info' : 'warning',
        title: `Zmiana statusu: ${existing.login}`,
        message: `Status konta zmieniono na ${getStatusLabelPl(parsed.data.status)}. ${adapterResult.message}`,
        accountRefId: existing.id,
        accountLogin: existing.login,
      });

      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const updated = db.prepare('SELECT * FROM accounts WHERE id = ?').get(existing.id) as unknown as AccountRow;
    res.json({
      account: sanitizeAccount(updated),
      integrationMessage: adapterResult.message,
      stats: computeStats(),
      serverTime: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Delete account
app.delete('/api/accounts/:id', requireAdmin, (req: AuthedRequest, res) => {
  const existing = db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .get(req.params.id) as unknown as AccountRow | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
    return;
  }

  db.exec('BEGIN IMMEDIATE;');
  try {
    createSubscriptionHistory(db, {
      accountRefId: existing.id,
      accountLogin: existing.login,
      accountCode: existing.account_id,
      action: 'Usunięto konto',
      durationDays: existing.duration_days,
      previousEndDate: existing.end_date,
      newEndDate: null,
      performedBy: req.auth!.username,
    });

    createAuditLog(db, {
      eventType: 'ACCOUNT_DELETED',
      actor: req.auth!.username,
      accountRefId: null,
      accountLogin: existing.login,
      summary: `Usunięto konto ${existing.login} (${existing.account_id}).`,
      details: {
        accountId: existing.account_id,
        previousStatus: existing.status,
        endDate: existing.end_date,
      },
    });

    db.prepare('DELETE FROM accounts WHERE id = ?').run(existing.id);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  res.json({
    ok: true,
    stats: computeStats(),
    serverTime: new Date().toISOString(),
  });
});

// History (subscription changes + audit logs)
app.get('/api/history', requireAdmin, (req: AuthedRequest, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
  const eventType = typeof req.query.eventType === 'string' ? req.query.eventType.trim() : 'all';

  const subClauses: string[] = [];
  const subParams: string[] = [];
  if (search) {
    const pattern = `%${search}%`;
    subClauses.push('(account_login LIKE ? OR account_code LIKE ? OR action LIKE ? OR performed_by LIKE ?)');
    subParams.push(pattern, pattern, pattern, pattern);
  }
  const subWhere = subClauses.length ? `WHERE ${subClauses.join(' AND ')}` : '';
  const subRows = db
    .prepare(`SELECT * FROM subscription_history ${subWhere} ORDER BY created_at DESC LIMIT 200`)
    .all(...subParams) as unknown as SubscriptionHistoryRow[];

  const logClauses: string[] = [];
  const logParams: string[] = [];
  if (search) {
    const pattern = `%${search}%`;
    logClauses.push('(summary LIKE ? OR COALESCE(account_login, \'\') LIKE ? OR actor LIKE ?)');
    logParams.push(pattern, pattern, pattern);
  }
  if (eventType && eventType !== 'all') {
    logClauses.push('event_type = ?');
    logParams.push(eventType);
  }
  const logWhere = logClauses.length ? `WHERE ${logClauses.join(' AND ')}` : '';
  const logRows = db
    .prepare(`SELECT * FROM audit_logs ${logWhere} ORDER BY created_at DESC LIMIT 200`)
    .all(...logParams) as unknown as AuditLogRow[];

  res.json({
    subscriptionHistory: subRows.map(sanitizeSubscriptionHistory),
    auditLogs: logRows.map(sanitizeAuditLog),
    serverTime: new Date().toISOString(),
  });
});

// Notifications
app.get('/api/notifications', requireAdmin, (_req: AuthedRequest, res) => {
  const rows = db
    .prepare('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100')
    .all() as unknown as NotificationRow[];
  const unreadRow = db
    .prepare('SELECT COUNT(*) as total FROM notifications WHERE is_read = 0')
    .get() as { total: number };

  res.json({
    notifications: rows.map(sanitizeNotification),
    unreadCount: Number(unreadRow?.total || 0),
    serverTime: new Date().toISOString(),
  });
});

app.post('/api/notifications/:id/read', requireAdmin, (req: AuthedRequest, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(req.params.id);
  const unreadRow = db
    .prepare('SELECT COUNT(*) as total FROM notifications WHERE is_read = 0')
    .get() as { total: number };
  res.json({ ok: true, unreadCount: Number(unreadRow?.total || 0) });
});

app.post('/api/notifications/read-all', requireAdmin, (_req: AuthedRequest, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE is_read = 0').run();
  res.json({ ok: true, unreadCount: 0 });
});

app.delete('/api/notifications/clear-read', requireAdmin, (_req: AuthedRequest, res) => {
  db.prepare('DELETE FROM notifications WHERE is_read = 1').run();
  res.json({ ok: true });
});

// Nuvio TV integration adapter info, config, health-check & sync
app.get('/api/integration/nuvio', requireAdmin, (_req: AuthedRequest, res) => {
  const pendingRows = db
    .prepare(
      "SELECT * FROM accounts WHERE integration_status IN ('pending_manual', 'error') ORDER BY updated_at DESC LIMIT 100"
    )
    .all() as unknown as AccountRow[];

  const recentEventRows = db
    .prepare(
      "SELECT * FROM audit_logs WHERE event_type IN ('INTEGRATION_SYNC', 'INTEGRATION_CONFIG_UPDATED', 'AUTO_EXPIRE') ORDER BY created_at DESC LIMIT 15"
    )
    .all() as unknown as AuditLogRow[];

  res.json({
    integration: nuvioAdapter.getInfo(),
    pendingAccounts: pendingRows.map(sanitizeAccount),
    recentEvents: recentEventRows.map(sanitizeAuditLog),
    serverTime: new Date().toISOString(),
  });
});

app.put('/api/integration/nuvio/config', requireAdmin, (req: AuthedRequest, res) => {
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

  const existing = db
    .prepare("SELECT * FROM integration_settings WHERE id = 'nuvio'")
    .get() as unknown as IntegrationSettingsRow | undefined;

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
      : existing?.api_key || '';

  const nextWebhookSecret = parsed.data.clearWebhookSecret
    ? ''
    : parsed.data.webhookSecret && parsed.data.webhookSecret.length > 0
      ? parsed.data.webhookSecret
      : existing?.webhook_secret || '';

  if (parsed.data.mode === 'supabase_admin' && !nextApiKey) {
    res.status(400).json({
      error: 'Tryb Nuvio TV / Supabase Admin API wymaga podania klucza Service Role.',
    });
    return;
  }

  const nowIso = new Date().toISOString();
  db.prepare(`
    INSERT INTO integration_settings (
      id, mode, base_url, api_key, webhook_secret, timeout_ms,
      block_on_expire, unblock_on_renew, updated_by, updated_at
    ) VALUES ('nuvio', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      mode = excluded.mode,
      base_url = excluded.base_url,
      api_key = excluded.api_key,
      webhook_secret = excluded.webhook_secret,
      timeout_ms = excluded.timeout_ms,
      block_on_expire = excluded.block_on_expire,
      unblock_on_renew = excluded.unblock_on_renew,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(
    parsed.data.mode,
    trimmedUrl,
    nextApiKey,
    nextWebhookSecret,
    parsed.data.timeoutMs,
    parsed.data.blockOnExpire ? 1 : 0,
    parsed.data.unblockOnRenew ? 1 : 0,
    req.auth!.username,
    nowIso
  );

  createAuditLog(db, {
    eventType: 'INTEGRATION_CONFIG_UPDATED',
    actor: req.auth!.username,
    summary: `Zaktualizowano konfigurację integracji Nuvio TV (tryb: ${parsed.data.mode}).`,
    details: {
      mode: parsed.data.mode,
      hasBaseUrl: Boolean(trimmedUrl),
      hasApiKey: Boolean(nextApiKey),
      hasWebhookSecret: Boolean(nextWebhookSecret),
      blockOnExpire: parsed.data.blockOnExpire,
      unblockOnRenew: parsed.data.unblockOnRenew,
    },
  });

  res.json({
    integration: nuvioAdapter.getInfo(),
    message: 'Konfiguracja integracji Nuvio TV została zapisana.',
    serverTime: nowIso,
  });
});

app.post('/api/integration/nuvio/health-check', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    const result = await nuvioAdapter.healthCheck();
    createAuditLog(db, {
      eventType: 'INTEGRATION_SYNC',
      actor: req.auth!.username,
      summary: `Test połączenia Nuvio TV: ${result.message}`,
      details: {
        reachable: result.reachable,
        httpStatus: result.httpStatus,
        latencyMs: result.latencyMs,
      },
    });
    res.json({
      ...result,
      integration: nuvioAdapter.getInfo(),
      checkedAt: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/integration/nuvio/sync/:id', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    const account = db
      .prepare('SELECT * FROM accounts WHERE id = ?')
      .get(req.params.id) as unknown as AccountRow | undefined;

    if (!account) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const result = await nuvioAdapter.syncAccount({
      accountId: account.account_id,
      login: account.login,
      status: account.status,
      endDate: account.end_date,
    });

    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE accounts
      SET integration_status = ?, last_integration_sync = ?, updated_at = ?
      WHERE id = ?
    `).run(
      result.integrationStatus,
      result.executed ? nowIso : account.last_integration_sync,
      nowIso,
      account.id
    );

    createAuditLog(db, {
      eventType: 'INTEGRATION_SYNC',
      actor: req.auth!.username,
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

app.post('/api/integration/nuvio/sync-pending', requireAdmin, async (req: AuthedRequest, res, next) => {
  try {
    const pendingRows = db
      .prepare(
        "SELECT * FROM accounts WHERE integration_status IN ('pending_manual', 'error') ORDER BY updated_at ASC LIMIT 50"
      )
      .all() as unknown as AccountRow[];

    let syncedCount = 0;
    let failedCount = 0;

    for (const account of pendingRows) {
      const result = await nuvioAdapter.syncAccount({
        accountId: account.account_id,
        login: account.login,
        status: account.status,
        endDate: account.end_date,
      });

      const nowIso = new Date().toISOString();
      db.prepare(`
        UPDATE accounts
        SET integration_status = ?, last_integration_sync = ?, updated_at = ?
        WHERE id = ?
      `).run(
        result.integrationStatus,
        result.executed ? nowIso : account.last_integration_sync,
        nowIso,
        account.id
      );

      if (result.executed) {
        syncedCount += 1;
      } else {
        failedCount += 1;
      }
    }

    createAuditLog(db, {
      eventType: 'INTEGRATION_SYNC',
      actor: req.auth!.username,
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
app.get('/api/api-keys', requireAdmin, (_req: AuthedRequest, res) => {
  const rows = db
    .prepare('SELECT * FROM api_keys ORDER BY created_at DESC')
    .all() as unknown as ApiKeyRow[];

  res.json({
    apiKeys: rows.map(sanitizeApiKey),
    serverTime: new Date().toISOString(),
  });
});

app.post('/api/api-keys', requireAdmin, (req: AuthedRequest, res) => {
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

  db.prepare(`
    INSERT INTO api_keys (
      id, name, key_prefix, key_hash, scopes_json, is_active, expires_at, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
  `).run(
    id,
    parsed.data.name,
    prefix,
    hash,
    JSON.stringify(uniqueScopes),
    expiresAt,
    req.auth!.username,
    now.toISOString()
  );

  createAuditLog(db, {
    eventType: 'API_KEY_CREATED',
    actor: req.auth!.username,
    summary: `Utworzono klucz API "${parsed.data.name}" (${prefix}...).`,
    details: { prefix, scopes: uniqueScopes, expiresAt },
  });

  const row = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as unknown as ApiKeyRow;
  res.status(201).json({
    apiKey: sanitizeApiKey(row),
    rawKey,
    serverTime: now.toISOString(),
  });
});

app.post('/api/api-keys/:id/revoke', requireAdmin, (req: AuthedRequest, res) => {
  const existing = db
    .prepare('SELECT * FROM api_keys WHERE id = ?')
    .get(req.params.id) as unknown as ApiKeyRow | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Nie znaleziono wskazanego klucza API.' });
    return;
  }

  const nowIso = new Date().toISOString();
  db.prepare('UPDATE api_keys SET is_active = 0, revoked_at = ? WHERE id = ?').run(nowIso, existing.id);

  createAuditLog(db, {
    eventType: 'API_KEY_REVOKED',
    actor: req.auth!.username,
    summary: `Unieważniono klucz API "${existing.name}" (${existing.key_prefix}...).`,
    details: { prefix: existing.key_prefix },
  });

  const updated = db.prepare('SELECT * FROM api_keys WHERE id = ?').get(existing.id) as unknown as ApiKeyRow;
  res.json({ apiKey: sanitizeApiKey(updated) });
});

app.delete('/api/api-keys/:id', requireAdmin, (req: AuthedRequest, res) => {
  const existing = db
    .prepare('SELECT * FROM api_keys WHERE id = ?')
    .get(req.params.id) as unknown as ApiKeyRow | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Nie znaleziono wskazanego klucza API.' });
    return;
  }

  db.prepare('DELETE FROM api_keys WHERE id = ?').run(existing.id);

  createAuditLog(db, {
    eventType: 'API_KEY_DELETED',
    actor: req.auth!.username,
    summary: `Usunięto klucz API "${existing.name}" (${existing.key_prefix}...).`,
    details: { prefix: existing.key_prefix },
  });

  res.json({ ok: true });
});

// Admin Nuvio addon link management
app.get('/api/addon/links', requireAdmin, (req: AuthedRequest, res) => {
  const rows = db
    .prepare(`
      SELECT
        a.id, a.login, a.account_id, a.status, a.end_date,
        t.id as token_id, t.token_prefix, t.is_active, t.last_accessed_at,
        t.access_count, t.created_at as token_created_at, t.revoked_at
      FROM accounts a
      LEFT JOIN addon_tokens t ON t.account_ref_id = a.id
      ORDER BY a.end_date ASC
    `)
    .all() as unknown as Array<{
      id: string;
      login: string;
      account_id: string;
      status: string;
      end_date: string;
      token_id: string | null;
      token_prefix: string | null;
      is_active: number | null;
      last_accessed_at: string | null;
      access_count: number | null;
      token_created_at: string | null;
      revoked_at: string | null;
    }>;

  const effectiveBaseUrl = buildAddonBaseUrl(req);
  const envPublicUrl = normalizePublicBaseUrl(process.env.ADDON_PUBLIC_URL);

  res.json({
    links: rows.map((row) => ({
      accountRefId: row.id,
      login: row.login,
      accountId: row.account_id,
      accountStatus: row.status,
      endDate: row.end_date,
      hasToken: Boolean(row.token_id),
      isActive: row.is_active === 1 && !row.revoked_at,
      isRevoked: Boolean(row.token_id) && (row.is_active !== 1 || Boolean(row.revoked_at)),
      tokenPrefix: row.token_prefix,
      lastAccessedAt: row.last_accessed_at,
      accessCount: Number(row.access_count || 0),
      createdAt: row.token_created_at,
      revokedAt: row.revoked_at,
    })),
    effectiveBaseUrl,
    envPublicUrl,
    isPrivatePreviewHost: isPrivateOrAuthGatedBaseUrl(effectiveBaseUrl),
    serverTime: new Date().toISOString(),
  });
});

app.post('/api/addon/links/:accountId/generate', requireAdmin, (req: AuthedRequest, res) => {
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

  const account = db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .get(req.params.accountId) as unknown as AccountRow | undefined;

  if (!account) {
    res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
    return;
  }

  const { rawToken, prefix, hash } = generateAddonToken();
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  db.prepare(`
    INSERT INTO addon_tokens (
      id, account_ref_id, token_prefix, token_hash, is_active, last_accessed_at,
      access_count, created_by, created_at, revoked_at
    ) VALUES (?, ?, ?, ?, 1, NULL, 0, ?, ?, NULL)
    ON CONFLICT(account_ref_id) DO UPDATE SET
      id = excluded.id,
      token_prefix = excluded.token_prefix,
      token_hash = excluded.token_hash,
      is_active = 1,
      last_accessed_at = NULL,
      access_count = 0,
      created_by = excluded.created_by,
      created_at = excluded.created_at,
      revoked_at = NULL
  `).run(id, account.id, prefix, hash, req.auth!.username, nowIso);

  createAuditLog(db, {
    eventType: 'ADDON_LINK_GENERATED',
    actor: req.auth!.username,
    accountRefId: account.id,
    accountLogin: account.login,
    summary: `Wygenerowano link dodatku Nuvio dla konta ${account.login} (${prefix}...).`,
    details: { prefix },
  });

  const baseUrl = buildAddonBaseUrl(req, overrideBaseUrl);
  res.status(201).json({
    manifestUrl: `${baseUrl}/addon/${rawToken}/manifest.json`,
    effectiveBaseUrl: baseUrl,
    isPrivatePreviewHost: isPrivateOrAuthGatedBaseUrl(baseUrl),
    tokenPrefix: prefix,
    accountLogin: account.login,
    accountId: account.account_id,
    serverTime: nowIso,
  });
});

app.post('/api/addon/links/:accountId/revoke', requireAdmin, (req: AuthedRequest, res) => {
  const account = db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .get(req.params.accountId) as unknown as AccountRow | undefined;

  if (!account) {
    res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
    return;
  }

  const token = db
    .prepare('SELECT * FROM addon_tokens WHERE account_ref_id = ?')
    .get(account.id) as unknown as AddonTokenRow | undefined;

  if (!token) {
    res.status(404).json({ error: 'To konto nie posiada aktywnego linku dodatku.' });
    return;
  }

  const nowIso = new Date().toISOString();
  db.prepare('UPDATE addon_tokens SET is_active = 0, revoked_at = ? WHERE id = ?').run(nowIso, token.id);

  createAuditLog(db, {
    eventType: 'ADDON_LINK_REVOKED',
    actor: req.auth!.username,
    accountRefId: account.id,
    accountLogin: account.login,
    summary: `Unieważniono link dodatku Nuvio dla konta ${account.login} (${token.token_prefix}...).`,
    details: { prefix: token.token_prefix },
  });

  res.json({ ok: true, serverTime: nowIso });
});

app.get('/api/addon/preview/:accountId', requireAdmin, (req: AuthedRequest, res) => {
  const account = db
    .prepare('SELECT * FROM accounts WHERE id = ?')
    .get(req.params.accountId) as unknown as AccountRow | undefined;

  if (!account) {
    res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
    return;
  }

  const token = db
    .prepare('SELECT token_prefix FROM addon_tokens WHERE account_ref_id = ?')
    .get(account.id) as { token_prefix: string } | undefined;

  const rawPublicBaseUrl =
    typeof req.query.publicBaseUrl === 'string' ? req.query.publicBaseUrl.trim() : '';
  const overrideBaseUrl = rawPublicBaseUrl ? normalizePublicBaseUrl(rawPublicBaseUrl) : null;
  const baseUrl = buildAddonBaseUrl(req, overrideBaseUrl);
  res.json({
    manifest: buildAccountManifest(account, baseUrl, token?.token_prefix || 'preview'),
    meta: buildStatusCardMeta(account, baseUrl),
  });
});

// Mount public Stremio/Nuvio-compatible addon router
app.use('/addon', createAddonRouter({ db, nuvioAdapter }));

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
  })
);

// Catch unknown API routes
app.all('/api/*', (_req, res) => {
  res.status(404).json({ error: 'Nie znaleziono zasobu API.' });
});

// Centralized error handler (no stack traces leaked)
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[Nuvio API Error]:', err.message);
  res.status(500).json({ error: 'Wystąpił wewnętrzny błąd serwera.' });
});

async function startServer() {
  // Run initial expiration sweep on boot
  try {
    const initial = await processExpiredAccounts(db, nuvioAdapter, 'system-boot');
    if (initial.expiredCount > 0) {
      console.log(`[Nuvio] Oznaczono jako wygasłe konta przy starcie: ${initial.expiredCount}`);
    }
  } catch (err) {
    console.error('[Nuvio] Błąd wstępnego sprawdzania wygaśnięć:', err);
  }

  const expirationTimer = setInterval(() => {
    void processExpiredAccounts(db, nuvioAdapter, 'system').catch((err) => {
      console.error('[Nuvio] Błąd cyklicznego sprawdzania wygaśnięć:', err);
    });
  }, config.expirationCheckIntervalMs);

  // Clean up expired sessions periodically
  const sessionTimer = setInterval(() => {
    try {
      purgeExpiredSessions();
    } catch (err) {
      console.error('[Nuvio] Błąd czyszczenia sesji:', err);
    }
  }, 15 * 60 * 1000);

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
    console.log(`[Nuvio Account Manager PRO] Serwer uruchomiony na http://${config.host}:${config.port} (${config.nodeEnv})`);
  });

  const shutdown = () => {
    clearInterval(expirationTimer);
    clearInterval(sessionTimer);
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void startServer();
