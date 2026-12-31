import crypto from 'node:crypto';
import express from 'express';
import { asc, desc, eq, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import {
  accountLimits,
  accounts,
  alertSettings,
  appSettings,
  channelGroupPrefs,
  iptvChannels,
  iptvFavorites,
  iptvPlaylists,
  proxiedAddons,
  tmdbCustomLists,
  vodItems,
  vodLibraries,
} from '../../src/db/schema.ts';
import { requireAdmin, type AuthRequest } from '../../src/middleware/auth.ts';
import {
  dispatchAlert,
  getAlertChannelsStatus,
  getOrCreateAlertSettings,
  runAlertSweep,
} from '../services/alertsService.ts';
import {
  isOpenSubtitlesConfigured,
  searchPolishSubtitles,
} from '../services/subtitlesService.ts';
import {
  fetchTraktList,
  getTraktStatus,
  isTraktConfigured,
} from '../services/traktService.ts';
import { fetchTmdbMeta, isTmdbConfigured } from '../services/tmdbService.ts';
import { getUsageSummary } from '../services/usageService.ts';
import {
  addDebridlinkMagnet,
  deleteDebridlinkTorrent,
  getDebridlinkAccountStatus,
  getDebridlinkLibrary,
  isDebridlinkConfigured,
} from '../services/debridlinkService.ts';
import {
  buildAddonBaseUrl,
  buildDebridlinkManifest,
  buildSubtitlesManifest,
  buildTraktManifest,
  resolveSavedAddonPublicUrl,
} from './addon.ts';
import { redactUrlPassword, redactXtreamPathPassword } from '../services/xtreamClient.ts';

function redactBackupUrl(raw: string | null | undefined): string | null {
  if (!raw) return raw ?? null;
  const q = redactUrlPassword(raw) ?? raw;
  return redactXtreamPathPassword(q) ?? q;
}

interface ExtrasRouterDeps {
  db: AppDatabase;
  getActor: (req: AuthRequest) => string;
}

const VALID_SCOPES = new Set(['iptv', 'vod_movie', 'vod_series']);

export function createExtrasRouter({ db, getActor }: ExtrasRouterDeps) {
  const router = express.Router();

  // =========================================================
  // 1. Alerts (Telegram / Discord / Email)
  // =========================================================
  router.get('/alerts/settings', requireAdmin, async (_req: AuthRequest, res, next) => {
    try {
      const settings = await getOrCreateAlertSettings(db);
      let lastSentSummary: unknown = null;
      try {
        lastSentSummary = JSON.parse(settings.lastSentSummaryJson || '{}');
      } catch {
        lastSentSummary = null;
      }
      res.json({
        settings: {
          daysBeforeExpiry: settings.daysBeforeExpiry,
          notifyTelegram: settings.notifyTelegram,
          notifyDiscord: settings.notifyDiscord,
          notifyEmail: settings.notifyEmail,
          alertOnEpgError: settings.alertOnEpgError,
          alertOnTorboxExpiry: settings.alertOnTorboxExpiry,
          updatedAt: settings.updatedAt,
          lastSentSummary,
        },
        channels: getAlertChannelsStatus(),
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.put('/alerts/settings', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      await getOrCreateAlertSettings(db);
      const rawDays = Number(req.body?.daysBeforeExpiry);
      const daysBeforeExpiry = Number.isFinite(rawDays)
        ? Math.min(30, Math.max(1, Math.round(rawDays)))
        : 3;
      const nowIso = new Date().toISOString();

      const [updated] = await db
        .update(alertSettings)
        .set({
          daysBeforeExpiry,
          notifyTelegram: Boolean(req.body?.notifyTelegram),
          notifyDiscord: Boolean(req.body?.notifyDiscord),
          notifyEmail: Boolean(req.body?.notifyEmail),
          alertOnEpgError: req.body?.alertOnEpgError !== false,
          alertOnTorboxExpiry: req.body?.alertOnTorboxExpiry !== false,
          updatedAt: nowIso,
        })
        .where(eq(alertSettings.id, 'default'))
        .returning();

      res.json({
        settings: updated,
        channels: getAlertChannelsStatus(),
        serverTime: nowIso,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/alerts/test', requireAdmin, async (_req: AuthRequest, res, next) => {
    try {
      const channels = getAlertChannelsStatus();
      if (!channels.telegramConfigured && !channels.discordConfigured && !channels.emailConfigured) {
        res.status(400).json({
          error:
            'Żaden kanał alertów nie jest jeszcze skonfigurowany na serwerze (Telegram, Discord lub e-mail Resend).',
        });
        return;
      }
      const result = await dispatchAlert(
        db,
        'Test alertów z panelu Nuvio',
        'To jest wiadomość testowa potwierdzająca poprawne działanie powiadomień.',
        { forceAllConfigured: true },
      );
      res.json({ ...result, serverTime: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/alerts/run-sweep', requireAdmin, async (_req: AuthRequest, res, next) => {
    try {
      const result = await runAlertSweep(db);
      res.json({ ...result, serverTime: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================
  // 2. Usage Stats & Per-Account Device Limits
  // =========================================================
  router.get('/usage/summary', requireAdmin, async (_req: AuthRequest, res, next) => {
    try {
      const [summary, accRows] = await Promise.all([
        getUsageSummary(db),
        db
          .select({
            id: accounts.id,
            login: accounts.login,
            accountId: accounts.accountId,
            status: accounts.status,
          })
          .from(accounts)
          .orderBy(asc(accounts.login)),
      ]);

      const accountRows = accRows.map((a) => ({
        ...a,
        activeDevices: summary.activeDevicesByAccount[a.id] || 0,
        maxDevices: summary.limitsByAccount[a.id] || 0,
      }));

      const accountMap = new Map(accRows.map((a) => [a.id, a.login]));

      res.json({
        accounts: accountRows,
        requestsByAddon: summary.requestsByAddon,
        recentSessions: summary.recentSessions.map((s) => ({
          id: s.id,
          accountLogin: accountMap.get(s.accountRefId) || s.accountRefId,
          tokenPrefix: s.tokenPrefix,
          addonKind: s.addonKind,
          userAgentShort: s.userAgentShort,
          requestCount: s.requestCount,
          lastSeenAt: s.lastSeenAt,
        })),
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.put('/usage/limits/:accountId', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      const accountRefId = String(req.params.accountId || '').trim();
      const [exists] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.id, accountRefId))
        .limit(1);
      if (!exists) {
        res.status(404).json({ error: 'Nie znaleziono konta.' });
        return;
      }

      const rawMax = Number(req.body?.maxDevices);
      const maxDevices = Number.isFinite(rawMax) ? Math.min(50, Math.max(0, Math.round(rawMax))) : 0;
      const nowIso = new Date().toISOString();

      await db
        .insert(accountLimits)
        .values({ accountRefId, maxDevices, updatedAt: nowIso })
        .onConflictDoUpdate({
          target: accountLimits.accountRefId,
          set: { maxDevices, updatedAt: nowIso },
        });

      res.json({ ok: true, accountRefId, maxDevices, serverTime: nowIso });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================
  // 3. IPTV / VOD Group Preferences & Favorites
  // =========================================================
  router.get('/groups/:scope', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      const scope = String(req.params.scope || '');
      if (!VALID_SCOPES.has(scope)) {
        res.status(400).json({ error: 'Nieprawidłowy zakres kategorii.' });
        return;
      }

      let detected: Array<{ groupName: string; count: number }> = [];
      if (scope === 'iptv') {
        const rows = await db
          .select({
            groupName: iptvChannels.groupTitle,
            count: sql<number>`count(*)::int`,
          })
          .from(iptvChannels)
          .groupBy(iptvChannels.groupTitle);
        detected = rows.map((r) => ({ groupName: r.groupName, count: Number(r.count || 0) }));
      } else {
        const vodType = scope === 'vod_movie' ? 'movie' : 'series';
        const rows = await db
          .select({
            groupName: vodItems.groupTitle,
            count: sql<number>`count(*)::int`,
          })
          .from(vodItems)
          .where(eq(vodItems.type, vodType))
          .groupBy(vodItems.groupTitle);
        detected = rows.map((r) => ({ groupName: r.groupName, count: Number(r.count || 0) }));
      }

      const prefs = await db
        .select()
        .from(channelGroupPrefs)
        .where(eq(channelGroupPrefs.scope, scope));
      const prefMap = new Map(prefs.map((p) => [p.groupName, p]));

      const merged = detected
        .filter((d) => Boolean(d.groupName))
        .map((d) => {
          const pref = prefMap.get(d.groupName);
          return {
            groupName: d.groupName,
            count: d.count,
            isHidden: pref?.isHidden ?? false,
            sortOrder: pref?.sortOrder ?? 9999,
          };
        })
        .sort((a, b) => a.sortOrder - b.sortOrder || a.groupName.localeCompare(b.groupName, 'pl'));

      res.json({ scope, groups: merged, serverTime: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  router.put('/groups/:scope', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      const scope = String(req.params.scope || '');
      if (!VALID_SCOPES.has(scope)) {
        res.status(400).json({ error: 'Nieprawidłowy zakres kategorii.' });
        return;
      }

      const rawGroups = Array.isArray(req.body?.groups) ? req.body.groups : [];
      const nowIso = new Date().toISOString();

      await db.delete(channelGroupPrefs).where(eq(channelGroupPrefs.scope, scope));
      type GroupPrefInsert = {
        id: string;
        scope: string;
        groupName: string;
        isHidden: boolean;
        sortOrder: number;
        updatedAt: string;
      };
      const toInsert: GroupPrefInsert[] = [];
      rawGroups.slice(0, 300).forEach((entry: unknown, idx: number) => {
        const obj = entry as { groupName?: unknown; isHidden?: unknown };
        const groupName = typeof obj?.groupName === 'string' ? obj.groupName.trim().slice(0, 120) : '';
        if (!groupName) return;
        toInsert.push({
          id: `${scope}:${crypto.createHash('sha256').update(groupName).digest('hex').slice(0, 20)}`,
          scope,
          groupName,
          isHidden: Boolean(obj.isHidden),
          sortOrder: idx,
          updatedAt: nowIso,
        });
      });

      if (toInsert.length > 0) {
        await db.insert(channelGroupPrefs).values(toInsert).onConflictDoNothing();
      }

      res.json({ ok: true, savedCount: toInsert.length, serverTime: nowIso });
    } catch (err) {
      next(err);
    }
  });

  router.get('/iptv/favorites', requireAdmin, async (_req: AuthRequest, res, next) => {
    try {
      const rows = await db
        .select({
          channelId: iptvChannels.id,
          name: iptvChannels.name,
          groupTitle: iptvChannels.groupTitle,
          logoUrl: iptvChannels.logoUrl,
          sortOrder: iptvFavorites.sortOrder,
        })
        .from(iptvFavorites)
        .innerJoin(iptvChannels, eq(iptvFavorites.channelId, iptvChannels.id))
        .orderBy(asc(iptvFavorites.sortOrder), asc(iptvChannels.name));

      res.json({ favorites: rows, serverTime: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/iptv/favorites/:channelId/toggle', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      const channelId = String(req.params.channelId || '').trim();
      const [existing] = await db
        .select({ channelId: iptvFavorites.channelId })
        .from(iptvFavorites)
        .where(eq(iptvFavorites.channelId, channelId))
        .limit(1);

      if (existing) {
        await db.delete(iptvFavorites).where(eq(iptvFavorites.channelId, channelId));
        res.json({ ok: true, isFavorite: false });
        return;
      }

      const [ch] = await db
        .select({ id: iptvChannels.id })
        .from(iptvChannels)
        .where(eq(iptvChannels.id, channelId))
        .limit(1);
      if (!ch) {
        res.status(404).json({ error: 'Nie znaleziono kanału.' });
        return;
      }

      const [agg] = await db.select({ cnt: sql<number>`count(*)::int` }).from(iptvFavorites);
      await db.insert(iptvFavorites).values({
        channelId,
        sortOrder: Number(agg?.cnt || 0),
        createdAt: new Date().toISOString(),
      });
      res.json({ ok: true, isFavorite: true });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================
  // 4. Configuration Backup Export / Import
  // =========================================================
  router.get('/backup/export', requireAdmin, async (_req: AuthRequest, res, next) => {
    try {
      const [
        settingsRows,
        proxyRows,
        playlistRows,
        vodLibRows,
        tmdbListRows,
        groupPrefRows,
        favoriteRows,
        alertRows,
        limitRows,
        accountRows,
      ] = await Promise.all([
        db.select().from(appSettings),
        db.select().from(proxiedAddons).orderBy(asc(proxiedAddons.createdAt)),
        db.select().from(iptvPlaylists).orderBy(asc(iptvPlaylists.createdAt)),
        db.select().from(vodLibraries).orderBy(asc(vodLibraries.createdAt)),
        db.select().from(tmdbCustomLists).orderBy(asc(tmdbCustomLists.sortOrder)),
        db.select().from(channelGroupPrefs).orderBy(asc(channelGroupPrefs.sortOrder)),
        db.select().from(iptvFavorites).orderBy(asc(iptvFavorites.sortOrder)),
        db.select().from(alertSettings),
        db.select().from(accountLimits),
        // Export account metadata only (never password hashes or raw tokens)
        db
          .select({
            login: accounts.login,
            accountId: accounts.accountId,
            startDate: accounts.startDate,
            endDate: accounts.endDate,
            durationDays: accounts.durationDays,
            status: accounts.status,
            notes: accounts.notes,
          })
          .from(accounts)
          .orderBy(asc(accounts.login)),
      ]);

      const payload = {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        appSettings: (() => {
          const def = settingsRows.find((r) => r.id === 'default');
          return def ? { addonPublicUrl: def.addonPublicUrl } : null;
        })(),
        accounts: accountRows,
        proxiedAddons: proxyRows.map((p) => ({
          name: p.name,
          upstreamManifestUrl: p.upstreamManifestUrl,
          isEnabled: p.isEnabled,
        })),
        iptvPlaylists: playlistRows.map((p) => ({
          name: p.name,
          sourceType: p.sourceType,
          sourceUrl: redactBackupUrl(p.sourceUrl),
          epgUrl: redactBackupUrl(p.epgUrl),
          isEnabled: p.isEnabled,
        })),
        vodLibraries: vodLibRows.map((l) => ({
          name: l.name,
          sourceType: l.sourceType,
          sourceUrl: redactBackupUrl(l.sourceUrl),
          isEnabled: l.isEnabled,
        })),
        tmdbCustomLists: tmdbListRows.map((l) => ({
          name: l.name,
          description: l.description,
          tmdbListId: l.tmdbListId,
          contentType: l.contentType,
          isEnabled: l.isEnabled,
          sortOrder: l.sortOrder,
        })),
        channelGroupPrefs: groupPrefRows.map((g) => ({
          scope: g.scope,
          groupName: g.groupName,
          isHidden: g.isHidden,
          sortOrder: g.sortOrder,
        })),
        iptvFavorites: favoriteRows.map((f) => ({ channelId: f.channelId, sortOrder: f.sortOrder })),
        alertSettings: alertRows[0]
          ? {
              daysBeforeExpiry: alertRows[0].daysBeforeExpiry,
              notifyTelegram: alertRows[0].notifyTelegram,
              notifyDiscord: alertRows[0].notifyDiscord,
              notifyEmail: alertRows[0].notifyEmail,
              alertOnEpgError: alertRows[0].alertOnEpgError,
              alertOnTorboxExpiry: alertRows[0].alertOnTorboxExpiry,
            }
          : null,
        accountLimits: limitRows.map((l) => ({
          accountRefId: l.accountRefId,
          maxDevices: l.maxDevices,
        })),
      };

      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="nuvio-backup-${stamp}.json"`);
      res.send(JSON.stringify(payload, null, 2));
    } catch (err) {
      next(err);
    }
  });

  router.post('/backup/import', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      const data = req.body as Record<string, unknown> | null;
      if (!data || typeof data !== 'object' || Number(data.schemaVersion) !== 1) {
        res.status(400).json({ error: 'Nieprawidłowy format pliku kopii zapasowej.' });
        return;
      }

      const actor = getActor(req);
      const nowIso = new Date().toISOString();
      const restored = { tmdbLists: 0, groupPrefs: 0, alerts: false };

      if (Array.isArray(data.tmdbCustomLists)) {
        const existingLists = await db.select({ tmdbListId: tmdbCustomLists.tmdbListId }).from(tmdbCustomLists);
        const existingIds = new Set(existingLists.map((r) => r.tmdbListId));
        for (const raw of data.tmdbCustomLists.slice(0, 50)) {
          const item = raw as Record<string, unknown>;
          const listId = typeof item.tmdbListId === 'string' ? item.tmdbListId.trim() : '';
          const name = typeof item.name === 'string' ? item.name.trim().slice(0, 120) : '';
          if (!/^\d{1,12}$/.test(listId) || !name || existingIds.has(listId)) continue;
          const contentType =
            item.contentType === 'movie' || item.contentType === 'series' ? item.contentType : 'both';
          await db.insert(tmdbCustomLists).values({
            id: crypto.randomUUID(),
            name,
            description: typeof item.description === 'string' ? item.description.slice(0, 500) : '',
            tmdbListId: listId,
            contentType,
            isEnabled: item.isEnabled !== false,
            sortOrder: Number.isFinite(Number(item.sortOrder)) ? Number(item.sortOrder) : 0,
            itemCount: 0,
            createdBy: actor,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          existingIds.add(listId);
          restored.tmdbLists += 1;
        }
      }

      if (Array.isArray(data.channelGroupPrefs)) {
        for (const raw of data.channelGroupPrefs.slice(0, 300)) {
          const item = raw as Record<string, unknown>;
          const scope = typeof item.scope === 'string' ? item.scope : '';
          const groupName = typeof item.groupName === 'string' ? item.groupName.trim().slice(0, 120) : '';
          if (!VALID_SCOPES.has(scope) || !groupName) continue;
          const id = `${scope}:${crypto.createHash('sha256').update(groupName).digest('hex').slice(0, 20)}`;
          await db
            .insert(channelGroupPrefs)
            .values({
              id,
              scope,
              groupName,
              isHidden: Boolean(item.isHidden),
              sortOrder: Number.isFinite(Number(item.sortOrder)) ? Number(item.sortOrder) : 0,
              updatedAt: nowIso,
            })
            .onConflictDoUpdate({
              target: channelGroupPrefs.id,
              set: {
                isHidden: Boolean(item.isHidden),
                sortOrder: Number.isFinite(Number(item.sortOrder)) ? Number(item.sortOrder) : 0,
                updatedAt: nowIso,
              },
            });
          restored.groupPrefs += 1;
        }
      }

      if (data.alertSettings && typeof data.alertSettings === 'object') {
        const a = data.alertSettings as Record<string, unknown>;
        await getOrCreateAlertSettings(db);
        const days = Math.min(30, Math.max(1, Math.round(Number(a.daysBeforeExpiry) || 3)));
        await db
          .update(alertSettings)
          .set({
            daysBeforeExpiry: days,
            notifyTelegram: Boolean(a.notifyTelegram),
            notifyDiscord: Boolean(a.notifyDiscord),
            notifyEmail: Boolean(a.notifyEmail),
            alertOnEpgError: a.alertOnEpgError !== false,
            alertOnTorboxExpiry: a.alertOnTorboxExpiry !== false,
            updatedAt: nowIso,
          })
          .where(eq(alertSettings.id, 'default'));
        restored.alerts = true;
      }

      res.json({ ok: true, restored, serverTime: nowIso });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================
  // 5. Polish Subtitles (OpenSubtitles)
  // =========================================================
  router.get('/subtitles/status', requireAdmin, async (_req: AuthRequest, res) => {
    res.json({
      configured: isOpenSubtitlesConfigured(),
      tmdbConfigured: isTmdbConfigured(),
      message: isOpenSubtitlesConfigured()
        ? 'Połączenie z OpenSubtitles (napisy PL) jest skonfigurowane.'
        : 'Ustaw zmienną środowiskową OPENSUBTITLES_API_KEY po stronie serwera.',
      serverTime: new Date().toISOString(),
    });
  });

  router.get('/subtitles/search', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      if (!isOpenSubtitlesConfigured()) {
        res.json({ configured: false, items: [], serverTime: new Date().toISOString() });
        return;
      }
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
      const season = req.query.season ? Number(req.query.season) || null : null;
      const episode = req.query.episode ? Number(req.query.episode) || null : null;
      const isImdb = /^tt\d{5,12}$/i.test(q);
      const items = await searchPolishSubtitles({
        imdbId: isImdb ? q : undefined,
        query: isImdb ? undefined : q,
        season,
        episode,
      });
      res.json({ configured: true, items, serverTime: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  router.get('/subtitles/preview', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.json({
        configured: isOpenSubtitlesConfigured(),
        manifest: buildSubtitlesManifest(null, baseUrl, 'preview'),
      });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================
  // 6. Trakt Sync (Watchlist & History)
  // =========================================================
  router.get('/trakt/status', requireAdmin, async (_req: AuthRequest, res, next) => {
    try {
      const status = await getTraktStatus();
      res.json({ ...status, serverTime: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  router.get('/trakt/lists', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      if (!isTraktConfigured()) {
        res.json({ configured: false, watchlist: [], history: [], serverTime: new Date().toISOString() });
        return;
      }
      const refresh = req.query.refresh === 'true';
      const [watchlist, history] = await Promise.all([
        fetchTraktList('watchlist', undefined, refresh).catch(() => []),
        fetchTraktList('history', undefined, refresh).catch(() => []),
      ]);
      // Ensure helper import stays warm for poster fallback
      void fetchTmdbMeta;
      res.json({ configured: true, watchlist, history, serverTime: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  router.get('/trakt/preview', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.json({
        configured: isTraktConfigured(),
        manifest: buildTraktManifest(null, baseUrl, 'preview'),
      });
    } catch (err) {
      next(err);
    }
  });

  // =========================================================
  // 7. Debrid-Link (PL) Cloud / Seedbox
  // =========================================================
  router.get('/debridlink/status', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      const refresh = req.query.refresh === 'true';
      const status = await getDebridlinkAccountStatus(refresh);
      res.json({ ...status, serverTime: new Date().toISOString() });
    } catch (err) {
      next(err);
    }
  });

  router.get('/debridlink/library', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      if (!isDebridlinkConfigured()) {
        res.json({ configured: false, items: [], total: 0, plCount: 0, serverTime: new Date().toISOString() });
        return;
      }
      const refresh = req.query.refresh === 'true';
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const plOnly = req.query.plOnly === 'true';
      const all = await getDebridlinkLibrary(refresh);
      let items = all;
      if (plOnly) items = items.filter((i) => i.polishTag !== 'none');
      if (search) {
        items = items.filter(
          (i) => i.name.toLowerCase().includes(search) || i.videoFiles.some((vf) => vf.shortName.toLowerCase().includes(search)),
        );
      }
      res.json({
        configured: true,
        items,
        total: all.length,
        plCount: all.filter((i) => i.polishTag !== 'none').length,
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/debridlink/torrents', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      if (!isDebridlinkConfigured()) {
        res.status(400).json({ error: 'Najpierw ustaw zmienną DEBRIDLINK_API_KEY na serwerze.' });
        return;
      }
      const magnet = typeof req.body?.magnet === 'string' ? req.body.magnet.trim() : '';
      const result = await addDebridlinkMagnet(magnet);
      res.status(201).json({ ...result, serverTime: new Date().toISOString() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Nie udało się dodać linku magnet.' });
      void next;
    }
  });

  router.delete('/debridlink/torrents/:id', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      if (!isDebridlinkConfigured()) {
        res.status(400).json({ error: 'Najpierw ustaw zmienną DEBRIDLINK_API_KEY na serwerze.' });
        return;
      }
      await deleteDebridlinkTorrent(String(req.params.id || ''));
      res.json({ ok: true, serverTime: new Date().toISOString() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Nie udało się usunąć torrenta.' });
      void next;
    }
  });

  router.get('/debridlink/preview', requireAdmin, async (req: AuthRequest, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.json({
        configured: isDebridlinkConfigured(),
        manifest: buildDebridlinkManifest(null, baseUrl, 'preview'),
        effectiveBaseUrl: baseUrl,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
