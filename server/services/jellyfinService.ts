import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import { appSettings } from '../../src/db/schema.ts';
import { validateExternalMediaUrl } from '../security.ts';
import { findTmdbMatchForRelease } from './tmdbService.ts';

export const JELLYFIN_SETTINGS_ID = 'jellyfin_servers';
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 60;
const REQUEST_TIMEOUT_MS = 12_000;

export interface StoredJellyfinServer {
  id: string;
  name: string;
  baseUrl: string;
  username: string;
  passwordEnc: string;
  accessTokenEnc: string;
  userId: string;
  serverName: string;
  serverVersion: string;
  productName: string;
  includeLiveTv: boolean;
  includeMovies: boolean;
  includeSeries: boolean;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PublicJellyfinServer {
  id: string;
  name: string;
  baseUrl: string;
  host: string;
  username: string;
  hasPassword: boolean;
  hasAccessToken: boolean;
  hasAuth: boolean;
  userId: string;
  serverName: string;
  serverVersion: string;
  productName: string;
  includeLiveTv: boolean;
  includeMovies: boolean;
  includeSeries: boolean;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export type JellyfinEntryKind = 'live' | 'movie' | 'series';

export interface JellyfinMediaEntry {
  id: string;
  serverId: string;
  serverName: string;
  kind: JellyfinEntryKind;
  title: string;
  groupTitle: string;
  channelNumber: string;
  hasImage: boolean;
  year: string;
  overview: string;
  seriesName: string;
  seriesId?: string;
  seriesHasImage?: boolean;
  posterUrl?: string;
  addedTs?: number;
  seasonNumber: number | null;
  episodeNumber: number | null;
}

export interface JellyfinViewInfo {
  id: string;
  name: string;
  collectionType: string;
}

export interface JellyfinPublicProbeResult {
  ok: boolean;
  serverName?: string;
  serverVersion?: string;
  productName?: string;
  serverId?: string;
  configSignIn?: boolean;
  latencyMs: number;
  error?: string;
}

export interface JellyfinServerPreviewResult {
  ok: boolean;
  entries: JellyfinMediaEntry[];
  views: JellyfinViewInfo[];
  counts: { live: number; movie: number; series: number; total: number };
  diagnostics?: {
    discoveredSeriesCount: number;
    episodeLookupAttempts: number;
    episodeLookupErrors: number;
    includeLiveTv: boolean;
    includeMovies: boolean;
    includeSeries: boolean;
    viewsSummary: string[];
    note: string | null;
  };
  latencyMs: number;
  error?: string;
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const fallbackRandomKey = crypto.randomBytes(32);
const previewCache = new Map<string, CacheEntry<JellyfinServerPreviewResult>>();
const sessionCache = new Map<string, CacheEntry<{ userId: string; accessToken: string }>>();

function getEncryptionKey(): Buffer {
  const seed =
    process.env.JELLYFIN_SECRET?.trim() ||
    process.env.WEBDAV_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    process.env.ADMIN_PASSWORD?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    '';
  if (!seed) return fallbackRandomKey;
  return crypto.createHash('sha256').update(`nuvio-jellyfin:${seed}`).digest();
}

export function encryptJellyfinSecret(plain: string): string {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptJellyfinSecret(encoded: string): string {
  if (!encoded || !encoded.startsWith('v1:')) return '';
  const parts = encoded.split(':');
  if (parts.length !== 4) return '';
  try {
    const iv = Buffer.from(parts[1]!, 'base64url');
    const tag = Buffer.from(parts[2]!, 'base64url');
    const data = Buffer.from(parts[3]!, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function normalizeJellyfinBaseUrl(raw: string): { valid: boolean; baseUrl?: string; reason?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Podaj adres serwera Jellyfin (np. https://aiostreams.fortheweak.cloud/jellyfin).' };
  }
  const check = validateExternalMediaUrl(trimmed);
  if (!check.valid || !check.url) {
    return { valid: false, reason: check.reason || 'Nieprawidłowy adres URL serwera Jellyfin.' };
  }
  const url = check.url;
  url.hash = '';
  url.search = '';
  url.username = '';
  url.password = '';
  const cleanPath = url.pathname.replace(/\/+$/, '');
  return { valid: true, baseUrl: `${url.origin}${cleanPath}` };
}

export function toPublicJellyfinServer(server: StoredJellyfinServer): PublicJellyfinServer {
  let host = '';
  try {
    host = new URL(server.baseUrl).host;
  } catch {
    host = '';
  }
  const hasPassword = Boolean(server.passwordEnc);
  const hasAccessToken = Boolean(server.accessTokenEnc);
  return {
    id: server.id,
    name: server.name,
    baseUrl: server.baseUrl,
    host,
    username: server.username,
    hasPassword,
    hasAccessToken,
    hasAuth: hasAccessToken || (Boolean(server.username) && hasPassword),
    userId: server.userId,
    serverName: server.serverName,
    serverVersion: server.serverVersion,
    productName: server.productName,
    includeLiveTv: server.includeLiveTv,
    includeMovies: server.includeMovies,
    includeSeries: server.includeSeries,
    isEnabled: server.isEnabled,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  };
}

export async function loadJellyfinServers(db: AppDatabase): Promise<StoredJellyfinServer[]> {
  try {
    const rows = await db
      .select({ addonPublicUrl: appSettings.addonPublicUrl })
      .from(appSettings)
      .where(eq(appSettings.id, JELLYFIN_SETTINGS_ID))
      .limit(1);
    const raw = rows[0]?.addonPublicUrl;
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is StoredJellyfinServer =>
        Boolean(entry && typeof entry === 'object' && typeof (entry as StoredJellyfinServer).id === 'string'),
      )
      .map((entry) => ({
        ...entry,
        includeLiveTv: entry.includeLiveTv !== false,
        includeMovies: entry.includeMovies !== false,
        includeSeries: entry.includeSeries !== false,
        isEnabled: entry.isEnabled !== false,
      }));
  } catch {
    return [];
  }
}

export async function saveJellyfinServers(
  db: AppDatabase,
  servers: StoredJellyfinServer[],
  actor: string,
): Promise<void> {
  const nowIso = new Date().toISOString();
  const payload = JSON.stringify(servers);
  await db
    .insert(appSettings)
    .values({
      id: JELLYFIN_SETTINGS_ID,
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
}

export function clearJellyfinCache(serverId?: string): void {
  if (!serverId) {
    previewCache.clear();
    sessionCache.clear();
    return;
  }
  previewCache.delete(serverId);
  sessionCache.delete(serverId);
}

function buildAuthHeader(deviceId: string, token?: string): string {
  const safeDevice = deviceId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'nuviopanel';
  const base = `MediaBrowser Client="Nuvio Account Manager PRO", Device="Server", DeviceId="nuvio-${safeDevice}", Version="1.0.0"`;
  return token ? `${base}, Token="${token.replaceAll('"', '')}"` : base;
}

async function fetchJsonSafe<T>(
  rawUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  } = {},
): Promise<{ ok: boolean; status: number; data?: T; error?: string; latencyMs: number }> {
  const started = Date.now();
  let currentUrl = rawUrl;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = validateExternalMediaUrl(currentUrl);
    if (!check.valid || !check.url) {
      return {
        ok: false,
        status: 400,
        latencyMs: Date.now() - started,
        error: check.reason || 'Niedozwolony adres docelowy serwera.',
      };
    }

    try {
      const response = await fetch(check.url.toString(), {
        method: options.method || 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'NuvioPanel-JellyfinClient/1.0',
          ...(options.headers || {}),
        },
        body: options.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) {
          return {
            ok: false,
            status: response.status,
            latencyMs: Date.now() - started,
            error: 'Serwer przekierował zbyt wiele razy.',
          };
        }
        currentUrl = new URL(location, check.url).toString();
        continue;
      }

      if (!response.ok) {
        return {
          ok: false,
          status: response.status,
          latencyMs: Date.now() - started,
          error:
            response.status === 401
              ? 'Nieprawidłowy login, hasło lub token dostępu Jellyfin.'
              : response.status === 403
                ? 'Brak dostępu do zasobu na serwerze Jellyfin (HTTP 403).'
                : `Serwer Jellyfin odpowiedział kodem HTTP ${response.status}.`,
        };
      }

      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > MAX_JSON_BYTES) {
        return {
          ok: false,
          status: 502,
          latencyMs: Date.now() - started,
          error: 'Odpowiedź serwera Jellyfin przekroczyła dopuszczalny rozmiar.',
        };
      }
      const text = Buffer.from(buffer).toString('utf8');
      const data = JSON.parse(text) as T;
      return { ok: true, status: response.status, data, latencyMs: Date.now() - started };
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        return {
          ok: false,
          status: 504,
          latencyMs: Date.now() - started,
          error: 'Przekroczono limit czasu połączenia z serwerem Jellyfin.',
        };
      }
      return {
        ok: false,
        status: 502,
        latencyMs: Date.now() - started,
        error: 'Nie udało się połączyć z serwerem Jellyfin.',
      };
    }
  }

  return {
    ok: false,
    status: 502,
    latencyMs: Date.now() - started,
    error: 'Nie udało się połączyć z serwerem Jellyfin.',
  };
}

export async function probeJellyfinPublicInfo(baseUrl: string): Promise<JellyfinPublicProbeResult> {
  const norm = normalizeJellyfinBaseUrl(baseUrl);
  if (!norm.valid || !norm.baseUrl) {
    return { ok: false, latencyMs: 0, error: norm.reason };
  }

  const res = await fetchJsonSafe<{
    ServerName?: string;
    Version?: string;
    ProductName?: string;
    Id?: string;
    aiostreams?: { features?: { configSignIn?: number } };
  }>(`${norm.baseUrl}/System/Info/Public`);

  if (!res.ok || !res.data) {
    return { ok: false, latencyMs: res.latencyMs, error: res.error || 'Serwer nie odpowiada jako Jellyfin API.' };
  }

  return {
    ok: true,
    serverName: String(res.data.ServerName || 'Jellyfin'),
    serverVersion: String(res.data.Version || ''),
    productName: String(res.data.ProductName || 'Jellyfin Server'),
    serverId: String(res.data.Id || ''),
    configSignIn: Boolean(res.data.aiostreams?.features?.configSignIn),
    latencyMs: res.latencyMs,
  };
}

export async function authenticateJellyfinServer(
  server: StoredJellyfinServer,
  forceRefresh = false,
): Promise<{ ok: boolean; userId?: string; accessToken?: string; error?: string }> {
  const now = Date.now();
  if (!forceRefresh) {
    const cached = sessionCache.get(server.id);
    if (cached && cached.expiresAt > now) {
      return { ok: true, userId: cached.value.userId, accessToken: cached.value.accessToken };
    }
  }

  const explicitToken = decryptJellyfinSecret(server.accessTokenEnc);
  if (explicitToken) {
    let resolvedUserId = server.userId;
    if (!resolvedUserId) {
      const meRes = await fetchJsonSafe<{ Id?: string }>(`${server.baseUrl}/Users/Me`, {
        headers: {
          Authorization: buildAuthHeader(server.id, explicitToken),
          'X-Emby-Token': explicitToken,
        },
      });
      if (meRes.ok && meRes.data?.Id) {
        resolvedUserId = String(meRes.data.Id);
      } else {
        const usersRes = await fetchJsonSafe<Array<{ Id?: string; Name?: string }>>(
          `${server.baseUrl}/Users`,
          {
            headers: {
              Authorization: buildAuthHeader(server.id, explicitToken),
              'X-Emby-Token': explicitToken,
            },
          },
        );
        if (usersRes.ok && Array.isArray(usersRes.data) && usersRes.data[0]?.Id) {
          const matched = server.username
            ? usersRes.data.find((u) => u.Name?.toLowerCase() === server.username.toLowerCase())
            : undefined;
          resolvedUserId = String((matched || usersRes.data[0])!.Id);
        }
      }
    }
    if (!resolvedUserId) {
      return {
        ok: false,
        error: 'Token zadziałał, ale nie udało się odczytać identyfikatora użytkownika (UserId).',
      };
    }
    sessionCache.set(server.id, {
      expiresAt: now + 30 * 60 * 1000,
      value: { userId: resolvedUserId, accessToken: explicitToken },
    });
    return { ok: true, userId: resolvedUserId, accessToken: explicitToken };
  }

  const password = decryptJellyfinSecret(server.passwordEnc);
  if (!server.username || !password) {
    return {
      ok: false,
      error: 'Uzupełnij login i hasło (lub token API) w ustawieniach tego serwera Jellyfin.',
    };
  }

  const authRes = await fetchJsonSafe<{
    AccessToken?: string;
    User?: { Id?: string };
  }>(`${server.baseUrl}/Users/AuthenticateByName`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: buildAuthHeader(server.id),
    },
    body: JSON.stringify({
      Username: server.username,
      Pw: password,
    }),
  });

  if (!authRes.ok || !authRes.data?.AccessToken || !authRes.data?.User?.Id) {
    return {
      ok: false,
      error: authRes.error || 'Nie udało się zalogować do serwera Jellyfin.',
    };
  }

  const session = {
    userId: String(authRes.data.User.Id),
    accessToken: String(authRes.data.AccessToken),
  };
  sessionCache.set(server.id, {
    expiresAt: now + 30 * 60 * 1000,
    value: session,
  });
  return { ok: true, ...session };
}

function setPreviewCache(serverId: string, value: JellyfinServerPreviewResult): void {
  if (previewCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = previewCache.keys().next().value;
    if (oldest !== undefined) previewCache.delete(oldest);
  }
  previewCache.set(serverId, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

interface RawJellyfinItem {
  Id?: string;
  Name?: string;
  Type?: string;
  ChannelNumber?: string;
  ProductionYear?: number;
  SeriesName?: string;
  SeriesId?: string;
  SeriesPrimaryImageTag?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  ImageTags?: Record<string, string>;
  Tags?: string[];
  CollectionType?: string;
  Overview?: string;
  DateCreated?: string;
  PremiereDate?: string;
}

function parseJellyfinAddedTs(item: Pick<RawJellyfinItem, 'DateCreated' | 'PremiereDate'>): number {
  const raw = item.DateCreated || item.PremiereDate || '';
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
}

function cleanOverviewText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

export async function fetchJellyfinServerPreview(
  server: StoredJellyfinServer,
  bypassCache = false,
): Promise<JellyfinServerPreviewResult> {
  if (!bypassCache) {
    const cached = previewCache.get(server.id);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  const started = Date.now();
  const auth = await authenticateJellyfinServer(server, bypassCache);
  if (!auth.ok || !auth.userId || !auth.accessToken) {
    return {
      ok: false,
      entries: [],
      views: [],
      counts: { live: 0, movie: 0, series: 0, total: 0 },
      latencyMs: Date.now() - started,
      error: auth.error,
    };
  }

  const headers = {
    Authorization: buildAuthHeader(server.id, auth.accessToken),
    'X-Emby-Token': auth.accessToken,
  };

  const entries: JellyfinMediaEntry[] = [];
  const seenIds = new Set<string>();
  const views: JellyfinViewInfo[] = [];

  const pushEntry = (entry: JellyfinMediaEntry) => {
    if (!entry.id || seenIds.has(entry.id)) return;
    seenIds.add(entry.id);
    entries.push(entry);
  };

  // 1) Live TV channels
  if (server.includeLiveTv) {
    const liveRes = await fetchJsonSafe<{ Items?: RawJellyfinItem[] }>(
      `${server.baseUrl}/LiveTv/Channels?UserId=${encodeURIComponent(auth.userId)}&Limit=500&EnableImages=true&Fields=ChannelNumber,Tags`,
      { headers },
    );
    if (liveRes.ok && Array.isArray(liveRes.data?.Items)) {
      for (const item of liveRes.data.Items) {
        const id = String(item.Id || '').trim();
        const title = String(item.Name || '').trim();
        if (!id || !title) continue;
        const firstTag = Array.isArray(item.Tags) && item.Tags[0] ? String(item.Tags[0]).trim() : '';
        pushEntry({
          id,
          serverId: server.id,
          serverName: server.name,
          kind: 'live',
          title,
          groupTitle: firstTag || `${server.name} · TV`,
          channelNumber: item.ChannelNumber ? String(item.ChannelNumber).trim() : '',
          hasImage: Boolean(item.ImageTags?.Primary),
          year: '',
          overview: cleanOverviewText(item.Overview),
          seriesName: '',
          seasonNumber: null,
          episodeNumber: null,
        });
      }
    }
  }

  // 2) User Views (Movies / Series / Live TV libraries)
  const viewsRes = await fetchJsonSafe<{ Items?: RawJellyfinItem[] }>(
    `${server.baseUrl}/Users/${encodeURIComponent(auth.userId)}/Views`,
    { headers },
  );
  if (viewsRes.ok && Array.isArray(viewsRes.data?.Items)) {
    for (const v of viewsRes.data.Items) {
      if (!v.Id || !v.Name) continue;
      views.push({
        id: String(v.Id),
        name: String(v.Name),
        collectionType: String(v.CollectionType || ''),
      });
    }
  }

  const MAX_TOTAL_ENTRIES = 2000;
  const discoveredSeries: Array<{
    id: string;
    name: string;
    groupTitle: string;
    hasImage: boolean;
    year: string;
    overview: string;
    addedTs: number;
  }> = [];
  const seenSeriesIds = new Set<string>();
  const seriesWithEpisodes = new Set<string>();

  const pushSeriesCandidate = (item: RawJellyfinItem, groupTitle: string) => {
    const id = String(item.Id || '').trim();
    const name = String(item.Name || '').trim();
    if (!id || !name || seenSeriesIds.has(id)) return;
    seenSeriesIds.add(id);
    discoveredSeries.push({
      id,
      name,
      groupTitle: groupTitle || 'Seriale',
      hasImage: Boolean(item.ImageTags?.Primary),
      year: item.ProductionYear ? String(item.ProductionYear) : '',
      overview: cleanOverviewText(item.Overview),
      addedTs: parseJellyfinAddedTs(item),
    });
  };

  const pushMovieOrEpisode = (item: RawJellyfinItem, groupTitle: string) => {
    if (entries.length >= MAX_TOTAL_ENTRIES) return;
    const id = String(item.Id || '').trim();
    const rawTitle = String(item.Name || '').trim();
    if (!id || !rawTitle) return;

    if (item.Type === 'Series') {
      if (server.includeSeries) {
        pushSeriesCandidate(item, groupTitle);
      }
      return;
    }

    const isEpisode = item.Type === 'Episode';
    const isMovie = item.Type === 'Movie';
    if (!isEpisode && !isMovie) return;
    if (isMovie && !server.includeMovies) return;
    if (isEpisode && !server.includeSeries) return;

    const seasonNum = typeof item.ParentIndexNumber === 'number' ? item.ParentIndexNumber : null;
    const epNum = typeof item.IndexNumber === 'number' ? item.IndexNumber : null;
    const seriesName = item.SeriesName ? String(item.SeriesName).trim() : '';
    const epBadge =
      isEpisode && seasonNum !== null && epNum !== null
        ? ` S${String(seasonNum).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`
        : '';
    const displayTitle = isEpisode && seriesName ? `${seriesName}${epBadge}` : rawTitle;

    if (isEpisode && item.SeriesId) {
      seriesWithEpisodes.add(String(item.SeriesId));
    }

    pushEntry({
      id,
      serverId: server.id,
      serverName: server.name,
      kind: isEpisode ? 'series' : 'movie',
      title: displayTitle,
      groupTitle: groupTitle || (isEpisode ? 'Seriale' : 'Filmy'),
      channelNumber: '',
      hasImage: Boolean(item.ImageTags?.Primary),
      year: item.ProductionYear ? String(item.ProductionYear) : '',
      overview: cleanOverviewText(item.Overview),
      seriesName,
      seriesId: isEpisode && item.SeriesId ? String(item.SeriesId) : undefined,
      seriesHasImage: isEpisode ? Boolean(item.SeriesPrimaryImageTag) : undefined,
      addedTs: parseJellyfinAddedTs(item),
      seasonNumber: seasonNum,
      episodeNumber: epNum,
    });
  };

  if (server.includeMovies || server.includeSeries) {
    const targetViews = views.filter((v) => {
      const ct = v.collectionType.toLowerCase();
      if (ct === 'livetv' || ct === 'music' || ct === 'books' || ct === 'photos') return false;
      return true;
    });

    const viewBatches = await Promise.all(
      targetViews.slice(0, 20).map(async (view) => {
        const ct = view.collectionType.toLowerCase();
        const includeTypes: string[] = [];
        if (ct === 'movies') {
          if (server.includeMovies) includeTypes.push('Movie');
        } else if (ct === 'tvshows') {
          if (server.includeSeries) includeTypes.push('Series');
        } else {
          if (server.includeMovies) includeTypes.push('Movie');
          if (server.includeSeries) includeTypes.push('Series');
        }
        if (includeTypes.length === 0) return { view, items: [] as RawJellyfinItem[] };

        const url = `${server.baseUrl}/Users/${encodeURIComponent(auth.userId!)}/Items?ParentId=${encodeURIComponent(view.id)}&IncludeItemTypes=${encodeURIComponent(includeTypes.join(','))}&Recursive=true&Limit=150&EnableImages=true&Fields=PrimaryImageAspectRatio,ProductionYear,Overview,SeriesName,ParentIndexNumber,IndexNumber,DateCreated,PremiereDate`;
        const res = await fetchJsonSafe<{ Items?: RawJellyfinItem[] }>(url, { headers });
        let items = res.ok && Array.isArray(res.data?.Items) ? res.data.Items : [];
        // Some Jellyfin/AIOStreams views ignore or reject IncludeItemTypes; retry plain ParentId query
        if (items.length === 0) {
          const fallbackUrl = `${server.baseUrl}/Users/${encodeURIComponent(auth.userId!)}/Items?ParentId=${encodeURIComponent(view.id)}&Recursive=true&Limit=150&EnableImages=true&Fields=PrimaryImageAspectRatio,ProductionYear,Overview,SeriesName,ParentIndexNumber,IndexNumber,DateCreated,PremiereDate`;
          const fbRes = await fetchJsonSafe<{ Items?: RawJellyfinItem[] }>(fallbackUrl, { headers });
          if (fbRes.ok && Array.isArray(fbRes.data?.Items)) {
            items = fbRes.data.Items;
          }
        }
        return { view, items };
      }),
    );

    for (const batch of viewBatches) {
      for (const item of batch.items) {
        pushMovieOrEpisode(item, batch.view.name);
      }
    }

    // Fallback global queries for servers whose Views don't enumerate all items
    const movieCountSoFar = entries.filter((e) => e.kind === 'movie').length;
    if (server.includeMovies && movieCountSoFar < 40) {
      const globalMovies = await fetchJsonSafe<{ Items?: RawJellyfinItem[] }>(
        `${server.baseUrl}/Users/${encodeURIComponent(auth.userId!)}/Items?IncludeItemTypes=Movie&Recursive=true&Limit=250&EnableImages=true&Fields=PrimaryImageAspectRatio,ProductionYear,Overview,DateCreated,PremiereDate`,
        { headers },
      );
      if (globalMovies.ok && Array.isArray(globalMovies.data?.Items)) {
        for (const item of globalMovies.data.Items) {
          pushMovieOrEpisode(item, 'Filmy');
        }
      }
    }

    if (server.includeSeries) {
      // Also check direct Episode listings (works on standard Jellyfin servers)
      const directEps = await fetchJsonSafe<{ Items?: RawJellyfinItem[] }>(
        `${server.baseUrl}/Users/${encodeURIComponent(auth.userId!)}/Items?IncludeItemTypes=Episode&Recursive=true&Limit=150&EnableImages=true&Fields=PrimaryImageAspectRatio,ProductionYear,Overview,SeriesName,SeriesId,SeriesPrimaryImageTag,ParentIndexNumber,IndexNumber,DateCreated,PremiereDate`,
        { headers },
      );
      if (directEps.ok && Array.isArray(directEps.data?.Items)) {
        for (const item of directEps.data.Items) {
          pushMovieOrEpisode(item, 'Seriale');
        }
      }

      // Global Series discovery if view queries returned no series
      if (discoveredSeries.length === 0) {
        const globalUrls = [
          `${server.baseUrl}/Users/${encodeURIComponent(auth.userId!)}/Items?IncludeItemTypes=Series&Recursive=true&Limit=60&EnableImages=true&Fields=PrimaryImageAspectRatio,ProductionYear,Overview,DateCreated,PremiereDate`,
          `${server.baseUrl}/Items?UserId=${encodeURIComponent(auth.userId!)}&IncludeItemTypes=Series&Recursive=true&Limit=80&EnableImages=true&Fields=PrimaryImageAspectRatio,ProductionYear,Overview,DateCreated,PremiereDate`,
          `${server.baseUrl}/Users/${encodeURIComponent(auth.userId!)}/Items/Latest?Limit=60&IncludeItemTypes=Series,Episode&EnableImages=true&Fields=PrimaryImageAspectRatio,ProductionYear,Overview,DateCreated,PremiereDate`,
        ];
        for (const gUrl of globalUrls) {
          if (discoveredSeries.length > 0) break;
          const res = await fetchJsonSafe<{ Items?: RawJellyfinItem[] } | RawJellyfinItem[]>(gUrl, { headers });
          const rawArr = Array.isArray(res.data)
            ? res.data
            : Array.isArray(res.data?.Items)
              ? res.data.Items
              : [];
          if (res.ok && rawArr.length > 0) {
            for (const item of rawArr) {
              if (item.Type === 'Episode') {
                pushMovieOrEpisode(item, 'Seriale');
              } else {
                pushSeriesCandidate(item, 'Seriale');
              }
            }
          }
        }
      }

      // Expand Series -> Episodes using 3 standard Jellyfin fallbacks
      const seriesToExpand = discoveredSeries
        .filter((s) => !seriesWithEpisodes.has(s.id))
        .slice(0, 40);
      let episodeLookupAttempts = 0;
      let episodeLookupErrors = 0;

      const appendEpisodes = (show: (typeof discoveredSeries)[number], eps: RawJellyfinItem[]) => {
        for (const ep of eps) {
          if (entries.length >= MAX_TOTAL_ENTRIES) break;
          const epId = String(ep.Id || '').trim();
          if (!epId) continue;
          const seasonNum = typeof ep.ParentIndexNumber === 'number' ? ep.ParentIndexNumber : null;
          const epNum = typeof ep.IndexNumber === 'number' ? ep.IndexNumber : null;
          const epBadge =
            seasonNum !== null && epNum !== null
              ? ` S${String(seasonNum).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`
              : ep.Name
                ? ` - ${String(ep.Name).trim()}`
                : '';
          const showTitle = (ep.SeriesName ? String(ep.SeriesName).trim() : '') || show.name;
          pushEntry({
            id: epId,
            serverId: server.id,
            serverName: server.name,
            kind: 'series',
            title: `${showTitle}${epBadge}`.trim(),
            groupTitle: show.groupTitle || 'Seriale',
            channelNumber: '',
            hasImage: Boolean(ep.ImageTags?.Primary),
            year: show.year,
            overview: cleanOverviewText(ep.Overview) || show.overview,
            seriesName: showTitle,
            seriesId: show.id,
            seriesHasImage: show.hasImage,
            addedTs: parseJellyfinAddedTs(ep) || show.addedTs,
            seasonNumber: seasonNum,
            episodeNumber: epNum,
          });
        }
      };

      const batchSize = 6;
      for (let i = 0; i < seriesToExpand.length; i += batchSize) {
        if (entries.length >= MAX_TOTAL_ENTRIES) break;
        const batch = seriesToExpand.slice(i, i + batchSize);
        await Promise.all(
          batch.map(async (show) => {
            episodeLookupAttempts += 1;
            // A) /Shows/{id}/Episodes
            const epRes = await fetchJsonSafe<{ Items?: RawJellyfinItem[] }>(
              `${server.baseUrl}/Shows/${encodeURIComponent(show.id)}/Episodes?UserId=${encodeURIComponent(auth.userId!)}&Limit=60&EnableImages=true&Fields=PrimaryImageAspectRatio,Overview,ParentIndexNumber,IndexNumber,SeriesName`,
              { headers, timeoutMs: 8_000 },
            );
            let eps = epRes.ok && Array.isArray(epRes.data?.Items) ? epRes.data.Items : [];

            // B) /Users/{userId}/Items?ParentId={show.id}&IncludeItemTypes=Episode&Recursive=true
            if (eps.length === 0) {
              const fbRes = await fetchJsonSafe<{ Items?: RawJellyfinItem[] }>(
                `${server.baseUrl}/Users/${encodeURIComponent(auth.userId!)}/Items?ParentId=${encodeURIComponent(show.id)}&IncludeItemTypes=Episode&Recursive=true&Limit=60&EnableImages=true&Fields=PrimaryImageAspectRatio,Overview,ParentIndexNumber,IndexNumber,SeriesName`,
                { headers, timeoutMs: 8_000 },
              );
              if (fbRes.ok && Array.isArray(fbRes.data?.Items)) {
                eps = fbRes.data.Items;
              } else if (!epRes.ok) {
                episodeLookupErrors += 1;
              }
            }

            // C) /Shows/{id}/Seasons -> Episodes per first 2 seasons
            if (eps.length === 0) {
              const seasonsRes = await fetchJsonSafe<{ Items?: RawJellyfinItem[] }>(
                `${server.baseUrl}/Shows/${encodeURIComponent(show.id)}/Seasons?UserId=${encodeURIComponent(auth.userId!)}`,
                { headers, timeoutMs: 8_000 },
              );
              const seasons =
                seasonsRes.ok && Array.isArray(seasonsRes.data?.Items)
                  ? seasonsRes.data.Items.filter((s) => s.Id).slice(0, 2)
                  : [];
              for (const season of seasons) {
                const sEpRes = await fetchJsonSafe<{ Items?: RawJellyfinItem[] }>(
                  `${server.baseUrl}/Shows/${encodeURIComponent(show.id)}/Episodes?UserId=${encodeURIComponent(auth.userId!)}&SeasonId=${encodeURIComponent(String(season.Id))}&Limit=40&EnableImages=true&Fields=PrimaryImageAspectRatio,Overview,ParentIndexNumber,IndexNumber,SeriesName`,
                  { headers, timeoutMs: 8_000 },
                );
                if (sEpRes.ok && Array.isArray(sEpRes.data?.Items)) {
                  eps.push(...sEpRes.data.Items);
                }
              }
            }

            if (eps.length > 0) {
              appendEpisodes(show, eps);
            }
          }),
        );
      }

      // Enrich missing movie/series descriptions via TMDB (pl-PL) or free Cinemeta fallback
      await enrichMissingOverviews(entries);

      const counts = { live: 0, movie: 0, series: 0, total: entries.length };
      for (const e of entries) {
        counts[e.kind] += 1;
      }

      let note: string | null = null;
      if (counts.series === 0) {
        if (discoveredSeries.length === 0) {
          note = 'Serwer Jellyfin nie zwrócił żadnego serialu w dostępnych bibliotekach. Sprawdź, czy w AIOStreams masz dodany katalog seriali (np. Cinemeta/TMDB Series).';
        } else {
          note = `Znaleziono ${discoveredSeries.length} seriali, ale serwer nie zwrócił dla nich odcinków (błędy: ${episodeLookupErrors}/${episodeLookupAttempts}).`;
        }
      }

      const result: JellyfinServerPreviewResult = {
        ok: true,
        entries,
        views,
        counts,
        diagnostics: {
          discoveredSeriesCount: discoveredSeries.length,
          episodeLookupAttempts,
          episodeLookupErrors,
          includeLiveTv: server.includeLiveTv,
          includeMovies: server.includeMovies,
          includeSeries: server.includeSeries,
          viewsSummary: views.map((v) => `${v.name}${v.collectionType ? ` (${v.collectionType})` : ''}`),
          note,
        },
        latencyMs: Date.now() - started,
      };
      setPreviewCache(server.id, result);
      return result;
    }
  }

  await enrichMissingOverviews(entries);

  const counts = { live: 0, movie: 0, series: 0, total: entries.length };
  for (const e of entries) {
    counts[e.kind] += 1;
  }

  const result: JellyfinServerPreviewResult = {
    ok: true,
    entries,
    views,
    counts,
    diagnostics: {
      discoveredSeriesCount: discoveredSeries.length,
      episodeLookupAttempts: 0,
      episodeLookupErrors: 0,
      includeLiveTv: server.includeLiveTv,
      includeMovies: server.includeMovies,
      includeSeries: server.includeSeries,
      viewsSummary: views.map((v) => `${v.name}${v.collectionType ? ` (${v.collectionType})` : ''}`),
      note: !server.includeSeries
        ? 'Opcja „Seriale (odcinki)” jest wyłączona w ustawieniach tego serwera.'
        : null,
    },
    latencyMs: Date.now() - started,
  };
  setPreviewCache(server.id, result);
  return result;
}

async function enrichMissingOverviews(entries: JellyfinMediaEntry[]): Promise<void> {
  const needsEnrich = entries.filter(
    (e) =>
      (e.kind === 'movie' && (!e.overview || !e.hasImage)) ||
      (e.kind === 'series' && (!e.overview || !e.seriesHasImage)),
  );
  if (needsEnrich.length === 0) return;

  // Deduplicate lookups by media type + title/seriesName
  const lookupByKey = new Map<string, { query: string; type: 'movie' | 'series' }>();
  for (const entry of needsEnrich) {
    const type: 'movie' | 'series' = entry.kind === 'series' ? 'series' : 'movie';
    const q = (entry.kind === 'series' && entry.seriesName ? entry.seriesName : entry.title).trim();
    if (q.length < 2) continue;
    const key = `${type}:${q.toLowerCase()}`;
    if (!lookupByKey.has(key)) {
      lookupByKey.set(key, { query: q, type });
    }
  }

  const resolved = new Map<string, { overview: string; year: string; poster: string }>();
  const uniqueKeys = Array.from(lookupByKey.entries()).slice(0, 40);
  const batchSize = 6;
  for (let i = 0; i < uniqueKeys.length; i += batchSize) {
    const batch = uniqueKeys.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async ([key, target]) => {
        const match = await findTmdbMatchForRelease(target.query, {
          preferredType: target.type,
        }).catch(() => null);
        if (match) {
          resolved.set(key, {
            overview: match.description ? cleanOverviewText(match.description) : '',
            year: match.releaseInfo || '',
            poster: match.poster || '',
          });
        }
      }),
    );
  }

  for (const entry of needsEnrich) {
    const type: 'movie' | 'series' = entry.kind === 'series' ? 'series' : 'movie';
    const q = (entry.kind === 'series' && entry.seriesName ? entry.seriesName : entry.title).trim().toLowerCase();
    const hit = resolved.get(`${type}:${q}`);
    if (!hit) continue;
    if (!entry.overview && hit.overview) entry.overview = hit.overview;
    if (!entry.year && hit.year) entry.year = hit.year;
    if (hit.poster && ((entry.kind === 'series' && !entry.seriesHasImage) || (entry.kind === 'movie' && !entry.hasImage))) {
      entry.posterUrl = hit.poster;
    }
  }
}

export async function resolveJellyfinPlayback(
  server: StoredJellyfinServer,
  itemId: string,
): Promise<
  | { ok: true; kind: 'redirect'; url: string }
  | { ok: true; kind: 'proxy'; url: string; headers: Record<string, string> }
  | { ok: false; status: number; error: string }
> {
  const auth = await authenticateJellyfinServer(server);
  if (!auth.ok || !auth.userId || !auth.accessToken) {
    return { ok: false, status: 502, error: auth.error || 'Błąd autoryzacji z serwerem Jellyfin.' };
  }

  const headers = {
    Authorization: buildAuthHeader(server.id, auth.accessToken),
    'X-Emby-Token': auth.accessToken,
  };

  // Ask PlaybackInfo for direct HTTP/Debrid play link first
  const pbRes = await fetchJsonSafe<{
    MediaSources?: Array<{
      Id?: string;
      Path?: string;
      Protocol?: string;
      IsRemote?: boolean;
      SupportsDirectPlay?: boolean;
      DirectStreamUrl?: string;
    }>;
  }>(`${server.baseUrl}/Items/${encodeURIComponent(itemId)}/PlaybackInfo?UserId=${encodeURIComponent(auth.userId)}`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });

  const source = pbRes.ok && Array.isArray(pbRes.data?.MediaSources) ? pbRes.data.MediaSources[0] : undefined;
  if (source?.Path && /^https?:\/\//i.test(source.Path)) {
    const check = validateExternalMediaUrl(source.Path);
    if (check.valid && check.url) {
      return { ok: true, kind: 'redirect', url: check.url.toString() };
    }
  }

  if (source?.DirectStreamUrl) {
    const absolute = new URL(source.DirectStreamUrl, `${server.baseUrl}/`).toString();
    const check = validateExternalMediaUrl(absolute);
    if (check.valid && check.url) {
      return { ok: true, kind: 'proxy', url: check.url.toString(), headers };
    }
  }

  // Fallback to Jellyfin static stream URL (proxied so token never leaks to client)
  const fallbackStream = `${server.baseUrl}/Videos/${encodeURIComponent(itemId)}/stream?static=true`;
  const check = validateExternalMediaUrl(fallbackStream);
  if (!check.valid || !check.url) {
    return { ok: false, status: 502, error: 'Nie udało się uzyskać bezpiecznego linku strumienia.' };
  }
  return { ok: true, kind: 'proxy', url: check.url.toString(), headers };
}

export async function getJellyfinImageAuth(
  server: StoredJellyfinServer,
  itemId: string,
): Promise<{ ok: true; url: string; headers: Record<string, string> } | { ok: false }> {
  const auth = await authenticateJellyfinServer(server);
  if (!auth.ok || !auth.accessToken) return { ok: false };
  const rawUrl = `${server.baseUrl}/Items/${encodeURIComponent(itemId)}/Images/Primary?maxWidth=400&quality=85`;
  const check = validateExternalMediaUrl(rawUrl);
  if (!check.valid || !check.url) return { ok: false };
  return {
    ok: true,
    url: check.url.toString(),
    headers: {
      Authorization: buildAuthHeader(server.id, auth.accessToken),
      'X-Emby-Token': auth.accessToken,
    },
  };
}

function escapeM3uAttr(value: string): string {
  return value.replaceAll('"', "'").replaceAll('\r', ' ').replaceAll('\n', ' ').trim();
}

export type JellyfinM3uScope = 'all' | 'live' | 'movies' | 'series';

export function buildJellyfinM3uPlaylist(
  entries: JellyfinMediaEntry[],
  buildPlayUrl: (serverId: string, itemId: string) => string,
  buildLogoUrl: (serverId: string, itemId: string) => string,
  options?: { scope?: JellyfinM3uScope },
): {
  m3u: string;
  counts: { live: number; movie: number; series: number; total: number };
} {
  const scope = options?.scope || 'all';
  const filtered = entries.filter((entry) => {
    if (scope === 'live') return entry.kind === 'live';
    if (scope === 'movies') return entry.kind === 'movie';
    if (scope === 'series') return entry.kind === 'series';
    return true;
  });

  const orderRank: Record<JellyfinEntryKind, number> = {
    live: 0,
    movie: 1,
    series: 2,
  };
  const sorted = [...filtered].sort((a, b) => {
    const r = orderRank[a.kind] - orderRank[b.kind];
    if (r !== 0) return r;
    const g = a.groupTitle.localeCompare(b.groupTitle, 'pl', { numeric: true });
    if (g !== 0) return g;
    return a.title.localeCompare(b.title, 'pl', { numeric: true });
  });

  const counts = { live: 0, movie: 0, series: 0, total: 0 };
  const lines = ['#EXTM3U'];

  for (const entry of sorted) {
    counts[entry.kind] += 1;
    counts.total += 1;
    const chnoAttr = entry.channelNumber ? ` tvg-chno="${escapeM3uAttr(entry.channelNumber)}"` : '';
    const logoAttr = entry.hasImage ? ` tvg-logo="${escapeM3uAttr(buildLogoUrl(entry.serverId, entry.id))}"` : '';
    const descAttr = entry.overview ? ` description="${escapeM3uAttr(entry.overview)}"` : '';
    const groupTitle = entry.groupTitle || (entry.kind === 'live' ? 'TV na żywo' : entry.kind === 'movie' ? 'Filmy' : 'Seriale');
    const cleanTitle = entry.title.replace(/[\r\n]+/g, ' ').trim();
    lines.push(
      `#EXTINF:-1 tvg-id="${escapeM3uAttr(`jf-${entry.serverId}-${entry.id}`)}" tvg-name="${escapeM3uAttr(cleanTitle)}"${chnoAttr}${logoAttr}${descAttr} group-title="${escapeM3uAttr(groupTitle)}",${cleanTitle}`,
    );
    lines.push(buildPlayUrl(entry.serverId, entry.id));
  }

  return { m3u: `${lines.join('\n')}\n`, counts };
}
