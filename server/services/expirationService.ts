import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountRow } from '../db.ts';
import type { NuvioTVAdapter } from '../integrations/nuvioAdapter.ts';

export interface ExpirationRunResult {
  expiredCount: number;
  processedAccounts: Array<{
    id: string;
    login: string;
    accountId: string;
    integrationStatus: string;
  }>;
}

export function createAuditLog(
  db: DatabaseSync,
  params: {
    eventType: string;
    actor: string;
    accountRefId?: string | null;
    accountLogin?: string | null;
    summary: string;
    details?: Record<string, unknown>;
  }
): void {
  const stmt = db.prepare(`
    INSERT INTO audit_logs (id, event_type, actor, account_ref_id, account_login, summary, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    crypto.randomUUID(),
    params.eventType,
    params.actor,
    params.accountRefId ?? null,
    params.accountLogin ?? null,
    params.summary,
    JSON.stringify(params.details ?? {}),
    new Date().toISOString()
  );
}

export function createSubscriptionHistory(
  db: DatabaseSync,
  params: {
    accountRefId?: string | null;
    accountLogin: string;
    accountCode: string;
    action: string;
    durationDays?: number | null;
    previousEndDate?: string | null;
    newEndDate?: string | null;
    performedBy: string;
  }
): void {
  const stmt = db.prepare(`
    INSERT INTO subscription_history (
      id, account_ref_id, account_login, account_code, action, duration_days,
      previous_end_date, new_end_date, performed_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  stmt.run(
    crypto.randomUUID(),
    params.accountRefId ?? null,
    params.accountLogin,
    params.accountCode,
    params.action,
    params.durationDays ?? null,
    params.previousEndDate ?? null,
    params.newEndDate ?? null,
    params.performedBy,
    new Date().toISOString()
  );
}

export function createNotification(
  db: DatabaseSync,
  params: {
    type: 'warning' | 'expired' | 'info' | 'integration';
    title: string;
    message: string;
    accountRefId?: string | null;
    accountLogin?: string | null;
  }
): void {
  const stmt = db.prepare(`
    INSERT INTO notifications (id, type, title, message, account_ref_id, account_login, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
  `);
  stmt.run(
    crypto.randomUUID(),
    params.type,
    params.title,
    params.message,
    params.accountRefId ?? null,
    params.accountLogin ?? null,
    new Date().toISOString()
  );
}

export async function processExpiredAccounts(
  db: DatabaseSync,
  adapter: NuvioTVAdapter,
  triggerActor = 'system'
): Promise<ExpirationRunResult> {
  const nowIso = new Date().toISOString();
  const findExpiredStmt = db.prepare(`
    SELECT * FROM accounts
    WHERE status = 'active' AND end_date <= ?
    ORDER BY end_date ASC
  `);

  const expiredAccounts = findExpiredStmt.all(nowIso) as unknown as AccountRow[];
  if (expiredAccounts.length === 0) {
    return { expiredCount: 0, processedAccounts: [] };
  }

  const markExpiredStmt = db.prepare(`
    UPDATE accounts
    SET status = 'expired',
        integration_status = ?,
        last_integration_sync = ?,
        updated_at = ?
    WHERE id = ? AND status = 'active'
  `);

  const processedAccounts: ExpirationRunResult['processedAccounts'] = [];

  for (const account of expiredAccounts) {
    const adapterResult = await adapter.blockAccount({
      accountId: account.account_id,
      login: account.login,
      reason: 'subscription_expired',
    });

    const timestamp = new Date().toISOString();
    const syncTime = adapterResult.executed ? timestamp : account.last_integration_sync;

    db.exec('BEGIN IMMEDIATE;');
    try {
      const updateResult = markExpiredStmt.run(
        adapterResult.integrationStatus,
        syncTime,
        timestamp,
        account.id
      );

      if (Number(updateResult.changes) === 0) {
        db.exec('COMMIT;');
        continue;
      }

      createSubscriptionHistory(db, {
        accountRefId: account.id,
        accountLogin: account.login,
        accountCode: account.account_id,
        action: 'Wygasł automatycznie',
        durationDays: account.duration_days,
        previousEndDate: account.end_date,
        newEndDate: account.end_date,
        performedBy: triggerActor,
      });

      createAuditLog(db, {
        eventType: 'AUTO_EXPIRE',
        actor: triggerActor,
        accountRefId: account.id,
        accountLogin: account.login,
        summary: `Abonament konta ${account.login} wygasł automatycznie.`,
        details: {
          accountId: account.account_id,
          previousStatus: 'active',
          newStatus: 'expired',
          endedAt: account.end_date,
          integrationExecuted: adapterResult.executed,
          integrationStatus: adapterResult.integrationStatus,
          integrationMessage: adapterResult.message,
        },
      });

      createNotification(db, {
        type: 'expired',
        title: `Abonament wygasł: ${account.login}`,
        message: adapterResult.executed
          ? `Status konta ${account.login} (${account.account_id}) został zmieniony na wygasłe, a dostęp został zablokowany przez adapter Nuvio TV.`
          : `Status konta ${account.login} (${account.account_id}) został zmieniony na wygasłe. ${adapterResult.message}`,
        accountRefId: account.id,
        accountLogin: account.login,
      });

      db.exec('COMMIT;');

      processedAccounts.push({
        id: account.id,
        login: account.login,
        accountId: account.account_id,
        integrationStatus: adapterResult.integrationStatus,
      });
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
  }

  return {
    expiredCount: processedAccounts.length,
    processedAccounts,
  };
}
