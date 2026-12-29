import crypto from 'node:crypto';
import { and, asc, eq, lte } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import {
  accounts,
  addonTokens,
  auditLogs,
  notifications,
  subscriptionHistory,
} from '../../src/db/schema.ts';
import type { NuvioTVAdapter } from '../integrations/nuvioAdapter.ts';
import { hashPassword } from '../security.ts';

type DbExecutor = Pick<AppDatabase, 'insert' | 'update' | 'select'>;

export interface ExpirationRunResult {
  expiredCount: number;
  processedAccounts: Array<{
    id: string;
    login: string;
    accountId: string;
    integrationStatus: string;
    passwordRotated: boolean;
    addonRevoked: boolean;
  }>;
}

export async function createAuditLog(
  db: DbExecutor,
  params: {
    eventType: string;
    actor: string;
    accountRefId?: string | null;
    accountLogin?: string | null;
    summary: string;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  await db.insert(auditLogs).values({
    id: crypto.randomUUID(),
    eventType: params.eventType,
    actor: params.actor,
    accountRefId: params.accountRefId ?? null,
    accountLogin: params.accountLogin ?? null,
    summary: params.summary,
    detailsJson: JSON.stringify(params.details ?? {}),
    createdAt: new Date().toISOString(),
  });
}

export async function createSubscriptionHistory(
  db: DbExecutor,
  params: {
    accountRefId?: string | null;
    accountLogin: string;
    accountCode: string;
    action: string;
    durationDays?: number | null;
    previousEndDate?: string | null;
    newEndDate?: string | null;
    performedBy: string;
  },
): Promise<void> {
  await db.insert(subscriptionHistory).values({
    id: crypto.randomUUID(),
    accountRefId: params.accountRefId ?? null,
    accountLogin: params.accountLogin,
    accountCode: params.accountCode,
    action: params.action,
    durationDays: params.durationDays ?? null,
    previousEndDate: params.previousEndDate ?? null,
    newEndDate: params.newEndDate ?? null,
    performedBy: params.performedBy,
    createdAt: new Date().toISOString(),
  });
}

export async function createNotification(
  db: DbExecutor,
  params: {
    type: 'warning' | 'expired' | 'info' | 'integration';
    title: string;
    message: string;
    accountRefId?: string | null;
    accountLogin?: string | null;
  },
): Promise<void> {
  await db.insert(notifications).values({
    id: crypto.randomUUID(),
    type: params.type,
    title: params.title,
    message: params.message,
    accountRefId: params.accountRefId ?? null,
    accountLogin: params.accountLogin ?? null,
    isRead: false,
    createdAt: new Date().toISOString(),
  });
}

export async function processExpiredAccounts(
  db: AppDatabase,
  adapter: NuvioTVAdapter,
  triggerActor = 'system',
): Promise<ExpirationRunResult> {
  const nowIso = new Date().toISOString();
  const expiredAccounts = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.status, 'active'), lte(accounts.endDate, nowIso)))
    .orderBy(asc(accounts.endDate));

  if (expiredAccounts.length === 0) {
    return { expiredCount: 0, processedAccounts: [] };
  }

  const cfg = await adapter.getEffectiveConfig();
  const processedAccounts: ExpirationRunResult['processedAccounts'] = [];

  for (const account of expiredAccounts) {
    const shouldRotate = cfg.rotatePasswordOnExpire;
    const rotatedPassword = shouldRotate ? crypto.randomBytes(18).toString('base64url') : null;
    const rotatedHash = rotatedPassword ? await hashPassword(rotatedPassword) : null;

    const adapterResult = shouldRotate
      ? await adapter.rotatePasswordAndLogout({
          accountId: account.accountId,
          login: account.login,
          newPassword: rotatedPassword!,
          reason: 'subscription_expired',
          alsoBlock: cfg.blockOnExpire,
        })
      : await adapter.blockAccount({
          accountId: account.accountId,
          login: account.login,
          reason: 'subscription_expired',
        });

    const timestamp = new Date().toISOString();
    const syncTime = adapterResult.executed ? timestamp : account.lastIntegrationSync;

    let addonRevoked = false;
    let updatedAny = false;

    await db.transaction(async (tx) => {
      const updateSet = shouldRotate
        ? {
            status: 'expired',
            passwordHash: rotatedHash,
            integrationStatus: adapterResult.integrationStatus,
            lastIntegrationSync: syncTime,
            updatedAt: timestamp,
          }
        : {
            status: 'expired',
            integrationStatus: adapterResult.integrationStatus,
            lastIntegrationSync: syncTime,
            updatedAt: timestamp,
          };

      const updatedRows = await tx
        .update(accounts)
        .set(updateSet)
        .where(and(eq(accounts.id, account.id), eq(accounts.status, 'active')))
        .returning({ id: accounts.id });

      if (updatedRows.length === 0) {
        return;
      }
      updatedAny = true;

      if (cfg.revokeAddonOnExpire) {
        const revokedRows = await tx
          .update(addonTokens)
          .set({ isActive: false, revokedAt: timestamp })
          .where(and(eq(addonTokens.accountRefId, account.id), eq(addonTokens.isActive, true)))
          .returning({ id: addonTokens.id });

        addonRevoked = revokedRows.length > 0;
        if (addonRevoked) {
          await createAuditLog(tx, {
            eventType: 'ADDON_LINK_REVOKED',
            actor: triggerActor,
            accountRefId: account.id,
            accountLogin: account.login,
            summary: `Automatycznie unieważniono link dodatku Nuvio dla konta ${account.login} po wygaśnięciu abonamentu.`,
            details: {
              accountId: account.accountId,
              reason: 'subscription_expired',
            },
          });
        }
      }

      if (shouldRotate) {
        await createAuditLog(tx, {
          eventType: 'PASSWORD_ROTATED_ON_EXPIRE',
          actor: triggerActor,
          accountRefId: account.id,
          accountLogin: account.login,
          summary: adapterResult.executed
            ? `Automatycznie zmieniono hasło i wylogowano sesje konta ${account.login} po wygaśnięciu abonamentu.`
            : `Zrotowano lokalny skrót hasła konta ${account.login} po wygaśnięciu abonamentu. ${adapterResult.message}`,
          details: {
            accountId: account.accountId,
            reason: 'subscription_expired',
            remoteExecuted: adapterResult.executed,
            alsoBlocked: cfg.blockOnExpire,
            integrationStatus: adapterResult.integrationStatus,
          },
        });
      }

      await createSubscriptionHistory(tx, {
        accountRefId: account.id,
        accountLogin: account.login,
        accountCode: account.accountId,
        action: shouldRotate ? 'Wygasł automatycznie (rotacja hasła)' : 'Wygasł automatycznie',
        durationDays: account.durationDays,
        previousEndDate: account.endDate,
        newEndDate: account.endDate,
        performedBy: triggerActor,
      });

      await createAuditLog(tx, {
        eventType: 'AUTO_EXPIRE',
        actor: triggerActor,
        accountRefId: account.id,
        accountLogin: account.login,
        summary: `Abonament konta ${account.login} wygasł automatycznie.`,
        details: {
          accountId: account.accountId,
          previousStatus: 'active',
          newStatus: 'expired',
          endedAt: account.endDate,
          passwordRotated: shouldRotate,
          addonRevoked,
          integrationExecuted: adapterResult.executed,
          integrationStatus: adapterResult.integrationStatus,
          integrationMessage: adapterResult.message,
        },
      });

      const extras: string[] = [];
      if (shouldRotate) {
        extras.push(
          adapterResult.executed
            ? 'Hasło zostało automatycznie zrotowane, a aktywne sesje wylogowane.'
            : 'Lokalne hasło zostało zrotowane.',
        );
      }
      if (addonRevoked) {
        extras.push('Link dodatku Nuvio został unieważniony.');
      }

      await createNotification(tx, {
        type: 'expired',
        title: `Abonament wygasł: ${account.login}`,
        message: [
          adapterResult.executed
            ? `Status konta ${account.login} (${account.accountId}) został zmieniony na wygasłe, a dostęp został zablokowany przez adapter Nuvio TV.`
            : `Status konta ${account.login} (${account.accountId}) został zmieniony na wygasłe. ${adapterResult.message}`,
          ...extras,
        ].join(' '),
        accountRefId: account.id,
        accountLogin: account.login,
      });
    });

    if (updatedAny) {
      processedAccounts.push({
        id: account.id,
        login: account.login,
        accountId: account.accountId,
        integrationStatus: adapterResult.integrationStatus,
        passwordRotated: shouldRotate,
        addonRevoked,
      });
    }
  }

  return {
    expiredCount: processedAccounts.length,
    processedAccounts,
  };
}
