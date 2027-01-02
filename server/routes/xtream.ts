import { Readable } from 'node:stream';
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
import {
  fetchJellyfinServerPreview,
  loadJellyfinServers,
  resolveJellyfinPlayback,
  type JellyfinMediaEntry,
  type StoredJellyfinServer,
} from '../services/jellyfinService.ts';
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

const RECENT_CATEGORY_ID = '999999';
const RECENT_CATEGORY_NAME = 'Ostatnio dodane';
const RECENT_LIMIT = 40;

function matchesXtreamId(numId: number, baseKey: string): boolean {
  return toStableNumericId(baseKey) === numId || toStableNumericId(`rec:${baseKey}`) === numId;
}

function toAddedTs(rawAdded: number | undefined | null, createdAt?: string | null): number {
  if (typeof rawAdded === 'number' && Number.isFinite(rawAdded) && rawAdded > 0) {
    return Math.floor(rawAdded);
  }
  if (createdAt) {
    const ms = Date.parse(createdAt);
    if (Number.isFinite(ms) && ms > 0) return Math.floor(ms / 1000);
  }
  return 0;
}

interface JellyfinGroupedSeries {
  seriesKey: string;
  seriesNumId: number;
  serverId: string;
  seriesId: string;
  seriesHasImage: boolean;
  posterUrl: string;
  addedTs: number;
  name: string;
  groupTitle: string;
  year: string;
  overview: string;
  episodes: JellyfinMediaEntry[];
}

function buildCategoryMaps(names: string[]) {
  const unique = Array.from(new Set(names.map((n) => (n || '').trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b, 'pl', { numeric: true }),
  );
  const idByName = new Map<string, string>();
  const nameById = new Map<string, string>();
  const list = unique.map((name, idx) => {
    const cid = String(idx + 1);
    idByName.set(name, cid);
    nameById.set(cid, name);
    return { category_id: cid, category_name: name, parent_id: 0 };
  });
  return { list, idByName, nameById };
}

function buildJellyfinPosterUrl(baseUrl: string, token: string, entry: JellyfinMediaEntry | null): string {
  if (!entry) return '';
  if (entry.hasImage) {
    return `${baseUrl}/addon/${encodeURIComponent(token)}/jellyfin/img/${encodeURIComponent(entry.serverId)}/${encodeURIComponent(entry.id)}`;
  }
  return entry.posterUrl || '';
}

function buildJellyfinSeriesCoverUrl(baseUrl: string, token: string, g: JellyfinGroupedSeries): string {
  // Always prefer the real Series primary image from Jellyfin (never a random episode still)
  if (g.seriesId && g.seriesHasImage) {
    return `${baseUrl}/addon/${encodeURIComponent(token)}/jellyfin/img/${encodeURIComponent(g.serverId)}/${encodeURIComponent(g.seriesId)}`;
  }
  // Fall back only to a strictly title-matched TMDB/Cinemeta series poster
  return g.posterUrl || '';
}

function groupJellyfinSeries(entries: JellyfinMediaEntry[]): JellyfinGroupedSeries[] {
  const map = new Map<string, JellyfinGroupedSeries>();
  for (const e of entries) {
    if (e.kind !== 'series') continue;
    const baseName = (e.seriesName || e.title).trim();
    if (!baseName) continue;
    const seriesKey = `${e.serverId}::${baseName.toLowerCase()}`;
    const entryTs = e.addedTs || 0;
    let group = map.get(seriesKey);
    if (!group) {
      group = {
        seriesKey,
        seriesNumId: toStableNumericId(`jfs:${seriesKey}`),
        serverId: e.serverId,
        seriesId: e.seriesId || '',
        seriesHasImage: Boolean(e.seriesId && e.seriesHasImage),
        posterUrl: e.posterUrl || '',
        addedTs: entryTs,
        name: baseName,
        groupTitle: e.groupTitle || 'Seriale',
        year: e.year || '',
        overview: e.overview || '',
        episodes: [],
      };
      map.set(seriesKey, group);
    } else {
      if (!group.year && e.year) group.year = e.year;
      if (!group.overview && e.overview) group.overview = e.overview;
      if (!group.seriesId && e.seriesId) group.seriesId = e.seriesId;
      if (!group.seriesHasImage && e.seriesId && e.seriesHasImage) {
        group.seriesId = e.seriesId;
        group.seriesHasImage = true;
      }
      if (!group.posterUrl && e.posterUrl) group.posterUrl = e.posterUrl;
      if (entryTs > group.addedTs) group.addedTs = entryTs;
    }
    group.episodes.push(e);
  }
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'pl', { numeric: true }));
}

async function loadJellyfinCatalog(db: AppDatabase): Promise<{
  serversById: Map<string, StoredJellyfinServer>;
  entries: JellyfinMediaEntry[];
}> {
  const serversById = new Map<string, StoredJellyfinServer>();
  try {
    const allServers = await loadJellyfinServers(db);
    const enabled = allServers.filter(
      (s) => s.isEnabled && (Boolean(s.accessTokenEnc) || (Boolean(s.username) && Boolean(s.passwordEnc))),
    );
    if (enabled.length === 0) return { serversById, entries: [] };
    for (const s of enabled) serversById.set(s.id, s);

    const batches = await Promise.all(
      enabled.map((srv) => fetchJellyfinServerPreview(srv, false).catch(() => null)),
    );
    const entries: JellyfinMediaEntry[] = [];
    for (const b of batches) {
      if (b?.ok) entries.push(...b.entries);
    }
    return { serversById, entries };
  } catch {
    return { serversById, entries: [] };
  }
}

async function sendJellyfinPlayback(
  server: StoredJellyfinServer,
  itemId: string,
  req: Request,
  res: Response,
): Promise<void> {
  const resolved = await resolveJellyfinPlayback(server, itemId);
  if (!resolved.ok) {
    res.status(resolved.status).send(resolved.error);
    return;
  }
  if (resolved.kind === 'redirect') {
    res.redirect(302, resolved.url);
    return;
  }
  const upstreamHeaders: Record<string, string> = { ...resolved.headers };
  if (typeof req.headers.range === 'string') {
    upstreamHeaders.Range = req.headers.range;
  }
  const upstream = await fetch(resolved.url, {
    method: 'GET',
    headers: upstreamHeaders,
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000),
  });
  if (!upstream.ok && upstream.status !== 206) {
    res.status(upstream.status === 404 ? 404 : 502).end();
    return;
  }
  res.status(upstream.status);
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const val = upstream.headers.get(h);
    if (val) res.setHeader(h, val);
  }
  if (!upstream.body) {
    res.end();
    return;
  }
  const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
  res.on('close', () => {
    nodeStream.destroy();
  });
  nodeStream.pipe(res);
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
        const [rows, jf] = await Promise.all([
          db
            .select({ groupTitle: iptvChannels.groupTitle })
            .from(iptvChannels)
            .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
            .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)))
            .groupBy(iptvChannels.groupTitle)
            .orderBy(asc(iptvChannels.groupTitle)),
          loadJellyfinCatalog(db),
        ]);
        const jfLiveGroups = jf.entries
          .filter((e) => e.kind === 'live')
          .map((e) => e.groupTitle || `${e.serverName} · TV`);
        const cats = buildCategoryMaps([
          ...rows.map((r) => r.groupTitle || 'Ogólne'),
          ...jfLiveGroups,
        ]);
        res.json(cats.list);
        return;
      }

      if (action === 'get_live_streams') {
        const catFilter = String(req.query.category_id || req.body?.category_id || '').trim();
        const [rows, jf, savedPublicUrl] = await Promise.all([
          db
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
            .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)))
            .orderBy(asc(iptvPlaylists.createdAt), asc(iptvChannels.sortOrder), asc(iptvChannels.name)),
          loadJellyfinCatalog(db),
          resolveSavedAddonPublicUrl(db),
        ]);
        const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
        const token = req.xtreamRawPassword || '';
        const jfLive = jf.entries.filter((e) => e.kind === 'live');
        const cats = buildCategoryMaps([
          ...rows.map((r) => r.groupTitle || 'Ogólne'),
          ...jfLive.map((e) => e.groupTitle || `${e.serverName} · TV`),
        ]);
        const wantedCat = catFilter ? cats.nameById.get(catFilter) : undefined;

        const out: Array<Record<string, unknown>> = [];
        let num = 1;
        for (const ch of rows) {
          const grp = ch.groupTitle || 'Ogólne';
          if (wantedCat && grp !== wantedCat) continue;
          out.push({
            num: num++,
            name: ch.name,
            stream_type: 'live',
            stream_id: toStableNumericId(ch.id),
            stream_icon: ch.logoUrl || '',
            epg_channel_id: ch.tvgId || '',
            added: String(Math.floor(Date.parse(ch.createdAt) / 1000) || 0),
            category_id: cats.idByName.get(grp) || '1',
            custom_sid: '',
            tv_archive: 0,
            direct_source: '',
            tv_archive_duration: 0,
          });
        }
        for (const e of jfLive) {
          const grp = e.groupTitle || `${e.serverName} · TV`;
          if (wantedCat && grp !== wantedCat) continue;
          out.push({
            num: num++,
            name: e.title,
            stream_type: 'live',
            stream_id: toStableNumericId(`jf:${e.serverId}:${e.id}`),
            stream_icon: buildJellyfinPosterUrl(baseUrl, token, e),
            epg_channel_id: '',
            added: '0',
            category_id: cats.idByName.get(grp) || '1',
            custom_sid: '',
            tv_archive: 0,
            direct_source: '',
            tv_archive_duration: 0,
          });
        }
        res.json(out);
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
        const [rows, jf] = await Promise.all([
          db
            .select({ groupTitle: vodItems.groupTitle })
            .from(vodItems)
            .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
            .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'movie')))
            .groupBy(vodItems.groupTitle)
            .orderBy(asc(vodItems.groupTitle)),
          loadJellyfinCatalog(db),
        ]);
        const jfMovieGroups = jf.entries
          .filter((e) => e.kind === 'movie')
          .map((e) => e.groupTitle || 'Filmy');
        const cats = buildCategoryMaps([
          ...rows.map((r) => r.groupTitle || 'Inne'),
          ...jfMovieGroups,
        ]);
        const list =
          cats.list.length > 0
            ? [{ category_id: RECENT_CATEGORY_ID, category_name: RECENT_CATEGORY_NAME, parent_id: 0 }, ...cats.list]
            : [];
        res.json(list);
        return;
      }

      if (action === 'get_vod_streams') {
        const catFilter = String(req.query.category_id || req.body?.category_id || '').trim();
        const [rows, jf, savedPublicUrl] = await Promise.all([
          db
            .select({
              id: vodItems.id,
              title: vodItems.title,
              groupTitle: vodItems.groupTitle,
              posterUrl: vodItems.posterUrl,
              year: vodItems.year,
              rating: vodItems.rating,
              addedTs: vodItems.addedTs,
              createdAt: vodItems.createdAt,
            })
            .from(vodItems)
            .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
            .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'movie')))
            .orderBy(asc(vodItems.title)),
          loadJellyfinCatalog(db),
          resolveSavedAddonPublicUrl(db),
        ]);
        const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
        const token = req.xtreamRawPassword || '';
        const jfMovies = jf.entries.filter((e) => e.kind === 'movie');
        const cats = buildCategoryMaps([
          ...rows.map((r) => r.groupTitle || 'Inne'),
          ...jfMovies.map((e) => e.groupTitle || 'Filmy'),
        ]);
        const wantedCat = catFilter && catFilter !== RECENT_CATEGORY_ID ? cats.nameById.get(catFilter) : undefined;

        type MovieEntry = {
          baseKey: string;
          name: string;
          streamIcon: string;
          rating: string;
          rating5: number;
          addedTs: number;
          year: number;
          categoryId: string;
          group: string;
        };
        const allMovies: MovieEntry[] = [];
        for (const m of rows) {
          const grp = m.groupTitle || 'Inne';
          allMovies.push({
            baseKey: m.id,
            name: m.title,
            streamIcon: m.posterUrl || '',
            rating: m.rating || '0',
            rating5: m.rating ? Number((Number.parseFloat(m.rating) / 2).toFixed(1)) : 0,
            addedTs: toAddedTs(m.addedTs, m.createdAt),
            year: Number.parseInt((m.year || '').slice(0, 4), 10) || 0,
            categoryId: cats.idByName.get(grp) || '1',
            group: grp,
          });
        }
        for (const e of jfMovies) {
          const grp = e.groupTitle || 'Filmy';
          allMovies.push({
            baseKey: `jf:${e.serverId}:${e.id}`,
            name: e.title,
            streamIcon: buildJellyfinPosterUrl(baseUrl, token, e),
            rating: '0',
            rating5: 0,
            addedTs: toAddedTs(e.addedTs, null),
            year: Number.parseInt((e.year || '').slice(0, 4), 10) || 0,
            categoryId: cats.idByName.get(grp) || '1',
            group: grp,
          });
        }

        const recentMovies = [...allMovies]
          .sort((a, b) => {
            if (b.addedTs !== a.addedTs) return b.addedTs - a.addedTs;
            if (b.year !== a.year) return b.year - a.year;
            return a.name.localeCompare(b.name, 'pl', { numeric: true });
          })
          .slice(0, RECENT_LIMIT);

        const out: Array<Record<string, unknown>> = [];
        let num = 1;
        if (catFilter === RECENT_CATEGORY_ID) {
          for (const m of recentMovies) {
            out.push({
              num: num++,
              name: m.name,
              stream_type: 'movie',
              stream_id: toStableNumericId(m.baseKey),
              stream_icon: m.streamIcon,
              rating: m.rating,
              rating_5based: m.rating5,
              added: String(m.addedTs || 0),
              category_id: RECENT_CATEGORY_ID,
              container_extension: 'mp4',
              direct_source: '',
            });
          }
          res.json(out);
          return;
        }

        if (!catFilter) {
          for (const m of recentMovies) {
            out.push({
              num: num++,
              name: m.name,
              stream_type: 'movie',
              stream_id: toStableNumericId(`rec:${m.baseKey}`),
              stream_icon: m.streamIcon,
              rating: m.rating,
              rating_5based: m.rating5,
              added: String(m.addedTs || 0),
              category_id: RECENT_CATEGORY_ID,
              container_extension: 'mp4',
              direct_source: '',
            });
          }
        }

        for (const m of allMovies) {
          if (wantedCat && m.group !== wantedCat) continue;
          out.push({
            num: num++,
            name: m.name,
            stream_type: 'movie',
            stream_id: toStableNumericId(m.baseKey),
            stream_icon: m.streamIcon,
            rating: m.rating,
            rating_5based: m.rating5,
            added: String(m.addedTs || 0),
            category_id: m.categoryId,
            container_extension: 'mp4',
            direct_source: '',
          });
        }
        res.json(out);
        return;
      }

      if (action === 'get_vod_info') {
        const vodNumId = Number.parseInt(String(req.query.vod_id || req.body?.vod_id || '0'), 10);
        const [rows, jf, savedPublicUrl] = await Promise.all([
          db
            .select()
            .from(vodItems)
            .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
            .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'movie'))),
          loadJellyfinCatalog(db),
          resolveSavedAddonPublicUrl(db),
        ]);
        const matchedDb = rows.find((r) => matchesXtreamId(vodNumId, r.vod_items.id))?.vod_items;
        if (matchedDb) {
          res.json({
            info: {
              movie_image: matchedDb.posterUrl || '',
              cover_big: matchedDb.posterUrl || '',
              tmdb_id: matchedDb.tmdbId || '',
              name: matchedDb.title,
              o_name: matchedDb.title,
              plot: matchedDb.description || '',
              description: matchedDb.description || '',
              cast: matchedDb.castList || '',
              director: matchedDb.director || '',
              genre: matchedDb.genres || matchedDb.groupTitle || '',
              releasedate: matchedDb.year || '',
              release_date: matchedDb.year || '',
              rating: matchedDb.rating || '0',
              duration_secs: matchedDb.durationSec || 0,
            },
            movie_data: {
              stream_id: vodNumId,
              name: matchedDb.title,
              added: String(toAddedTs(matchedDb.addedTs, matchedDb.createdAt)),
              category_id: '1',
              container_extension: 'mp4',
              custom_sid: '',
              direct_source: '',
            },
          });
          return;
        }
        const matchedJf = jf.entries.find(
          (e) => e.kind === 'movie' && matchesXtreamId(vodNumId, `jf:${e.serverId}:${e.id}`),
        );
        if (matchedJf) {
          const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
          const poster = buildJellyfinPosterUrl(baseUrl, req.xtreamRawPassword || '', matchedJf);
          res.json({
            info: {
              movie_image: poster,
              cover_big: poster,
              tmdb_id: '',
              name: matchedJf.title,
              o_name: matchedJf.title,
              plot: matchedJf.overview || '',
              description: matchedJf.overview || '',
              cast: '',
              director: '',
              genre: matchedJf.groupTitle || 'Filmy',
              releasedate: matchedJf.year || '',
              release_date: matchedJf.year || '',
              rating: '0',
              duration_secs: 0,
            },
            movie_data: {
              stream_id: vodNumId,
              name: matchedJf.title,
              added: String(toAddedTs(matchedJf.addedTs, null)),
              category_id: '1',
              container_extension: 'mp4',
              custom_sid: '',
              direct_source: '',
            },
          });
          return;
        }
        res.json({ info: {}, movie_data: {} });
        return;
      }

      if (action === 'get_series_categories') {
        const [rows, jf] = await Promise.all([
          db
            .select({ groupTitle: vodItems.groupTitle })
            .from(vodItems)
            .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
            .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'series')))
            .groupBy(vodItems.groupTitle)
            .orderBy(asc(vodItems.groupTitle)),
          loadJellyfinCatalog(db),
        ]);
        const jfSeriesGroups = groupJellyfinSeries(jf.entries).map((g) => g.groupTitle || 'Seriale');
        const cats = buildCategoryMaps([
          ...rows.map((r) => r.groupTitle || 'Inne'),
          ...jfSeriesGroups,
        ]);
        const list =
          cats.list.length > 0
            ? [{ category_id: RECENT_CATEGORY_ID, category_name: RECENT_CATEGORY_NAME, parent_id: 0 }, ...cats.list]
            : [];
        res.json(list);
        return;
      }

      if (action === 'get_series') {
        const catFilter = String(req.query.category_id || req.body?.category_id || '').trim();
        const [rows, jf, savedPublicUrl] = await Promise.all([
          db
            .select()
            .from(vodItems)
            .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
            .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'series')))
            .orderBy(asc(vodItems.title)),
          loadJellyfinCatalog(db),
          resolveSavedAddonPublicUrl(db),
        ]);
        const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
        const token = req.xtreamRawPassword || '';
        const jfShows = groupJellyfinSeries(jf.entries);
        const cats = buildCategoryMaps([
          ...rows.map(({ vod_items: s }) => s.groupTitle || 'Inne'),
          ...jfShows.map((g) => g.groupTitle || 'Seriale'),
        ]);
        const wantedCat = catFilter && catFilter !== RECENT_CATEGORY_ID ? cats.nameById.get(catFilter) : undefined;

        type SeriesEntry = {
          baseKey: string;
          name: string;
          cover: string;
          plot: string;
          cast: string;
          director: string;
          genre: string;
          releaseDate: string;
          year: number;
          rating: string;
          addedTs: number;
          categoryId: string;
          group: string;
        };
        const allShows: SeriesEntry[] = [];
        for (const { vod_items: s } of rows) {
          const grp = s.groupTitle || 'Inne';
          allShows.push({
            baseKey: s.id,
            name: s.title,
            cover: s.posterUrl || '',
            plot: s.description || '',
            cast: s.castList || '',
            director: s.director || '',
            genre: s.genres || grp,
            releaseDate: s.year || '',
            year: Number.parseInt((s.year || '').slice(0, 4), 10) || 0,
            rating: s.rating || '0',
            addedTs: toAddedTs(s.addedTs, s.createdAt),
            categoryId: cats.idByName.get(grp) || '1',
            group: grp,
          });
        }
        for (const g of jfShows) {
          const grp = g.groupTitle || 'Seriale';
          allShows.push({
            baseKey: `jfs:${g.seriesKey}`,
            name: g.name,
            cover: buildJellyfinSeriesCoverUrl(baseUrl, token, g),
            plot: g.overview || '',
            cast: '',
            director: '',
            genre: grp,
            releaseDate: g.year || '',
            year: Number.parseInt((g.year || '').slice(0, 4), 10) || 0,
            rating: '0',
            addedTs: toAddedTs(g.addedTs, null),
            categoryId: cats.idByName.get(grp) || '1',
            group: grp,
          });
        }

        const recentShows = [...allShows]
          .sort((a, b) => {
            if (b.addedTs !== a.addedTs) return b.addedTs - a.addedTs;
            if (b.year !== a.year) return b.year - a.year;
            return a.name.localeCompare(b.name, 'pl', { numeric: true });
          })
          .slice(0, RECENT_LIMIT);

        const out: Array<Record<string, unknown>> = [];
        let num = 1;
        if (catFilter === RECENT_CATEGORY_ID) {
          for (const g of recentShows) {
            out.push({
              num: num++,
              name: g.name,
              series_id: toStableNumericId(g.baseKey),
              cover: g.cover,
              plot: g.plot,
              cast: g.cast,
              director: g.director,
              genre: g.genre,
              releaseDate: g.releaseDate,
              last_modified: String(g.addedTs || 0),
              rating: g.rating,
              category_id: RECENT_CATEGORY_ID,
            });
          }
          res.json(out);
          return;
        }

        if (!catFilter) {
          for (const g of recentShows) {
            out.push({
              num: num++,
              name: g.name,
              series_id: toStableNumericId(`rec:${g.baseKey}`),
              cover: g.cover,
              plot: g.plot,
              cast: g.cast,
              director: g.director,
              genre: g.genre,
              releaseDate: g.releaseDate,
              last_modified: String(g.addedTs || 0),
              rating: g.rating,
              category_id: RECENT_CATEGORY_ID,
            });
          }
        }

        for (const g of allShows) {
          if (wantedCat && g.group !== wantedCat) continue;
          out.push({
            num: num++,
            name: g.name,
            series_id: toStableNumericId(g.baseKey),
            cover: g.cover,
            plot: g.plot,
            cast: g.cast,
            director: g.director,
            genre: g.genre,
            releaseDate: g.releaseDate,
            last_modified: String(g.addedTs || 0),
            rating: g.rating,
            category_id: g.categoryId,
          });
        }
        res.json(out);
        return;
      }

      if (action === 'get_series_info') {
        const seriesNumId = Number.parseInt(String(req.query.series_id || req.body?.series_id || '0'), 10);
        const [allSeries, jf, savedPublicUrl] = await Promise.all([
          db
            .select({ item: vodItems })
            .from(vodItems)
            .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
            .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true), eq(vodItems.type, 'series'))),
          loadJellyfinCatalog(db),
          resolveSavedAddonPublicUrl(db),
        ]);
        const matched = allSeries.find((r) => matchesXtreamId(seriesNumId, r.item.id))?.item;
        if (matched) {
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

        const matchedJf = groupJellyfinSeries(jf.entries).find((g) =>
          matchesXtreamId(seriesNumId, `jfs:${g.seriesKey}`),
        );
        if (matchedJf) {
          const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
          const token = req.xtreamRawPassword || '';
          const cover = buildJellyfinSeriesCoverUrl(baseUrl, token, matchedJf);
          const episodesBySeason: Record<string, Array<Record<string, unknown>>> = {};
          const seasonSet = new Set<number>();
          const sortedEps = [...matchedJf.episodes].sort((a, b) => {
            const sa = a.seasonNumber ?? 1;
            const sb = b.seasonNumber ?? 1;
            if (sa !== sb) return sa - sb;
            const ea = a.episodeNumber ?? 0;
            const eb = b.episodeNumber ?? 0;
            if (ea !== eb) return ea - eb;
            return a.title.localeCompare(b.title, 'pl', { numeric: true });
          });
          sortedEps.forEach((ep, idx) => {
            const sNum = ep.seasonNumber ?? 1;
            const eNum = ep.episodeNumber ?? idx + 1;
            seasonSet.add(sNum);
            const sKey = String(sNum);
            if (!episodesBySeason[sKey]) episodesBySeason[sKey] = [];
            episodesBySeason[sKey]!.push({
              id: String(toStableNumericId(`jf:${ep.serverId}:${ep.id}`)),
              episode_num: eNum,
              title: ep.title,
              container_extension: 'mp4',
              info: {
                duration_secs: 0,
                plot: ep.overview || matchedJf.overview || '',
                movie_image: ep.hasImage ? buildJellyfinPosterUrl(baseUrl, token, ep) : cover,
              },
              season: sNum,
            });
          });
          res.json({
            seasons: Array.from(seasonSet)
              .sort((a, b) => a - b)
              .map((s) => ({ season_number: s, name: `Sezon ${s}` })),
            info: {
              name: matchedJf.name,
              cover,
              plot: matchedJf.overview || '',
              cast: '',
              director: '',
              genre: matchedJf.groupTitle || 'Seriale',
              releaseDate: matchedJf.year || '',
              rating: '0',
            },
            episodes: episodesBySeason,
          });
          return;
        }

        res.json({ seasons: [], info: {}, episodes: {} });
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
      if (found) {
        const targetCheck = validateExternalMediaUrl(found.streamUrl);
        if (!targetCheck.valid || !targetCheck.url) {
          res.status(400).send('Nieprawidłowy adres strumienia.');
          return;
        }
        res.redirect(302, targetCheck.url.toString());
        return;
      }
      const jf = await loadJellyfinCatalog(db);
      const jfHit = jf.entries.find(
        (e) => e.kind === 'live' && toStableNumericId(`jf:${e.serverId}:${e.id}`) === numId,
      );
      const jfSrv = jfHit ? jf.serversById.get(jfHit.serverId) : undefined;
      if (jfHit && jfSrv) {
        await sendJellyfinPlayback(jfSrv, jfHit.id, req, res);
        return;
      }
      res.status(404).send('Nie znaleziono kanału.');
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
      const found = allMovies.find((m) => matchesXtreamId(numId, m.id));
      if (found && found.streamUrl) {
        const targetCheck = validateExternalMediaUrl(found.streamUrl);
        if (!targetCheck.valid || !targetCheck.url) {
          res.status(400).send('Nieprawidłowy adres strumienia.');
          return;
        }
        res.redirect(302, targetCheck.url.toString());
        return;
      }
      const jf = await loadJellyfinCatalog(db);
      const jfHit = jf.entries.find(
        (e) => e.kind === 'movie' && matchesXtreamId(numId, `jf:${e.serverId}:${e.id}`),
      );
      const jfSrv = jfHit ? jf.serversById.get(jfHit.serverId) : undefined;
      if (jfHit && jfSrv) {
        await sendJellyfinPlayback(jfSrv, jfHit.id, req, res);
        return;
      }
      res.status(404).send('Nie znaleziono filmu.');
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
      if (found && found.streamUrl) {
        const targetCheck = validateExternalMediaUrl(found.streamUrl);
        if (!targetCheck.valid || !targetCheck.url) {
          res.status(400).send('Nieprawidłowy adres strumienia.');
          return;
        }
        res.redirect(302, targetCheck.url.toString());
        return;
      }
      const jf = await loadJellyfinCatalog(db);
      const jfHit = jf.entries.find(
        (e) => e.kind === 'series' && toStableNumericId(`jf:${e.serverId}:${e.id}`) === numId,
      );
      const jfSrv = jfHit ? jf.serversById.get(jfHit.serverId) : undefined;
      if (jfHit && jfSrv) {
        await sendJellyfinPlayback(jfSrv, jfHit.id, req, res);
        return;
      }
      res.status(404).send('Nie znaleziono odcinka.');
    } catch (err) {
      next(err);
    }
  });

  return router;
}
