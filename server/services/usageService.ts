import crypto from 'node:crypto';
import type { Request } from 'express';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import { accountDeviceSessions, accountLimits } from '../../src/db/schema.ts';

export type AddonKind =
  | 'account'
  | 'iptv'
  | 'vod'
  | 'tmdb'
  | 'torbox'
  | 'subtitles'
  | 'trakt'
  | 'xtream'
  | 'webdav';

const ACTIVE_WINDOW_MS = 30 * 60 * 1000;

const FALLBACK_FP_KEY = crypto.randomBytes(32);

function getFingerprintKey(): string | Buffer {
  const seed =
    process.env.SESSION_SECRET?.trim() ||
    process.env.WEBDAV_SECRET?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    '';
  if (!seed) return FALLBACK_FP_KEY;
  return crypto.createHash('sha256').update(`nuvio-fp:${seed}`).digest();
}

function extractDeviceFingerprint(req: Request): { deviceHash: string; userAgentShort: string } {
  const xff = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : '';
  const ip = (xff.split(',')[0] || req.socket.remoteAddress || 'unknown').trim();
  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].trim() : 'Nuvio';
  const deviceHash = crypto.createHmac('sha256', getFingerprintKey()).update(`${ip}|${ua}`).digest('hex').slice(0, 24);
  const userAgentShort = ua.replace(/[^\w\s./()-]/g, '').slice(0, 60) || 'Nuvio';
  return { deviceHash, userAgentShort };
}

export async function recordAddonUsageAndCheckLimit(
  db: AppDatabase,
  accountRefId: string,
  tokenPrefix: string,
  addonKind: AddonKind,
  req: Request,
): Promise<{ allowed: boolean; activeDevices: number; maxDevices: number }> {
  const { deviceHash, userAgentShort } = extractDeviceFingerprint(req);
  const nowIso = new Date().toISOString();
  const cutoffIso = new Date(Date.now() - ACTIVE_WINDOW_MS).toISOString();
  const sessionId = `${accountRefId}:${deviceHash}:${addonKind}`;

  try {
    const [limitRow, activeRows, existing] = await Promise.all([
      db
        .select({ maxDevices: accountLimits.maxDevices })
        .from(accountLimits)
        .where(eq(accountLimits.accountRefId, accountRefId))
        .limit(1),
      db
        .select({ deviceHash: accountDeviceSessions.deviceHash })
        .from(accountDeviceSessions)
        .where(
          and(
            eq(accountDeviceSessions.accountRefId, accountRefId),
            gt(accountDeviceSessions.lastSeenAt, cutoffIso),
          ),
        ),
      db
        .select({ id: accountDeviceSessions.id })
        .from(accountDeviceSessions)
        .where(eq(accountDeviceSessions.id, sessionId))
        .limit(1),
    ]);

    const maxDevices = Number(limitRow[0]?.maxDevices || 0);
    const activeHashes = new Set(activeRows.map((r) => r.deviceHash));
    const isAlreadyActive = activeHashes.has(deviceHash);

    if (maxDevices > 0 && !isAlreadyActive && activeHashes.size >= maxDevices) {
      return { allowed: false, activeDevices: activeHashes.size, maxDevices };
    }

    if (existing[0]) {
      await db
        .update(accountDeviceSessions)
        .set({
          tokenPrefix,
          userAgentShort,
          lastSeenAt: nowIso,
          requestCount: sql`${accountDeviceSessions.requestCount} + 1`,
        })
        .where(eq(accountDeviceSessions.id, sessionId));
    } else {
      await db
        .insert(accountDeviceSessions)
        .values({
          id: sessionId,
          accountRefId,
          tokenPrefix,
          deviceHash,
          addonKind,
          userAgentShort,
          requestCount: 1,
          firstSeenAt: nowIso,
          lastSeenAt: nowIso,
        })
        .onConflictDoNothing();
    }

    return {
      allowed: true,
      activeDevices: isAlreadyActive ? activeHashes.size : activeHashes.size + 1,
      maxDevices,
    };
  } catch {
    return { allowed: true, activeDevices: 0, maxDevices: 0 };
  }
}

export async function getUsageSummary(db: AppDatabase) {
  const cutoff30m = new Date(Date.now() - ACTIVE_WINDOW_MS).toISOString();
  const cutoff24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const [sessions, limits] = await Promise.all([
    db
      .select()
      .from(accountDeviceSessions)
      .orderBy(desc(accountDeviceSessions.lastSeenAt))
      .limit(200),
    db.select().from(accountLimits),
  ]);

  const activeDevicesByAccount = new Map<string, Set<string>>();
  const requestsByAddon = new Map<string, number>();

  for (const s of sessions) {
    if (s.lastSeenAt > cutoff30m) {
      const set = activeDevicesByAccount.get(s.accountRefId) || new Set<string>();
      set.add(s.deviceHash);
      activeDevicesByAccount.set(s.accountRefId, set);
    }
    if (s.lastSeenAt > cutoff24h) {
      requestsByAddon.set(s.addonKind, (requestsByAddon.get(s.addonKind) || 0) + s.requestCount);
    }
  }

  return {
    recentSessions: sessions.slice(0, 50),
    limitsByAccount: Object.fromEntries(limits.map((l) => [l.accountRefId, l.maxDevices])),
    activeDevicesByAccount: Object.fromEntries(
      Array.from(activeDevicesByAccount.entries()).map(([k, v]) => [k, v.size]),
    ),
    requestsByAddon: Array.from(requestsByAddon.entries()).map(([addonKind, count]) => ({
      addonKind,
      count,
    })),
  };
}
