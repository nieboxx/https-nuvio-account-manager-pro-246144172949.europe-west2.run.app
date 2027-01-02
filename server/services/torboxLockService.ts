import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import { appSettings } from '../../src/db/schema.ts';

const TORBOX_LOCK_ROW_ID = 'torbox_m3u_lock';

export interface TorboxListLockStored {
  isLocked: boolean;
  expiresAt: string | null;
  reason: string;
  updatedAt: string;
  updatedBy: string;
}

export interface TorboxListLockStatus extends TorboxListLockStored {
  effectivelyLocked: boolean;
  lockReason: 'manual' | 'expired' | null;
  remainingMs: number | null;
  message: string;
}

const DEFAULT_LOCK: TorboxListLockStored = {
  isLocked: false,
  expiresAt: null,
  reason: '',
  updatedAt: '',
  updatedBy: '',
};

export async function loadTorboxListLock(db: AppDatabase): Promise<TorboxListLockStored> {
  try {
    const rows = await db
      .select()
      .from(appSettings)
      .where(eq(appSettings.id, TORBOX_LOCK_ROW_ID))
      .limit(1);
    const row = rows[0];
    if (!row || !row.addonPublicUrl) return { ...DEFAULT_LOCK };
    const parsed = JSON.parse(row.addonPublicUrl) as Partial<TorboxListLockStored>;
    return {
      isLocked: Boolean(parsed.isLocked),
      expiresAt:
        typeof parsed.expiresAt === 'string' && Number.isFinite(Date.parse(parsed.expiresAt))
          ? parsed.expiresAt
          : null,
      reason: typeof parsed.reason === 'string' ? parsed.reason.slice(0, 200) : '',
      updatedAt: row.updatedAt || '',
      updatedBy: row.updatedBy || '',
    };
  } catch {
    return { ...DEFAULT_LOCK };
  }
}

export async function saveTorboxListLock(
  db: AppDatabase,
  next: { isLocked: boolean; expiresAt: string | null; reason?: string },
  actor: string,
): Promise<TorboxListLockStatus> {
  const nowIso = new Date().toISOString();
  const payload = JSON.stringify({
    isLocked: Boolean(next.isLocked),
    expiresAt: next.expiresAt,
    reason: (next.reason || '').trim().slice(0, 200),
  });

  await db
    .insert(appSettings)
    .values({
      id: TORBOX_LOCK_ROW_ID,
      addonPublicUrl: payload,
      updatedBy: actor,
      updatedAt: nowIso,
    })
    .onConflictDoUpdate({
      target: appSettings.id,
      set: {
        addonPublicUrl: payload,
        updatedBy: actor,
        updatedAt: nowIso,
      },
    });

  return computeTorboxListLockStatus({
    isLocked: Boolean(next.isLocked),
    expiresAt: next.expiresAt,
    reason: (next.reason || '').trim().slice(0, 200),
    updatedAt: nowIso,
    updatedBy: actor,
  });
}

export function computeTorboxListLockStatus(
  stored: TorboxListLockStored,
  nowMs = Date.now(),
): TorboxListLockStatus {
  if (stored.isLocked) {
    return {
      ...stored,
      effectivelyLocked: true,
      lockReason: 'manual',
      remainingMs: 0,
      message: stored.reason
        ? `Lista TorBox M3U jest zablokowana (${stored.reason}).`
        : 'Lista TorBox M3U została ręcznie zablokowana przez administratora.',
    };
  }

  if (stored.expiresAt) {
    const expMs = Date.parse(stored.expiresAt);
    if (Number.isFinite(expMs)) {
      const remainingMs = expMs - nowMs;
      if (remainingMs <= 0) {
        return {
          ...stored,
          effectivelyLocked: true,
          lockReason: 'expired',
          remainingMs: 0,
          message: 'Czas dostępu do listy TorBox M3U minął — lista została automatycznie zablokowana.',
        };
      }
      return {
        ...stored,
        effectivelyLocked: false,
        lockReason: null,
        remainingMs,
        message: 'Lista TorBox M3U jest aktywna do wygaśnięcia ustawionego czasu.',
      };
    }
  }

  return {
    ...stored,
    effectivelyLocked: false,
    lockReason: null,
    remainingMs: null,
    message: 'Lista TorBox M3U jest aktywna bez ograniczenia czasowego.',
  };
}
