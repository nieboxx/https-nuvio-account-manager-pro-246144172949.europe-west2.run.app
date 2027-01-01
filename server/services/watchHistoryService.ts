import crypto from 'node:crypto';
import type { Request } from 'express';
import { and, desc, eq, gt, inArray, lt } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import { accountWatchHistory } from '../../src/db/schema.ts';

export const WATCH_HISTORY_RETENTION_DAYS = 30;
export const WATCH_HISTORY_MAX_PER_ACCOUNT = 50;
const DEDUP_WINDOW_MS = 2 * 60 * 1000;
const TITLE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

interface TitleCacheEntry {
  title: string;
  expiresAt: number;
}

const titleCache = new Map<string, TitleCacheEntry>();

function pruneTitleCache() {
  if (titleCache.size < 500) return;
  const now = Date.now();
  for (const [k, v] of titleCache.entries()) {
    if (v.expiresAt <= now) titleCache.delete(k);
  }
}

export function extractShortDeviceLabel(req: Request): string {
  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].trim() : '';
  const safe = ua.replace(/[^\w\s./()-]/g, '').slice(0, 60).trim();
  return safe || 'Nuvio';
}

export function extractSanitizedClientIp(req: Request): string {
  const xff = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : '';
  const raw = (xff.split(',')[0] || req.socket.remoteAddress || '').trim();
  const normalized = raw.replace(/^::ffff:/i, '');
  return normalized.replace(/[^0-9a-fA-F.:]/g, '').slice(0, 64);
}

export function parseMediaIdentifier(
  rawType: string,
  rawId: string,
): {
  mediaType: 'movie' | 'series' | 'other';
  baseId: string;
  season: number | null;
  episode: number | null;
} {
  const mediaType: 'movie' | 'series' | 'other' =
    rawType === 'movie' || rawType === 'series' ? rawType : 'other';
  const cleanId = rawId.trim();

  if (cleanId.startsWith('nwd:')) {
    return { mediaType: 'other', baseId: cleanId, season: null, episode: null };
  }

  // Matches IMDb "tt1234567:1:2" or TMDB "tmdb:12345:1:2"
  const imdbMatch = /^(tt\d{5,12})(?::(\d{1,3}):(\d{1,4}))?$/i.exec(cleanId);
  if (imdbMatch) {
    return {
      mediaType: imdbMatch[2] ? 'series' : mediaType,
      baseId: imdbMatch[1].toLowerCase(),
      season: imdbMatch[2] ? Number(imdbMatch[2]) : null,
      episode: imdbMatch[3] ? Number(imdbMatch[3]) : null,
    };
  }

  const tmdbMatch = /^(tmdb:\d{1,10})(?::(\d{1,3}):(\d{1,4}))?$/i.exec(cleanId);
  if (tmdbMatch) {
    return {
      mediaType: tmdbMatch[2] ? 'series' : mediaType,
      baseId: tmdbMatch[1].toLowerCase(),
      season: tmdbMatch[2] ? Number(tmdbMatch[2]) : null,
      episode: tmdbMatch[3] ? Number(tmdbMatch[3]) : null,
    };
  }

  return { mediaType, baseId: cleanId.slice(0, 120), season: null, episode: null };
}

export async function recordAccountWatchEvent(
  db: AppDatabase,
  params: {
    accountRefId: string;
    rawType: string;
    contentId: string;
    sourceKind: 'aio' | 'webdav';
    req: Request;
    explicitTitle?: string;
    resolveTitle?: (type: string, baseId: string) => Promise<string | null>;
  },
): Promise<void> {
  const { accountRefId, rawType, contentId, sourceKind, req, explicitTitle, resolveTitle } = params;
  const trimmedId = contentId.trim().slice(0, 500);
  if (!trimmedId || trimmedId.startsWith('nmp:')) return;

  try {
    const parsed = parseMediaIdentifier(rawType, trimmedId);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const dedupCutoffIso = new Date(nowMs - DEDUP_WINDOW_MS).toISOString();
    const deviceLabel = extractShortDeviceLabel(req);
    const clientIp = extractSanitizedClientIp(req);

    // Skip rapid duplicate stream/play requests for the exact same title on the same account
    const recentDup = await db
      .select({ id: accountWatchHistory.id })
      .from(accountWatchHistory)
      .where(
        and(
          eq(accountWatchHistory.accountRefId, accountRefId),
          eq(accountWatchHistory.contentId, trimmedId),
          gt(accountWatchHistory.watchedAt, dedupCutoffIso),
        ),
      )
      .limit(1);

    if (recentDup[0]) return;

    let resolvedTitle = (explicitTitle || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (!resolvedTitle) {
      const cacheKey = `${parsed.mediaType}:${parsed.baseId}`;
      const cached = titleCache.get(cacheKey);
      if (cached && cached.expiresAt > nowMs) {
        resolvedTitle = cached.title;
      } else if (resolveTitle && (parsed.baseId.startsWith('tt') || parsed.baseId.startsWith('tmdb:'))) {
        const fetched = await resolveTitle(parsed.mediaType, parsed.baseId).catch(() => null);
        const cleanFetched = (fetched || '').replace(/\s+/g, ' ').trim().slice(0, 180);
        if (cleanFetched) {
          resolvedTitle = cleanFetched;
          pruneTitleCache();
          titleCache.set(cacheKey, {
            title: cleanFetched,
            expiresAt: nowMs + TITLE_CACHE_TTL_MS,
          });
        }
      }
    }

    if (!resolvedTitle) {
      resolvedTitle = parsed.baseId.startsWith('nwd:') ? 'Plik WebDAV' : parsed.baseId;
    }

    await db.insert(accountWatchHistory).values({
      id: crypto.randomUUID(),
      accountRefId,
      mediaType: parsed.mediaType,
      contentId: trimmedId,
      title: resolvedTitle,
      season: parsed.season,
      episode: parsed.episode,
      sourceKind,
      deviceLabel,
      clientIp,
      watchedAt: nowIso,
    });

    // Enforce retention policy (30 days globally + max 50 rows per account)
    const retentionCutoffIso = new Date(
      nowMs - WATCH_HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000,
    ).toISOString();

    await db
      .delete(accountWatchHistory)
      .where(lt(accountWatchHistory.watchedAt, retentionCutoffIso));

    const overflowRows = await db
      .select({ id: accountWatchHistory.id })
      .from(accountWatchHistory)
      .where(eq(accountWatchHistory.accountRefId, accountRefId))
      .orderBy(desc(accountWatchHistory.watchedAt))
      .offset(WATCH_HISTORY_MAX_PER_ACCOUNT)
      .limit(100);

    if (overflowRows.length > 0) {
      await db
        .delete(accountWatchHistory)
        .where(inArray(accountWatchHistory.id, overflowRows.map((r) => r.id)));
    }
  } catch {
    // Non-blocking: never break streaming/addon responses if watch history fails
  }
}

export async function getAccountWatchHistory(
  db: AppDatabase,
  accountRefId: string,
  limit = 30,
) {
  const safeLimit = Math.min(Math.max(1, limit), WATCH_HISTORY_MAX_PER_ACCOUNT);
  const rows = await db
    .select()
    .from(accountWatchHistory)
    .where(eq(accountWatchHistory.accountRefId, accountRefId))
    .orderBy(desc(accountWatchHistory.watchedAt))
    .limit(safeLimit);

  return rows.map((row) => ({
    id: row.id,
    accountRefId: row.accountRefId,
    mediaType: row.mediaType as 'movie' | 'series' | 'other',
    contentId: row.contentId,
    title: row.title,
    season: row.season,
    episode: row.episode,
    sourceKind: row.sourceKind as 'aio' | 'webdav',
    deviceLabel: row.deviceLabel,
    clientIp: row.clientIp || '',
    watchedAt: row.watchedAt,
  }));
}

export async function clearAccountWatchHistory(
  db: AppDatabase,
  accountRefId: string,
): Promise<number> {
  const deleted = await db
    .delete(accountWatchHistory)
    .where(eq(accountWatchHistory.accountRefId, accountRefId))
    .returning({ id: accountWatchHistory.id });
  return deleted.length;
}
