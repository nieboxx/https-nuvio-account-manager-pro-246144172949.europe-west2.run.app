import crypto from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { and, asc, desc, eq, gt, ilike, lte, ne, or, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import { accounts, apiKeys, auditLogs, subscriptionHistory } from '../../src/db/schema.ts';
import type { AccountRecord, AuditLogRecord, SubscriptionHistoryRecord } from '../../src/db/schema.ts';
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
  db: AppDatabase;
  nuvioAdapter: NuvioTVAdapter;
  sanitizeAccount: (row: AccountRecord) => Record<string, unknown>;
  sanitizeAuditLog: (row: AuditLogRecord) => Record<string, unknown>;
  sanitizeSubscriptionHistory: (row: SubscriptionHistoryRecord) => Record<string, unknown>;
  computeStats: () => Promise<Record<string, number>>;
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

async function findAccountByIdentifier(db: AppDatabase, identifier: string): Promise<AccountRecord | undefined> {
  const clean = identifier.trim();
  if (!clean || clean.length > 100) return undefined;
  const rows = await db
    .select()
    .from(accounts)
    .where(or(eq(accounts.id, clean), eq(accounts.login, clean), eq(accounts.accountId, clean)))
    .limit(1);
  return rows[0];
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
  const invalidKeyLimiter = new SlidingWindowRateLimiter(30, 60 * 1000);

  function requireApiKey(requiredScope?: ApiKeyScope) {
    return async (req: ApiV1Request, res: Response, next: NextFunction): Promise<void> => {
      try {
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

        const clientIp = getClientIp(req).slice(0, 64);
        const invalidCheck = invalidKeyLimiter.check(clientIp);
        if (!invalidCheck.allowed) {
          res.setHeader('Retry-After', String(invalidCheck.retryAfterSec));
          res.status(429).json({
            error: `Zbyt wiele nieudanych prób uwierzytelnienia. Spróbuj ponownie za ${invalidCheck.retryAfterSec} sek.`,
          });
          return;
        }

        const keyHash = hashApiKey(rawKey);
        const rows = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash)).limit(1);
        const row = rows[0];

        if (!row) {
          invalidKeyLimiter.recordFailure(clientIp);
          res.status(401).json({ error: 'Nieprawidłowy klucz API.' });
          return;
        }

        if (!row.isActive || row.revokedAt) {
          res.status(401).json({ error: 'Ten klucz API został unieważniony.' });
          return;
        }

        if (row.expiresAt && Date.parse(row.expiresAt) <= Date.now()) {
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

        const scopes = parseScopes(row.scopesJson);
        if (requiredScope && !scopes.includes(requiredScope)) {
          res.status(403).json({
            error: `Klucz API nie posiada wymaganego uprawnienia: ${requiredScope}.`,
          });
          return;
        }

        const nowIso = new Date().toISOString();
        const ip = getClientIp(req).slice(0, 64);
        await db
          .update(apiKeys)
          .set({
            lastUsedAt: nowIso,
            lastUsedIp: ip,
            requestCount: sql`${apiKeys.requestCount} + 1`,
          })
          .where(eq(apiKeys.id, row.id));

        req.apiKey = {
          id: row.id,
          name: row.name,
          prefix: row.keyPrefix,
          scopes,
        };
        next();
      } catch (err) {
        next(err);
      }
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
        stats: await computeStats(),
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
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const countRows = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(accounts)
        .where(whereClause);

      const rows = await db
        .select()
        .from(accounts)
        .where(whereClause)
        .orderBy(asc(accounts.endDate))
        .limit(limit)
        .offset(offset);

      res.json({
        accounts: rows.map(sanitizeAccount),
        pagination: {
          total: Number(countRows[0]?.total || 0),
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
      const account = await findAccountByIdentifier(db, String(req.params.identifier || ''));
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
      const account = await findAccountByIdentifier(db, String(req.params.identifier || ''));
      if (!account) {
        res.status(404).json({
          valid: false,
          reason: 'not_found',
          error: 'Nie znaleziono wskazanego konta.',
        });
        return;
      }

      const nowMs = Date.now();
      const endMs = Date.parse(account.endDate);
      const remainingSeconds = Number.isFinite(endMs) ? Math.max(0, Math.floor((endMs - nowMs) / 1000)) : 0;
      const valid = account.status === 'active' && remainingSeconds > 0;

      res.json({
        valid,
        login: account.login,
        accountId: account.accountId,
        status: account.status,
        expiresAt: account.endDate,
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

      const existingRows = await db
        .select({ login: accounts.login, accountId: accounts.accountId })
        .from(accounts)
        .where(or(eq(accounts.login, parsed.data.login), eq(accounts.accountId, parsed.data.accountId)))
        .limit(1);

      if (existingRows.length > 0) {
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
            lastIntegrationSync: adapterResult.executed ? timestamp : null,
            createdAt: timestamp,
            updatedAt: timestamp,
          })
          .returning();

        await createSubscriptionHistory(tx, {
          accountRefId: id,
          accountLogin: parsed.data.login,
          accountCode: parsed.data.accountId,
          action: 'Utworzono przez API',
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
          summary: `Dodano konto ${parsed.data.login} (${parsed.data.accountId}) przez API v1 na ${durationLabel}.`,
          details: {
            source: 'api_v1',
            keyPrefix: req.apiKey!.prefix,
            durationDays: parsed.data.durationDays,
            durationHours: parsed.data.durationHours,
            durationMinutes: parsed.data.durationMinutes,
          },
        });

        return inserted!;
      });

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
      const existing = await findAccountByIdentifier(db, String(req.params.identifier || ''));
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

      const actor = `api:${req.apiKey!.name}`;
      const timestamp = new Date().toISOString();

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

        await createAuditLog(tx, {
          eventType: 'ACCOUNT_UPDATED',
          actor,
          accountRefId: existing.id,
          accountLogin: nextLogin,
          summary: `Zaktualizowano konto ${nextLogin} przez API v1.`,
          details: { source: 'api_v1', keyPrefix: req.apiKey!.prefix },
        });

        return row!;
      });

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
      const existing = await findAccountByIdentifier(db, String(req.params.identifier || ''));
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
      const actor = `api:${req.apiKey!.name}`;

      const adapterResult = await nuvioAdapter.unblockAccount({
        accountId: existing.accountId,
        login: existing.login,
        reason: 'api_subscription_renewed',
      });

      const timestamp = new Date(nowMs).toISOString();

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
          action: `Odnowiono przez API (+${durationLabel})`,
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

        await createNotification(tx, {
          type: 'info',
          title: `Odnowienie przez API: ${existing.login}`,
          message: `Klucz ${req.apiKey!.name} przedłużył abonament do ${new Date(newEndIso).toLocaleString('pl-PL')}.`,
          accountRefId: existing.id,
          accountLogin: existing.login,
        });

        return row!;
      });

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
      const existing = await findAccountByIdentifier(db, String(req.params.identifier || ''));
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
          error: 'Nie można aktywować konta z wygasłą datą abonamentu. Użyj endpointu /renew.',
        });
        return;
      }

      const adapterResult =
        parsed.data.status === 'active'
          ? await nuvioAdapter.unblockAccount({
              accountId: existing.accountId,
              login: existing.login,
              reason: parsed.data.reason || 'api_activation',
            })
          : await nuvioAdapter.blockAccount({
              accountId: existing.accountId,
              login: existing.login,
              reason: parsed.data.reason || `api_${parsed.data.status}`,
            });

      const actor = `api:${req.apiKey!.name}`;
      const timestamp = new Date().toISOString();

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
          summary: `Zmieniono status konta ${existing.login} przez API v1: ${getStatusLabelPl(existing.status)} → ${getStatusLabelPl(parsed.data.status)}.`,
          details: { source: 'api_v1', keyPrefix: req.apiKey!.prefix, reason: parsed.data.reason },
        });

        return row!;
      });

      res.json({
        account: sanitizeAccount(updated),
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Delete account via API
  router.delete('/accounts/:identifier', requireApiKey('accounts:delete'), async (req: ApiV1Request, res, next) => {
    try {
      const existing = await findAccountByIdentifier(db, String(req.params.identifier || ''));
      if (!existing) {
        res.status(404).json({ error: 'Nie znaleziono wskazanego konta.' });
        return;
      }

      const actor = `api:${req.apiKey!.name}`;

      await db.transaction(async (tx) => {
        await createSubscriptionHistory(tx, {
          accountRefId: existing.id,
          accountLogin: existing.login,
          accountCode: existing.accountId,
          action: 'Usunięto przez API',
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
          summary: `Usunięto konto ${existing.login} (${existing.accountId}) przez API v1.`,
          details: { source: 'api_v1', keyPrefix: req.apiKey!.prefix },
        });

        await tx.delete(accounts).where(eq(accounts.id, existing.id));
      });

      res.json({
        ok: true,
        deletedAccountId: existing.accountId,
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  // Read history via API
  router.get('/history', requireApiKey('history:read'), async (req: ApiV1Request, res, next) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
      const limitRaw = Number.parseInt(String(req.query.limit ?? '50'), 10);
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(200, limitRaw)) : 50;

      const pattern = search ? `%${search}%` : '';

      const subRows = search
        ? await db
            .select()
            .from(subscriptionHistory)
            .where(or(ilike(subscriptionHistory.accountLogin, pattern), ilike(subscriptionHistory.accountCode, pattern)))
            .orderBy(desc(subscriptionHistory.createdAt))
            .limit(limit)
        : await db.select().from(subscriptionHistory).orderBy(desc(subscriptionHistory.createdAt)).limit(limit);

      const logRows = search
        ? await db
            .select()
            .from(auditLogs)
            .where(
              or(
                ilike(auditLogs.summary, pattern),
                ilike(sql`COALESCE(${auditLogs.accountLogin}, '')`, pattern),
              ),
            )
            .orderBy(desc(auditLogs.createdAt))
            .limit(limit)
        : await db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(limit);

      res.json({
        subscriptionHistory: subRows.map(sanitizeSubscriptionHistory),
        auditLogs: logRows.map(sanitizeAuditLog),
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
