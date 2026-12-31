import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import {
  accounts,
  addonTokens,
  iptvChannels,
  iptvPlaylists,
  vodEpisodes,
  vodItems,
  vodLibraries,
} from '../../src/db/schema.ts';
import type { AccountRecord, AddonTokenRecord } from '../../src/db/schema.ts';
import type { NuvioTVAdapter } from '../integrations/nuvioAdapter.ts';
import { SlidingWindowRateLimiter, hashApiKey, validateExternalMediaUrl } from '../security.ts';
import { processExpiredAccounts } from '../services/expirationService.ts';
import { buildM3uExport } from '../services/iptvParser.ts';
import { getEpgScheduleMap, getRawXmltv } from '../services/epgService.ts';
import { buildAddonBaseUrl, resolveSavedAddonPublicUrl } from './addon.ts';

interface XtreamRequest extends Request {
  xtreamAccount?: AccountRecord;
  xtreamToken?: AddonTokenRecord;
  xtreamRawPassword?: string;
}

function isAccountActive(account: Pick<AccountRecord, 'status' | 'endDate'>): boolean {
  return account.status === 'active' && Date.parse(account.endDate) > Date.now();
}

function toStableNumericId(uuid: string): number {
  let h = 2166136261;
  for (let i = 0; i < uuid.length; i++) {
    h ^= uuid.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 2_000_000_000 + 1;
}

function toXtreamDateLabel(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

export function createXtreamRouter(deps: { db: AppDatabase; nuvioAdapter: NuvioTVAdapter }) {
  const { db, nuvioAdapter } = deps;
  const router = express.Router();
  const limiter = new SlidingWindowRateLimiter(120, 60_000);

  router.use((_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
    res.setHeader('Cache-Control', 'no-store');
    if (_req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  async function resolveXtreamCredentials(
    rawPassword: string,
    req: XtreamRequest,
    res: Response,
  ): Promise<boolean> {
    const clean = rawPassword.trim();
    if (!clean.startsWith('nad_') || clean.length < 24 || clean.length > 96) {
      res.status(401).json({ user_info: { auth: 0, message: 'Nieprawidłowe dane logowania Xtream Codes.' } });
      return false;
    }

    const ip =
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      'unknown';
    const rateKey = `xtream:${ip}:${clean.slice(0, 12)}`;
    const check = limiter.check(rateKey);
    if (!check.allowed) {
      res.setHeader('Retry-After', String(check.retryAfterSec));
      res.status(429).json({ user_info: { auth: 0, message: 'Zbyt wiele żądań.' } });
      return false;
    }
    limiter.recordFailure(rateKey);

    const tokenHash = hashApiKey(clean);
    const tokenRows = await db
      .select()
      .from(addonTokens)
      .where(eq(addonTokens.tokenHash, tokenHash))
      .limit(1);
    const tokenRow = tokenRows[0];
    if (!tokenRow || !tokenRow.isActive || tokenRow.revokedAt) {
      res.status(401).json({ user_info: { auth: 0, message: 'Token został unieważniony lub nie istnieje.' } });
      return false;
    }

    await processExpiredAccounts(db, nuvioAdapter, 'xtream-sync');
    const accountRows = await db
      .select()
      .from(accounts)
      .where(eq(accounts.id, tokenRow.accountRefId))
      .limit(1);
    const account = accountRows[0];
    if (!account) {
      res.status(401).json({ user_info: { auth: 0, message: 'Powiązane konto nie istnieje.' } });
      return false;
    }

    await db
      .update(addonTokens)
      .set({
        lastAccessedAt: new Date().toISOString(),
        accessCount: sql`${addonTokens.accessCount} + 1`,
      })
      .where(eq(addonTokens.id, tokenRow.id));

    req.xtreamAccount = account;
    req.xtreamToken = tokenRow;
    req.xtreamRawPassword = clean;
    return true;
  }

  async function requireXtreamQuery(req: XtreamRequest, res: Response, next: NextFunction) {
    try {
      const password = String(req.query.password || req.body?.password || '');
      const ok = await resolveXtreamCredentials(password, req, res);
      if (ok) next();
    } catch (err) {
      next(err);
    }
  }

  async function requireXtreamParams(req: XtreamRequest, res: Response, next: NextFunction) {
    try {
      const password = String(req.params.password || '');
      const ok = await resolveXtreamCredentials(password, req, res);
      if (ok) next();
    } catch (err) {
      next(err);
    }
  }

  async function getEnabledEpgUrls(): Promise<string[]> {
    const rows = await db
      .select({ epgUrl: iptvPlaylists.epgUrl })
      .from(iptvPlaylists)
      .where(eq(iptvPlaylists.isEnabled, true));
    return Array.from(new Set(rows.map((r) => (r.epgUrl || '').trim()).filter(Boolean)));
  }

  async function buildPlayerApiAuthPayload(req: XtreamRequest) {
    const account = req.xtreamAccount!;
    const active = isAccountActive(account);
    const expSec = Math.floor(Date.parse(account.endDate) / 1000);
    const createdSec = Math.floor(Date.parse(account.startDate) / 1000);
    const nowSec = Math.floor(Date.now() / 1000);
    const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
    const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
    const parsedBase = new URL(baseUrl);

    return {
      user_info: {
        username: String(req.query.username || req.body?.username || 'nuvio'),
        password: req.xtreamRawPassword || '',
        message: active ? 'Aktywna subskrypcja Nuvio IPTV' : 'Subskrypcja wygasła lub konto jest zablokowane.',
        auth: 1,
        status: active ? 'Active' : account.status === 'suspended' ? 'Disabled' : 'Expired',
        exp_date: String(expSec),
        is_trial: '0',
        active_cons: '0',
        created_at: String(createdSec),
        max_connections: '2',
        allowed_output_formats: ['m3u8', 'ts', 'mp4'],
      },
      server_info: {
        url: parsedBase.hostname,
        port: parsedBase.port || (parsedBase.protocol === 'https:' ? '443' : '80'),
        https_port: parsedBase.protocol === 'https:' ? parsedBase.port || '443' : '443',
        server_protocol: parsedBase.protocol.replace(':', ''),
        rtmp_port: '1935',
        timezone: 'Europe/Warsaw',
        timestamp_now: nowSec,
        time_now: toXtreamDateLabel(Date.now()),
        process: true,
      },
    };
  }

  async function handlePlayerApi(req: XtreamRequest, res: Response, next: NextFunction) {
    try {
      const account = req.xtreamAccount!;
      const action = String(req.query.action || req.body?.action || '').trim();
      const active = isAccountActive(account);

      if (!action) {
        res.json(await buildPlayerApiAuthPayload(req));
        return;
      }

      if (!active) {
        res.json([]);
        return;
      }

      if (action === 'get_live_categories') {
        const rows = await db
          .select({ groupTitle: iptvChannels.groupTitle })
          .from(iptvChannels)
          .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
          .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)))
          .groupBy(iptvChannels.groupTitle)
          .orderBy(asc(iptvChannels.groupTitle));

        res.json(
          rows.map((r, idx) => ({
            category_id: String(idx + 1),
            category_name: r.groupTitle || 'Ogólne',
            parent_id: 0,
          })),
        );
        return;
      }

      if (action === 'get_live_streams') {
        const catFilter = String(req.query.category_id || req.body?.category_id || '').trim();
        const catRows = await db
          .select({ groupTitle: iptvChannels.groupTitle })
          .from(iptvChannels)
          .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
          .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)))
          .groupBy(iptvChannels.groupTitle)
          .orderBy(asc(iptvChannels.groupTitle));
        const catIdByName = new Map<string, string>();
        const catNameById = new Map<string, string>();
        catRows.forEach((r, idx) => {
          const cid = String(idx + 1);
          const name = r.groupTitle || 'Ogólne';
          catIdByName.set(name, cid);
          catNameById.set(cid, name);
        });

        const conditions = [eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)];
        if (catFilter && catNameById.has(catFilter)) {
          conditions.push(eq(iptvChannels.groupTitle, catNameById.get(catFilter)!));
        }

        const rows = await db
          .select({
            id: iptvChannels.id,
            name: iptvChannels.name,
            groupTitle: iptvChannels.groupTitle,
            logoUrl: iptvChannels.logoUrl,
            tvgId: iptvChannels.tvgId,
            createdAt: iptvChannels.createdAt,
          })
          .from(iptvChannels)
          .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
          .where(and(...conditions))
          .orderBy(asc(iptvPlaylists.createdAt), asc(iptvChannels.sortOrder), asc(iptvChannels.name));

        res.json(
          rows.map((ch, idx) => ({
            num: idx + 1,
            name: ch.name,
            stream_type: 'live',
            stream_id: toStableNumericId(ch.id),
            stream_icon: ch.logoUrl || '',
            epg_channel_id: ch.tvgId || '',
            added: String(Math.floor(Date.parse(ch.createdAt) / 1000) || 0),
            category_id: catIdByName.get(ch.groupTitle || 'Ogólne') || '1',
            custom_sid: '',
            tv_archive: 0,
            direct_source: '',
            tv_archive_duration: 0,
          })),
        );
        return;
      }

      if (action === 'get_short_epg' || action === 'get_simple_data_table') {
        const streamIdRaw = Number.parseInt(String(req.query.stream_id || req.body?.stream_id || '0'), 10);
        const limitRaw = Number.parseInt(String(req.query.limit || req.body?.limit || '8'), 10);
        const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(24, limitRaw)) : 8;

        const allCh = await db
          .select({ id: iptvChannels.id, tvgId: iptvChannels.tvgId, name: iptvChannels.name })
          .from(iptvChannels)
          .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
          .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)));
        const ch = allCh.find((c) => toStableNumericId(c.id) === streamIdRaw);
        if (!ch) {
          res.json({ epg_listings: [] });
          return;
        }

        const epgUrls = await getEnabledEpgUrls();
        const epgMap = await getEpgScheduleMap(epgUrls, [ch], false);
        const sched = epgMap.get(ch.id);
        const items = [
          ...(sched?.current ? [sched.current] : []),
          ...(sched?.upcoming || []),
        ].slice(0, limit);

        res.json({
          epg_listings: items.map((p, idx) => ({
            id: String(idx + 1),
            epg_id: ch.tvgId || '',
            title: Buffer.from(p.title, 'utf8').toString('base64'),
            lang: 'pl',
            start: toXtreamDateLabel(p.startMs),
            end: toXtreamDateLabel(p.stopMs),
            description: Buffer.from(p.description || p.subtitle || '', 'utf8').toString('base64'),
            channel_id: ch.tvgId || '',
            start_timestamp: String(Math.floor(p.startMs / 1000)),
            stop_timestamp: String(Math.floor(p.stopMs / 1000)),
            now_playing: sched?.current === p ? 1 : 0,
            has_archive: 0,
          })),
        });
        return;
      }

      if (action === 'get_vod_categories') {
        const rows = await db
          .select({ groupTitle: vodItems.groupTitle })
          .from(vodItems)
          .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
          .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'movie')))
          .groupBy(vodItems.groupTitle)
          .orderBy(asc(vodItems.groupTitle));
        res.json(rows.map((r, idx) => ({ category_id: String(idx + 1), category_name: r.groupTitle || 'Inne', parent_id: 0 })));
        return;
      }

      if (action === 'get_vod_streams') {
        const catFilter = String(req.query.category_id || req.body?.category_id || '').trim();
        const catRows = await db
          .select({ groupTitle: vodItems.groupTitle })
          .from(vodItems)
          .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
          .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'movie')))
          .groupBy(vodItems.groupTitle)
          .orderBy(asc(vodItems.groupTitle));
        const catIdByName = new Map<string, string>();
        const catNameById = new Map<string, string>();
        catRows.forEach((r, idx) => {
          const cid = String(idx + 1);
          const name = r.groupTitle || 'Inne';
          catIdByName.set(name, cid);
          catNameById.set(cid, name);
        });

        const conditions = [eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'movie')];
        if (catFilter && catNameById.has(catFilter)) {
          conditions.push(eq(vodItems.groupTitle, catNameById.get(catFilter)!));
        }

        const rows = await db
          .select({
            id: vodItems.id,
            title: vodItems.title,
            groupTitle: vodItems.groupTitle,
            posterUrl: vodItems.posterUrl,
            rating: vodItems.rating,
            addedTs: vodItems.addedTs,
          })
          .from(vodItems)
          .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
          .where(and(...conditions))
          .orderBy(asc(vodItems.title));

        res.json(
          rows.map((m, idx) => ({
            num: idx + 1,
            name: m.title,
            stream_type: 'movie',
            stream_id: toStableNumericId(m.id),
            stream_icon: m.posterUrl || '',
            rating: m.rating || '0',
            rating_5based: m.rating ? Number((Number.parseFloat(m.rating) / 2).toFixed(1)) : 0,
            added: String(m.addedTs || 0),
            category_id: catIdByName.get(m.groupTitle || 'Inne') || '1',
            container_extension: 'mp4',
            direct_source: '',
          })),
        );
        return;
      }

      if (action === 'get_series_categories') {
        const rows = await db
          .select({ groupTitle: vodItems.groupTitle })
          .from(vodItems)
          .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
          .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'series')))
          .groupBy(vodItems.groupTitle)
          .orderBy(asc(vodItems.groupTitle));
        res.json(rows.map((r, idx) => ({ category_id: String(idx + 1), category_name: r.groupTitle || 'Inne', parent_id: 0 })));
        return;
      }

      if (action === 'get_series') {
        const catFilter = String(req.query.category_id || req.body?.category_id || '').trim();
        const catRows = await db
          .select({ groupTitle: vodItems.groupTitle })
          .from(vodItems)
          .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
          .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'series')))
          .groupBy(vodItems.groupTitle)
          .orderBy(asc(vodItems.groupTitle));
        const catIdByName = new Map<string, string>();
        const catNameById = new Map<string, string>();
        catRows.forEach((r, idx) => {
          const cid = String(idx + 1);
          const name = r.groupTitle || 'Inne';
          catIdByName.set(name, cid);
          catNameById.set(cid, name);
        });

        const conditions = [eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'series')];
        if (catFilter && catNameById.has(catFilter)) {
          conditions.push(eq(vodItems.groupTitle, catNameById.get(catFilter)!));
        }

        const rows = await db
          .select()
          .from(vodItems)
          .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
          .where(and(...conditions))
          .orderBy(asc(vodItems.title));

        res.json(
          rows.map(({ vod_items: s }, idx) => ({
            num: idx + 1,
            name: s.title,
            series_id: toStableNumericId(s.id),
            cover: s.posterUrl || '',
            plot: s.description || '',
            cast: s.castList || '',
            director: s.director || '',
            genre: s.genres || s.groupTitle || '',
            releaseDate: s.year || '',
            rating: s.rating || '0',
            category_id: catIdByName.get(s.groupTitle || 'Inne') || '1',
          })),
        );
        return;
      }

      if (action === 'get_series_info') {
        const seriesNumId = Number.parseInt(String(req.query.series_id || req.body?.series_id || '0'), 10);
        const allSeries = await db
          .select({ item: vodItems })
          .from(vodItems)
          .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
          .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'series')));
        const matched = allSeries.find((r) => toStableNumericId(r.item.id) === seriesNumId)?.item;
        if (!matched) {
          res.json({ seasons: [], info: {}, episodes: {} });
          return;
        }

        const eps = await db
          .select()
          .from(vodEpisodes)
          .where(eq(vodEpisodes.seriesItemId, matched.id))
          .orderBy(asc(vodEpisodes.season), asc(vodEpisodes.episode));

        const episodesBySeason: Record<string, Array<Record<string, unknown>>> = {};
        const seasonSet = new Set<number>();
        for (const ep of eps) {
          seasonSet.add(ep.season);
          const sKey = String(ep.season);
          if (!episodesBySeason[sKey]) episodesBySeason[sKey] = [];
          episodesBySeason[sKey]!.push({
            id: String(toStableNumericId(ep.id)),
            episode_num: ep.episode,
            title: ep.title,
            container_extension: 'mp4',
            info: {
              duration_secs: ep.durationSec || 0,
              movie_image: ep.thumbnailUrl || matched.posterUrl || '',
            },
            season: ep.season,
          });
        }

        res.json({
          seasons: Array.from(seasonSet)
            .sort((a, b) => a - b)
            .map((s) => ({ season_number: s, name: `Sezon ${s}` })),
          info: {
            name: matched.title,
            cover: matched.posterUrl || '',
            plot: matched.description || '',
            cast: matched.castList || '',
            director: matched.director || '',
            genre: matched.genres || matched.groupTitle || '',
            releaseDate: matched.year || '',
            rating: matched.rating || '0',
          },
          episodes: episodesBySeason,
        });
        return;
      }

      res.json([]);
    } catch (err) {
      next(err);
    }
  }

  router.get('/player_api.php', requireXtreamQuery, handlePlayerApi);
  router.post('/player_api.php', express.urlencoded({ extended: false }), requireXtreamQuery, handlePlayerApi);

  router.get('/xmltv.php', requireXtreamQuery, async (req: XtreamRequest, res, next) => {
    try {
      if (!isAccountActive(req.xtreamAccount!)) {
        res.status(403).type('text/plain; charset=utf-8').send('Abonament wygasł lub konto jest zablokowane.');
        return;
      }
      const epgUrls = await getEnabledEpgUrls();
      if (epgUrls.length === 0) {
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.send('<?xml version="1.0" encoding="UTF-8"?><tv></tv>');
        return;
      }
      const raw = await getRawXmltv(epgUrls[0]!);
      if (!raw.ok || !raw.xml) {
        res.status(502).type('text/plain; charset=utf-8').send(raw.error || 'Nie udało się pobrać pliku EPG.');
        return;
      }
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.send(raw.xml);
    } catch (err) {
      next(err);
    }
  });

  router.get('/get.php', requireXtreamQuery, async (req: XtreamRequest, res, next) => {
    try {
      if (!isAccountActive(req.xtreamAccount!)) {
        res.status(403).type('text/plain; charset=utf-8').send('#EXTM3U\n# Abonament wygasl lub konto jest zablokowane.\n');
        return;
      }

      const [rows, epgUrls, savedPublicUrl] = await Promise.all([
        db
          .select({
            name: iptvChannels.name,
            groupTitle: iptvChannels.groupTitle,
            logoUrl: iptvChannels.logoUrl,
            tvgId: iptvChannels.tvgId,
            streamUrl: iptvChannels.streamUrl,
          })
          .from(iptvChannels)
          .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
          .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)))
          .orderBy(asc(iptvPlaylists.createdAt), asc(iptvChannels.sortOrder), asc(iptvChannels.name)),
        getEnabledEpgUrls(),
        resolveSavedAddonPublicUrl(db),
      ]);

      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      const user = encodeURIComponent(String(req.query.username || 'nuvio'));
      const pass = encodeURIComponent(req.xtreamRawPassword || '');
      const xmltvUrl = epgUrls.length > 0 ? `${baseUrl}/xmltv.php?username=${user}&password=${pass}` : null;

      res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline; filename="nuvio-xtream.m3u"');
      res.send(buildM3uExport(rows, xmltvUrl));
    } catch (err) {
      next(err);
    }
  });

  router.get('/live/:username/:password/:streamFile', requireXtreamParams, async (req: XtreamRequest, res, next) => {
    try {
      if (!isAccountActive(req.xtreamAccount!)) {
        res.status(403).send('Subskrypcja wygasła lub konto jest zablokowane.');
        return;
      }
      const numId = Number.parseInt(String(req.params.streamFile || '').replace(/\.[^.]+$/, ''), 10);
      const allCh = await db
        .select({ id: iptvChannels.id, streamUrl: iptvChannels.streamUrl })
        .from(iptvChannels)
        .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
        .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)));
      const found = allCh.find((c) => toStableNumericId(c.id) === numId);
      if (!found) {
        res.status(404).send('Nie znaleziono kanału.');
        return;
      }
      const targetCheck = validateExternalMediaUrl(found.streamUrl);
      if (!targetCheck.valid || !targetCheck.url) {
        res.status(400).send('Nieprawidłowy adres strumienia.');
        return;
      }
      res.redirect(302, targetCheck.url.toString());
    } catch (err) {
      next(err);
    }
  });

  router.get('/movie/:username/:password/:streamFile', requireXtreamParams, async (req: XtreamRequest, res, next) => {
    try {
      if (!isAccountActive(req.xtreamAccount!)) {
        res.status(403).send('Subskrypcja wygasła lub konto jest zablokowane.');
        return;
      }
      const numId = Number.parseInt(String(req.params.streamFile || '').replace(/\.[^.]+$/, ''), 10);
      const allMovies = await db
        .select({ id: vodItems.id, streamUrl: vodItems.streamUrl })
        .from(vodItems)
        .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
        .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'movie')));
      const found = allMovies.find((m) => toStableNumericId(m.id) === numId);
      if (!found || !found.streamUrl) {
        res.status(404).send('Nie znaleziono filmu.');
        return;
      }
      const targetCheck = validateExternalMediaUrl(found.streamUrl);
      if (!targetCheck.valid || !targetCheck.url) {
        res.status(400).send('Nieprawidłowy adres strumienia.');
        return;
      }
      res.redirect(302, targetCheck.url.toString());
    } catch (err) {
      next(err);
    }
  });

  router.get('/series/:username/:password/:streamFile', requireXtreamParams, async (req: XtreamRequest, res, next) => {
    try {
      if (!isAccountActive(req.xtreamAccount!)) {
        res.status(403).send('Subskrypcja wygasła lub konto jest zablokowane.');
        return;
      }
      const numId = Number.parseInt(String(req.params.streamFile || '').replace(/\.[^.]+$/, ''), 10);
      const allEps = await db
        .select({ id: vodEpisodes.id, streamUrl: vodEpisodes.streamUrl })
        .from(vodEpisodes)
        .innerJoin(vodLibraries, eq(vodEpisodes.libraryId, vodLibraries.id))
        .where(eq(vodLibraries.isEnabled, true));
      const found = allEps.find((e) => toStableNumericId(e.id) === numId);
      if (!found || !found.streamUrl) {
        res.status(404).send('Nie znaleziono odcinka.');
        return;
      }
      const targetCheck = validateExternalMediaUrl(found.streamUrl);
      if (!targetCheck.valid || !targetCheck.url) {
        res.status(400).send('Nieprawidłowy adres strumienia.');
        return;
      }
      res.redirect(302, targetCheck.url.toString());
    } catch (err) {
      next(err);
    }
  });

  return router;
}
