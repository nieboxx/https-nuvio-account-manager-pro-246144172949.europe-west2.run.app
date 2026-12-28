import crypto from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type {
  AccountRow,
  ApiKeyRow,
  AuditLogRow,
  SubscriptionHistoryRow,
} from '../db.ts';
import type { NuvioTVAdapter } from '../integrations/nuvioAdapter.ts';
import { buildOpenApiSpec } from '../openapi.ts';
import { SlidingWindowRateLimiter, hashApiKey, hashPassword } from '../security.ts';
import {
  createAuditLog,
  createNotification,
  createSubscriptionHistory,
  processExpiredAccounts,
} from '../services/expirationService.ts';
import {
  changeAccountStatusSchema,
  computeDurationMs,
  createAccountSchema,
  durationToStoredDays,
  formatDurationPl,
  formatZodError,
  renewAccountSchema,
  updateAccountSchema,
} from '../validation.ts';
import type { ApiKeyScope } from '../validation.ts';

interface ApiKeyContext {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
}

type ApiV1Request = Request & { apiKey?: ApiKeyContext };

interface CreateApiV1RouterDeps {
  db: DatabaseSync;
  nuvioAdapter: NuvioTVAdapter;
  sanitizeAccount: (row: AccountRow) => Record<string, unknown>;
  sanitizeAuditLog: (row: AuditLogRow) => Record<string, unknown>;
  sanitizeSubscriptionHistory: (row: SubscriptionHistoryRow) => Record<string, unknown>;
  computeStats: () => Record<string, number>;
  getClientIp: (req: Request) => string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function extractRawApiKey(req: Request): string | null {
  const headerKey = req.headers['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const candidate = authHeader.slice('Bearer '.length).trim();
    if (candidate.startsWith('nvp_')) {
      return candidate;
    }
  }

  return null;
}

function parseScopes(rawJson: string): ApiKeyScope[] {
  try {
    const parsed = JSON.parse(rawJson);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is ApiKeyScope => typeof item === 'string');
    }
  } catch {
    // ignore malformed
  }
  return [];
}

function findAccountByIdentifier(db: DatabaseSync, identifier: string): AccountRow | undefined {
  const clean = identifier.trim();
  if (!clean || clean.length > 100) return undefined;
  return db
    .prepare('SELECT * FROM accounts WHERE id = ? OR login = ? OR account_id = ? LIMIT 1')
    .get(clean, clean, clean) as unknown as AccountRow | undefined;
}

function getStatusLabelPl(status: string): string {
  if (status === 'active') return 'Aktywne';
  if (status === 'expired') return 'Wygasłe';
  if (status === 'suspended') return 'Zablokowane';
  return status;
}

export function createApiV1Router(deps: CreateApiV1RouterDeps) {
  const {
    db,
    nuvioAdapter,
    sanitizeAccount,
    sanitizeAuditLog,
    sanitizeSubscriptionHistory,
    computeStats,
    getClientIp,
  } = deps;

  const router = express.Router();
  const keyRateLimiter = new SlidingWindowRateLimiter(120, 60 * 1000);

  function requireApiKey(requiredScope?: ApiKeyScope) {
    return (req: ApiV1Request, res: Response, next: NextFunction): void => {
      const rawKey = extractRawApiKey(req);
      if (!rawKey) {
        res.status(401).json({
          error: 'Brak klucza API. Przekaż nagłówek X-API-Key lub Authorization: Bearer nvp_...',
        });
        return;
      }

      if (!rawKey.startsWith('nvp_') || rawKey.length < 24 || rawKey.length > 128) {
        res.status(401).json({ error: 'Nieprawidłowy format klucza API.' });
        return;
      }

      const keyHash = hashApiKey(rawKey);
      const row = db
        .prepare('SELECT * FROM api_keys WHERE key_hash = ? LIMIT 1')
        .get(keyHash) as unknown as ApiKeyRow | undefined;

      if (!row) {
        res.status(401).json({ error: 'Nieprawidłowy klucz API.' });
        return;
      }

      if (row.is_active !== 1 || row.revoked_at) {
        res.status(401).json({ error: 'Ten klucz API został unieważniony.' });
        return;
      }

      if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
        res.status(401).json({ error: 'Ten klucz API wygasł.' });
        return;
      }

      const rate = keyRateLimiter.check(row.id);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: `Przekroczono limit zapytań API. Spróbuj ponownie za ${rate.retryAfterSec} sek.`,
        });
        return;
      }
      keyRateLimiter.recordFailure(row.id);

      const scopes = parseScopes(row.scopes_json);
      if (requiredScope && !scopes.includes(requiredScope)) {
        res.status(403).json({
          error: `Klucz API nie posiada wymaganego uprawnienia: ${requiredScope}.`,
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const ip = getClientIp(req).slice(0, 64);
      db.prepare(`
        UPDATE api_keys
        SET last_used_at = ?, last_used_ip = ?, request_count = request_count + 1
        WHERE id = ?
      `).run(nowIso, ip, row.id);

      req.apiKey = {
        id: row.id,
        name: row.name,
        prefix: row.key_prefix,
        scopes,
      };
      next();
    };
  }

  // Public health check
  router.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
    });
  });

  // Public OpenAPI 3.0.3 schema (metadata only, no secrets)
  router.get('/openapi.json', (req, res) => {
    const protocol = req.headers['x-forwarded-proto'] === 'https' ? 'https' : req.protocol;
    const host = req.get('host') || 'localhost:3000';
    res.json(buildOpenApiSpec(`${protocol}://${host}`));
  });

  // Stats & active key info
  router.get('/status', requireApiKey('accounts:read'), async (req: ApiV1Request, res, next) => {
    try {
      await processExpiredAccounts(db, nuvioAdapter, `api:${req.apiKey!.name}`);
      res.json({
        stats: computeStats(),
        apiKey: {
          name: req.apiKey!.name,
          prefix: req.apiKey!.prefix,
          scopes: req.apiKey!.scopes,
        },
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // List accounts
  router.get('/accounts', requireApiKey('accounts:read'), async (req: ApiV1Request, res, next) => {
    try {
      await processExpiredAccounts(db, nuvioAdapter, `api:${req.apiKey!.name}`);

      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
      const limitRaw = Number.parseInt(String(req.query.limit ?? '50'), 10);
      const offsetRaw = Number.parseInt(String(req.query.offset ?? '0'), 10);
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, limitRaw)) : 50;
      const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;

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
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const countRow = db
        .prepare(`SELECT COUNT(*) as total FROM accounts ${whereSql}`)
        .get(...params) as { total: number };

      const rows = db
        .prepare(`SELECT * FROM accounts ${whereSql} ORDER BY end_date ASC LIMIT ? OFFSET ?`)
        .all(...params, limit, offset) as unknown as AccountRow[];

      res.json({
        accounts: rows.map(sanitizeAccount),
        pagination: {
          total: Number(countRow?.total || 0),
          limit,
          offset,
        },
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Get single account by UUID, login, or accountId
  router.get('/accounts/:identifier', requireApiKey('accounts:read'), async (req: ApiV1Request, res, next) => {
    try {
      await processExpiredAccounts(db, nuvioAdapter, `api:${req.apiKey!.name}`);
      const account = findAccountByIdentifier(db, String(req.params.identifier || ''));
      if (!account) {
        res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
        return;
      }

      res.json({
        account: sanitizeAccount(account),
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Fast subscription access verification endpoint
  router.get('/accounts/:identifier/verify', requireApiKey('accounts:read'), async (req: ApiV1Request, res, next) => {
    try {
      await processExpiredAccounts(db, nuvioAdapter, `api:${req.apiKey!.name}`);
      const account = findAccountByIdentifier(db, String(req.params.identifier || ''));
      if (!account) {
        res.status(404).json({
          valid: false,
          reason: 'not_found',
          error: 'Nie znaleziono wskazanego konta.',
        });
        return;
      }

      const nowMs = Date.now();
      const endMs = Date.parse(account.end_date);
      const remainingSeconds = Number.isFinite(endMs) ? Math.max(0, Math.floor((endMs - nowMs) / 1000)) : 0;
      const valid = account.status === 'active' && remainingSeconds > 0;

      res.json({
        valid,
        login: account.login,
        accountId: account.account_id,
        status: account.status,
        expiresAt: account.end_date,
        remainingSeconds,
        remainingDays: Math.floor(remainingSeconds / 86400),
        serverTime: new Date(nowMs).toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Create account
  router.post('/accounts', requireApiKey('accounts:write'), async (req: ApiV1Request, res, next) => {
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
        res.status(409).json({ error: 'Konto o podanym loginie lub identyfikatorze już istnieje.' });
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
      const actor = `api:${req.apiKey!.name}`;

      const adapterResult = await nuvioAdapter.syncAccount({
        accountId: parsed.data.accountId,
        login: parsed.data.login,
        status,
        endDate: endDateObj.toISOString(),
      });

      const timestamp = now.toISOString();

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
          adapterResult.executed ? timestamp : null,
          timestamp,
          timestamp
        );

        createSubscriptionHistory(db, {
          accountRefId: id,
          accountLogin: parsed.data.login,
          accountCode: parsed.data.accountId,
          action: 'Utworzono przez API',
          durationDays: parsed.data.durationDays,
          previousEndDate: null,
          newEndDate: endDateObj.toISOString(),
          performedBy: actor,
        });

        createAuditLog(db, {
          eventType: 'ACCOUNT_CREATED',
          actor,
          accountRefId: id,
          accountLogin: parsed.data.login,
          summary: `Dodano konto ${parsed.data.login} (${parsed.data.accountId}) przez API v1 na ${durationLabel}.`,
          details: {
            source: 'api_v1',
            keyPrefix: req.apiKey!.prefix,
            durationDays: parsed.data.durationDays,
            durationHours: parsed.data.durationHours,
            durationMinutes: parsed.data.durationMinutes,
          },
        });

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      const created = db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as unknown as AccountRow;
      res.status(201).json({
        account: sanitizeAccount(created),
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Update account
  router.patch('/accounts/:identifier', requireApiKey('accounts:write'), async (req: ApiV1Request, res, next) => {
    try {
      const existing = findAccountByIdentifier(db, String(req.params.identifier || ''));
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
        .prepare('SELECT id FROM accounts WHERE (login = ? OR account_id = ?) AND id != ?')
        .get(nextLogin, nextAccountId, existing.id) as { id: string } | undefined;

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

      const actor = `api:${req.apiKey!.name}`;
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

        createAuditLog(db, {
          eventType: 'ACCOUNT_UPDATED',
          actor,
          accountRefId: existing.id,
          accountLogin: nextLogin,
          summary: `Zaktualizowano konto ${nextLogin} przez API v1.`,
          details: { source: 'api_v1', keyPrefix: req.apiKey!.prefix },
        });

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      const updated = db.prepare('SELECT * FROM accounts WHERE id = ?').get(existing.id) as unknown as AccountRow;
      res.json({
        account: sanitizeAccount(updated),
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Renew subscription via API
  router.post('/accounts/:identifier/renew', requireApiKey('subscriptions:renew'), async (req: ApiV1Request, res, next) => {
    try {
      const existing = findAccountByIdentifier(db, String(req.params.identifier || ''));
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
      const actor = `api:${req.apiKey!.name}`;

      const adapterResult = await nuvioAdapter.unblockAccount({
        accountId: existing.account_id,
        login: existing.login,
        reason: 'api_subscription_renewed',
      });

      const timestamp = new Date(nowMs).toISOString();

      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare(`
          UPDATE accounts
          SET start_date = ?, end_date = ?, duration_days = ?, status = 'active',
              integration_status = ?, last_integration_sync = ?, updated_at = ?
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
          action: `Odnowiono przez API (+${durationLabel})`,
          durationDays: parsed.data.durationDays,
          previousEndDate: existing.end_date,
          newEndDate: newEndIso,
          performedBy: actor,
        });

        createAuditLog(db, {
          eventType: 'SUBSCRIPTION_RENEWED',
          actor,
          accountRefId: existing.id,
          accountLogin: existing.login,
          summary: `Odnowiono abonament konta ${existing.login} o ${durationLabel} przez API v1.`,
          details: {
            source: 'api_v1',
            keyPrefix: req.apiKey!.prefix,
            mode: parsed.data.mode,
            durationDays: parsed.data.durationDays,
            durationHours: parsed.data.durationHours,
            durationMinutes: parsed.data.durationMinutes,
            newEndDate: newEndIso,
          },
        });

        createNotification(db, {
          type: 'info',
          title: `Odnowienie przez API: ${existing.login}`,
          message: `Klucz ${req.apiKey!.name} przedłużył abonament do ${new Date(newEndIso).toLocaleString('pl-PL')}.`,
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
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Change status via API
  router.post('/accounts/:identifier/status', requireApiKey('accounts:write'), async (req: ApiV1Request, res, next) => {
    try {
      const existing = findAccountByIdentifier(db, String(req.params.identifier || ''));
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
          error: 'Nie można aktywować konta z wygasłą datą abonamentu. Użyj endpointu /renew.',
        });
        return;
      }

      const adapterResult =
        parsed.data.status === 'active'
          ? await nuvioAdapter.unblockAccount({
              accountId: existing.account_id,
              login: existing.login,
              reason: parsed.data.reason || 'api_activation',
            })
          : await nuvioAdapter.blockAccount({
              accountId: existing.account_id,
              login: existing.login,
              reason: parsed.data.reason || `api_${parsed.data.status}`,
            });

      const actor = `api:${req.apiKey!.name}`;
      const timestamp = new Date().toISOString();

      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare(`
          UPDATE accounts
          SET status = ?, integration_status = ?, last_integration_sync = ?, updated_at = ?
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
          actor,
          accountRefId: existing.id,
          accountLogin: existing.login,
          summary: `Zmieniono status konta ${existing.login} przez API v1: ${getStatusLabelPl(existing.status)} → ${getStatusLabelPl(parsed.data.status)}.`,
          details: { source: 'api_v1', keyPrefix: req.apiKey!.prefix, reason: parsed.data.reason },
        });

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      const updated = db.prepare('SELECT * FROM accounts WHERE id = ?').get(existing.id) as unknown as AccountRow;
      res.json({
        account: sanitizeAccount(updated),
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Delete account via API
  router.delete('/accounts/:identifier', requireApiKey('accounts:delete'), (req: ApiV1Request, res) => {
    const existing = findAccountByIdentifier(db, String(req.params.identifier || ''));
    if (!existing) {
      res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
      return;
    }

    const actor = `api:${req.apiKey!.name}`;

    db.exec('BEGIN IMMEDIATE;');
    try {
      createSubscriptionHistory(db, {
        accountRefId: existing.id,
        accountLogin: existing.login,
        accountCode: existing.account_id,
        action: 'Usunięto przez API',
        durationDays: existing.duration_days,
        previousEndDate: existing.end_date,
        newEndDate: null,
        performedBy: actor,
      });

      createAuditLog(db, {
        eventType: 'ACCOUNT_DELETED',
        actor,
        accountRefId: null,
        accountLogin: existing.login,
        summary: `Usunięto konto ${existing.login} (${existing.account_id}) przez API v1.`,
        details: { source: 'api_v1', keyPrefix: req.apiKey!.prefix },
      });

      db.prepare('DELETE FROM accounts WHERE id = ?').run(existing.id);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    res.json({
      ok: true,
      deletedAccountId: existing.account_id,
      serverTime: new Date().toISOString(),
    });
  });

  // Read history via API
  router.get('/history', requireApiKey('history:read'), (req: ApiV1Request, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
    const limitRaw = Number.parseInt(String(req.query.limit ?? '50'), 10);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, limitRaw)) : 50;

    const subRows = search
      ? (db
          .prepare(
            'SELECT * FROM subscription_history WHERE account_login LIKE ? OR account_code LIKE ? ORDER BY created_at DESC LIMIT ?'
          )
          .all(`%${search}%`, `%${search}%`, limit) as unknown as SubscriptionHistoryRow[])
      : (db
          .prepare('SELECT * FROM subscription_history ORDER BY created_at DESC LIMIT ?')
          .all(limit) as unknown as SubscriptionHistoryRow[]);

    const logRows = search
      ? (db
          .prepare(
            "SELECT * FROM audit_logs WHERE summary LIKE ? OR COALESCE(account_login, '') LIKE ? ORDER BY created_at DESC LIMIT ?"
          )
          .all(`%${search}%`, `%${search}%`, limit) as unknown as AuditLogRow[])
      : (db
          .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?')
          .all(limit) as unknown as AuditLogRow[]);

    res.json({
      subscriptionHistory: subRows.map(sanitizeSubscriptionHistory),
      auditLogs: logRows.map(sanitizeAuditLog),
      serverTime: new Date().toISOString(),
    });
  });

  return router;
}
