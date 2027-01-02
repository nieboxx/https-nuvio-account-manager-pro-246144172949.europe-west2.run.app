import { parseReleaseTitleForTmdb } from './tmdbService.ts';

export type PolishTag = 'lektor' | 'dubbing' | 'napisy' | 'pl' | 'none';

export interface TorboxAccountStatus {
  configured: boolean;
  reachable: boolean;
  message: string;
  planCode: number | null;
  planLabel: string;
  isSubscribed: boolean;
  premiumExpiresAt: string | null;
  totalDownloadedBytes: number;
  cooldownUntil: string | null;
  accountHint: string | null;
  activeTorrentsCount: number;
  plReadyCount: number;
}

export interface TorboxFileEntry {
  id: number;
  name: string;
  shortName: string;
  sizeBytes: number;
  isVideo: boolean;
  isSubtitle: boolean;
  isPolishSubtitle: boolean;
  polishTag: PolishTag;
  season: number | null;
  episode: number | null;
}

export interface TorboxTorrentItem {
  id: number;
  hash: string;
  name: string;
  sizeBytes: number;
  downloadState: string;
  downloadFinished: boolean;
  cached: boolean;
  progress: number;
  createdAt: string;
  polishTag: PolishTag;
  polishTags: PolishTag[];
  polishLabel: string;
  qualityLabel: string;
  resolutionRank: number;
  videoFiles: TorboxFileEntry[];
  subtitleFiles: TorboxFileEntry[];
  hasPolishSubtitleFile: boolean;
}

export interface TorboxSearchCandidate {
  source: 'library' | 'external';
  id: string;
  torrentId?: number;
  fileId?: number;
  hash: string;
  title: string;
  fileName: string;
  sizeBytes: number;
  cached: boolean;
  ready: boolean;
  seeders: number | null;
  tracker: string;
  polishTag: PolishTag;
  polishTags: PolishTag[];
  polishLabel: string;
  qualityLabel: string;
  resolutionRank: number;
  hasPolishSubtitleFile: boolean;
  season: number | null;
  episode: number | null;
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const TORBOX_API_BASE = 'https://api.torbox.app/v1/api';
const TORBOX_SEARCH_BASE = 'https://search-api.torbox.app';
const REQUEST_TIMEOUT_MS = 10_000;
const STATUS_TTL_MS = 60_000;
const LIBRARY_TTL_MS = 60_000;
const SEARCH_TTL_MS = 5 * 60 * 1000;

const VIDEO_EXT_RE = /\.(mp4|mkv|avi|mov|wmv|webm|m4v|ts|m2ts|mpg|mpeg)$/i;
const SUBTITLE_EXT_RE = /\.(srt|ass|ssa|vtt|sub)$/i;
const MAGNET_HASH_RE = /^magnet:\?[^\s]*xt=urn:btih:([a-f0-9]{40}|[a-z2-7]{32})(?:[&\s]|$)/i;
const INFOHASH_RE = /^(?:[a-f0-9]{40}|[a-z2-7]{32})$/i;

const cache = new Map<string, CacheEntry<unknown>>();

function getCached<T>(key: string): T | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.value as T;
}

function setCached<T>(key: string, value: T, ttlMs: number): void {
  if (cache.size > 400) {
    const now = Date.now();
    for (const [k, entry] of cache.entries()) {
      if (entry.expiresAt <= now) cache.delete(k);
    }
    if (cache.size > 400) cache.clear();
  }
  cache.set(key, { expiresAt: Date.now() + ttlMs, value });
}

export function clearTorboxCaches(): void {
  cache.clear();
}

export function getTorboxApiKey(): string {
  return (process.env.TORBOX_API_KEY || '').trim();
}

export function isTorboxConfigured(): boolean {
  return getTorboxApiKey().length >= 16;
}

export function parseMagnetInfoHash(rawMagnet: string): string | null {
  const trimmed = rawMagnet.trim();
  const match = trimmed.match(MAGNET_HASH_RE);
  return match?.[1] ? match[1].toLowerCase() : null;
}

export function isValidInfoHash(hash: string): boolean {
  return INFOHASH_RE.test(hash.trim());
}

function maskEmail(raw: string): string | null {
  const trimmed = raw.trim();
  const at = trimmed.indexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return null;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

function planLabelFromCode(code: number | null): string {
  switch (code) {
    case 0:
      return 'Darmowy';
    case 1:
      return 'Essential';
    case 3:
      return 'Standard';
    case 2:
      return 'Pro';
    default:
      return 'Nieznany';
  }
}

export function detectQualityInfo(text: string): { label: string; rank: number } {
  const lower = text.toLowerCase();
  const parts: string[] = [];
  let rank = 1;

  if (/(^|[^a-z0-9])(2160p|4k|uhd)([^a-z0-9]|$)/.test(lower)) {
    parts.push('4K');
    rank = 4;
  } else if (/(^|[^a-z0-9])(1080p|fhd)([^a-z0-9]|$)/.test(lower)) {
    parts.push('1080p');
    rank = 3;
  } else if (/(^|[^a-z0-9])(720p|hd)([^a-z0-9]|$)/.test(lower)) {
    parts.push('720p');
    rank = 2;
  } else if (/(^|[^a-z0-9])(480p|sd|dvdrip)([^a-z0-9]|$)/.test(lower)) {
    parts.push('SD');
    rank = 1;
  }

  if (/(^|[^a-z0-9])(dv|dovi|dolby[\s._-]?vision)([^a-z0-9]|$)/.test(lower)) {
    parts.push('DV');
  } else if (/(^|[^a-z0-9])(hdr10\+?|hdr)([^a-z0-9]|$)/.test(lower)) {
    parts.push('HDR');
  }

  if (/(^|[^a-z0-9])(hevc|x265|h\.?265)([^a-z0-9]|$)/.test(lower)) {
    parts.push('HEVC');
  }

  return {
    label: parts.join(' · ') || 'HD',
    rank,
  };
}

export function parseEpisodeFromText(text: string): { season: number | null; episode: number | null } {
  const se = text.match(/(?:^|[\s._\-\[(])S(\d{1,2})[\s._\-]*E(\d{1,3})(?:[\s._\-\])]|$)/i);
  if (se) {
    return { season: Number(se[1]), episode: Number(se[2]) };
  }
  const x = text.match(/(?:^|[\s._\-\[(])(\d{1,2})x(\d{1,3})(?:[\s._\-\])]|$)/i);
  if (x) {
    return { season: Number(x[1]), episode: Number(x[2]) };
  }
  return { season: null, episode: null };
}

export function detectPolishTags(
  text: string,
  hasPolishSubtitleFile = false,
): { primary: PolishTag; tags: PolishTag[]; label: string } {
  const normalized = text.replace(/[_.\-\[\]()]+/g, ' ').toLowerCase();
  const tags: PolishTag[] = [];

  const isLektor =
    /\b(lektor|lekt|lector|pl\s+audio|audio\s+pl|pol\s+audio|lektorpl)\b/.test(normalized) ||
    /\bdual\b/.test(normalized) && /\b(pl|pol|polish)\b/.test(normalized);
  const isDubbing = /\b(dubbing|dubbed|dub\s+pl|pl\s+dub|dubpl)\b/.test(normalized);
  const isNapisy =
    hasPolishSubtitleFile ||
    /\b(napisy|plsub|pl\s+sub|sub\s+pl|nap\s+pl|subs\s+pl|polish\s+sub|pol\s+sub)\b/.test(normalized);
  const isGeneralPl = /\b(pl|pol|polish|multi)\b/.test(normalized) && /\b(pl|pol|polish)\b/.test(normalized);

  if (isLektor) tags.push('lektor');
  if (isDubbing) tags.push('dubbing');
  if (isNapisy) tags.push('napisy');
  if (!tags.length && isGeneralPl) tags.push('pl');

  const primary: PolishTag = tags.includes('lektor')
    ? 'lektor'
    : tags.includes('dubbing')
      ? 'dubbing'
      : tags.includes('napisy')
        ? 'napisy'
        : tags.includes('pl')
          ? 'pl'
          : 'none';

  const labelMap: Record<PolishTag, string> = {
    lektor: 'Lektor PL',
    dubbing: 'Dubbing PL',
    napisy: 'Napisy PL',
    pl: 'PL',
    none: 'Oryginał',
  };

  const label = tags.length > 0 ? tags.map((t) => labelMap[t]).join(' + ') : labelMap.none;
  return { primary, tags, label };
}

function polishRank(tag: PolishTag): number {
  switch (tag) {
    case 'lektor':
      return 4;
    case 'dubbing':
      return 3;
    case 'napisy':
      return 2;
    case 'pl':
      return 1;
    default:
      return 0;
  }
}

export function isPolishFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (!SUBTITLE_EXT_RE.test(lower)) return false;
  return /(^|[\s._\-\[(])(pl|pol|polish|napisy)([\s._\-\])]|$)/i.test(lower);
}

function sanitizeSearchTokens(input: string): string[] {
  return input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 2);
}

function matchesTitleTokens(haystack: string, query: string): boolean {
  const tokens = sanitizeSearchTokens(query);
  if (tokens.length === 0) return false;
  const norm = sanitizeSearchTokens(haystack).join(' ');
  const matched = tokens.filter((t) => norm.includes(t)).length;
  return matched === tokens.length || (tokens.length >= 2 && matched / tokens.length >= 0.75);
}

function assertSafeHttpsUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error('Odrzucono niezabezpieczony adres strumienia.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new Error('Odrzucono niedozwolony host strumienia.');
  }
  return parsed.toString();
}

async function torboxApiJson<T>(
  pathname: string,
  options: {
    baseUrl?: string;
    method?: 'GET' | 'POST';
    body?: FormData | string;
    headers?: Record<string, string>;
    query?: Record<string, string | number | boolean | undefined>;
    useBearer?: boolean;
  } = {},
): Promise<T> {
  const apiKey = getTorboxApiKey();
  if (!apiKey) {
    throw new Error('Brak klucza TORBOX_API_KEY po stronie serwera.');
  }

  const base = options.baseUrl || TORBOX_API_BASE;
  const url = new URL(`${base}${pathname}`);
  if (options.query) {
    for (const [k, v] of Object.entries(options.query)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'Nuvio-TorBox-Addon/1.0',
    ...(options.headers || {}),
  };
  if (options.useBearer !== false) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url.toString(), {
      method: options.method || 'GET',
      headers,
      body: options.body,
      signal: controller.signal,
    });
    const text = await res.text();
    let payload: Record<string, unknown> | null = null;
    try {
      payload = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      payload = null;
    }

    if (!res.ok) {
      const detail =
        (payload && typeof payload.detail === 'string' && payload.detail) ||
        (payload && typeof payload.error === 'string' && payload.error) ||
        `TorBox HTTP ${res.status}`;
      throw new Error(detail);
    }

    if (payload && payload.success === false) {
      const detail =
        (typeof payload.detail === 'string' && payload.detail) ||
        (typeof payload.error === 'string' && payload.error) ||
        'Błąd odpowiedzi z API TorBox.';
      throw new Error(detail);
    }

    return (payload ?? ({} as Record<string, unknown>)) as T;
  } finally {
    clearTimeout(timeout);
  }
}

export async function getTorboxLibrary(bypassCache = false): Promise<TorboxTorrentItem[]> {
  if (!isTorboxConfigured()) return [];

  const cacheKey = 'library';
  if (!bypassCache) {
    const cached = getCached<TorboxTorrentItem[]>(cacheKey);
    if (cached) return cached;
  }

  const response = await torboxApiJson<{ data?: Array<Record<string, unknown>> }>(
    '/torrents/mylist',
    {
      query: {
        limit: 500,
        offset: 0,
        ...(bypassCache ? { bypass_cache: true } : {}),
      },
    },
  );

  const rawList = Array.isArray(response.data) ? response.data : [];
  const items: TorboxTorrentItem[] = [];

  for (const raw of rawList) {
    const id = Number(raw.id || 0);
    if (!Number.isFinite(id) || id <= 0) continue;
    const name = String(raw.name || `TorBox #${id}`).trim();
    const hash = String(raw.hash || '').trim().toLowerCase();
    const sizeBytes = Number(raw.size || 0);
    const downloadState = String(raw.download_state || '').trim();
    const downloadFinished = Boolean(raw.download_finished);
    const cached = Boolean(raw.cached || downloadFinished);
    const progress = Number(raw.progress ?? (downloadFinished ? 1 : 0));
    const createdAt = String(raw.created_at || '');

    const rawFiles = Array.isArray(raw.files) ? raw.files : [];
    const mappedFiles: TorboxFileEntry[] = rawFiles.map((rf, idx) => {
      const fObj = rf as Record<string, unknown>;
      const fileName = String(fObj.name || fObj.short_name || `file-${idx}`);
      const shortName = String(fObj.short_name || fileName.split('/').pop() || fileName);
      const isVideo = VIDEO_EXT_RE.test(shortName);
      const isSubtitle = SUBTITLE_EXT_RE.test(shortName);
      const isPolishSubtitle = isSubtitle && isPolishFileName(shortName);
      const ep = parseEpisodeFromText(shortName);
      const plInfo = detectPolishTags(`${name} ${shortName}`, isPolishSubtitle);
      return {
        id: Number(fObj.id ?? idx),
        name: fileName,
        shortName,
        sizeBytes: Number(fObj.size || 0),
        isVideo,
        isSubtitle,
        isPolishSubtitle,
        polishTag: plInfo.primary,
        season: ep.season,
        episode: ep.episode,
      };
    });

    const videoFiles = mappedFiles
      .filter((f) => f.isVideo)
      .sort((a, b) => b.sizeBytes - a.sizeBytes);
    const subtitleFiles = mappedFiles.filter((f) => f.isSubtitle);
    const hasPolishSubtitleFile = subtitleFiles.some((f) => f.isPolishSubtitle);
    const combinedText = [name, ...videoFiles.slice(0, 3).map((v) => v.shortName)].join(' ');
    const plInfo = detectPolishTags(combinedText, hasPolishSubtitleFile);
    const quality = detectQualityInfo(combinedText);

    items.push({
      id,
      hash,
      name,
      sizeBytes,
      downloadState,
      downloadFinished,
      cached,
      progress: Number.isFinite(progress) ? progress : 0,
      createdAt,
      polishTag: plInfo.primary,
      polishTags: plInfo.tags,
      polishLabel: plInfo.label,
      qualityLabel: quality.label,
      resolutionRank: quality.rank,
      videoFiles,
      subtitleFiles,
      hasPolishSubtitleFile,
    });
  }

  items.sort((a, b) => Date.parse(b.createdAt || '0') - Date.parse(a.createdAt || '0'));
  setCached(cacheKey, items, LIBRARY_TTL_MS);
  return items;
}

export async function getTorboxAccountStatus(bypassCache = false): Promise<TorboxAccountStatus> {
  if (!isTorboxConfigured()) {
    return {
      configured: false,
      reachable: false,
      message: 'Brak klucza TORBOX_API_KEY w zmiennych środowiskowych serwera.',
      planCode: null,
      planLabel: 'Brak konfiguracji',
      isSubscribed: false,
      premiumExpiresAt: null,
      totalDownloadedBytes: 0,
      cooldownUntil: null,
      accountHint: null,
      activeTorrentsCount: 0,
      plReadyCount: 0,
    };
  }

  const cacheKey = 'status';
  if (!bypassCache) {
    const cached = getCached<TorboxAccountStatus>(cacheKey);
    if (cached) return cached;
  }

  try {
    const [meRes, library] = await Promise.all([
      torboxApiJson<{ data?: Record<string, unknown> }>('/user/me', {
        query: { settings: false },
      }),
      getTorboxLibrary(bypassCache).catch(() => [] as TorboxTorrentItem[]),
    ]);

    const data = meRes.data || {};
    const planCode = typeof data.plan === 'number' ? data.plan : null;
    const result: TorboxAccountStatus = {
      configured: true,
      reachable: true,
      message: 'Połączenie z kontem TorBox działa poprawnie.',
      planCode,
      planLabel: planLabelFromCode(planCode),
      isSubscribed: Boolean(data.is_subscribed),
      premiumExpiresAt: typeof data.premium_expires_at === 'string' ? data.premium_expires_at : null,
      totalDownloadedBytes: Number(data.total_downloaded || 0),
      cooldownUntil: typeof data.cooldown_until === 'string' ? data.cooldown_until : null,
      accountHint: typeof data.email === 'string' ? maskEmail(data.email) : null,
      activeTorrentsCount: library.length,
      plReadyCount: library.filter((i) => i.polishTag !== 'none').length,
    };

    setCached(cacheKey, result, STATUS_TTL_MS);
    return result;
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      message: err instanceof Error ? err.message : 'Nie udało się połączyć z API TorBox.',
      planCode: null,
      planLabel: 'Błąd połączenia',
      isSubscribed: false,
      premiumExpiresAt: null,
      totalDownloadedBytes: 0,
      cooldownUntil: null,
      accountHint: null,
      activeTorrentsCount: 0,
      plReadyCount: 0,
    };
  }
}

export async function addTorboxMagnet(
  magnet: string,
  options: { name?: string; addOnlyIfCached?: boolean } = {},
): Promise<{ torrentId: number | null; hash: string; detail: string }> {
  const hash = parseMagnetInfoHash(magnet);
  if (!hash) {
    throw new Error('Podaj poprawny link magnet (magnet:?xt=urn:btih:...).');
  }

  const form = new FormData();
  form.set('magnet', magnet.trim());
  form.set('seed', '1');
  if (options.name?.trim()) {
    form.set('name', options.name.trim().slice(0, 180));
  }
  if (options.addOnlyIfCached) {
    form.set('add_only_if_cached', 'true');
  }

  const res = await torboxApiJson<{ data?: Record<string, unknown>; detail?: string }>(
    '/torrents/createtorrent',
    {
      method: 'POST',
      body: form,
    },
  );

  cache.delete('library');
  cache.delete('status');

  const rawId = res.data?.torrent_id;
  return {
    torrentId: typeof rawId === 'number' && Number.isFinite(rawId) ? rawId : null,
    hash,
    detail: typeof res.detail === 'string' && res.detail ? res.detail : 'Dodano do kolejki TorBox.',
  };
}

export async function deleteTorboxTorrent(torrentId: number): Promise<void> {
  if (!Number.isInteger(torrentId) || torrentId <= 0) {
    throw new Error('Nieprawidłowy identyfikator torrenta TorBox.');
  }

  await torboxApiJson('/torrents/controltorrent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ torrent_id: torrentId, operation: 'delete' }),
  });

  cache.delete('library');
  cache.delete('status');
}

export async function getTorboxStreamRedirectUrl(torrentId: number, fileId: number): Promise<string> {
  if (!Number.isInteger(torrentId) || torrentId <= 0 || !Number.isInteger(fileId) || fileId < 0) {
    throw new Error('Nieprawidłowe parametry pliku TorBox.');
  }

  const apiKey = getTorboxApiKey();
  if (!apiKey) {
    throw new Error('Brak klucza TORBOX_API_KEY po stronie serwera.');
  }

  const res = await torboxApiJson<{ data?: string }>('/torrents/requestdl', {
    query: {
      token: apiKey,
      torrent_id: torrentId,
      file_id: fileId,
      redirect: false,
    },
    useBearer: false,
  });

  const downloadUrl = typeof res.data === 'string' ? res.data.trim() : '';
  if (!downloadUrl) {
    throw new Error('TorBox nie zwrócił adresu do odtwarzania pliku.');
  }
  return assertSafeHttpsUrl(downloadUrl);
}

export function pickBestVideoFile(
  item: TorboxTorrentItem,
  season?: number | null,
  episode?: number | null,
): TorboxFileEntry | null {
  if (item.videoFiles.length === 0) return null;
  if (season && episode) {
    const exact = item.videoFiles.find((f) => f.season === season && f.episode === episode);
    if (exact) return exact;
  }
  return item.videoFiles[0] ?? null;
}

export async function searchTorboxExternalByImdb(
  imdbId: string,
  options: { season?: number | null; episode?: number | null } = {},
): Promise<{ items: TorboxSearchCandidate[]; searchAvailable: boolean; note: string | null }> {
  if (!isTorboxConfigured()) {
    return { items: [], searchAvailable: false, note: 'Brak klucza TORBOX_API_KEY.' };
  }

  const cleanImdb = imdbId.trim().toLowerCase();
  if (!/^tt\d{5,12}$/.test(cleanImdb)) {
    return { items: [], searchAvailable: true, note: null };
  }

  const cacheKey = `ext:${cleanImdb}:${options.season ?? ''}:${options.episode ?? ''}`;
  const cached = getCached<{ items: TorboxSearchCandidate[]; searchAvailable: boolean; note: string | null }>(cacheKey);
  if (cached) return cached;

  try {
    const res = await torboxApiJson<{ data?: { torrents?: Array<Record<string, unknown>> } }>(
      `/torrents/imdb:${encodeURIComponent(cleanImdb)}`,
      {
        baseUrl: TORBOX_SEARCH_BASE,
        query: {
          check_cache: true,
          ...(options.season ? { season: options.season } : {}),
          ...(options.episode ? { episode: options.episode } : {}),
        },
      },
    );

    const rawTorrents = Array.isArray(res.data?.torrents) ? res.data.torrents : [];
    const items: TorboxSearchCandidate[] = [];

    for (const raw of rawTorrents) {
      const hash = String(raw.hash || '').trim().toLowerCase();
      if (!isValidInfoHash(hash)) continue;
      const title = String(raw.raw_title || raw.title || hash).trim();
      const plInfo = detectPolishTags(title, false);
      const quality = detectQualityInfo(title);
      const ep = parseEpisodeFromText(title);
      const cachedFlag = Boolean(raw.cached);

      items.push({
        source: 'external',
        id: `ext:${hash}`,
        hash,
        title,
        fileName: title,
        sizeBytes: Number(raw.size || 0),
        cached: cachedFlag,
        ready: cachedFlag,
        seeders: typeof raw.last_known_seeders === 'number' ? raw.last_known_seeders : null,
        tracker: typeof raw.tracker === 'string' ? raw.tracker : '',
        polishTag: plInfo.primary,
        polishTags: plInfo.tags,
        polishLabel: plInfo.label,
        qualityLabel: quality.label,
        resolutionRank: quality.rank,
        hasPolishSubtitleFile: false,
        season: ep.season,
        episode: ep.episode,
      });
    }

    const result = { items, searchAvailable: true, note: null };
    setCached(cacheKey, result, SEARCH_TTL_MS);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Wyszukiwarka TorBox Search API niedostępna.';
    const result = { items: [], searchAvailable: false, note: message };
    setCached(cacheKey, result, 60_000);
    return result;
  }
}

export function sortTorboxCandidates(list: TorboxSearchCandidate[]): TorboxSearchCandidate[] {
  return [...list].sort((a, b) => {
    // 1. Polish audio/subtitles always first (Lektor > Dubbing > Napisy > PL > Oryginał)
    const pDiff = polishRank(b.polishTag) - polishRank(a.polishTag);
    if (pDiff !== 0) return pDiff;
    // 2. Own cloud library ready items first
    if (a.source !== b.source) return a.source === 'library' ? -1 : 1;
    // 3. Cached / instant playback first
    if (a.cached !== b.cached) return a.cached ? -1 : 1;
    // 4. Resolution (4K > 1080p > 720p)
    const rDiff = b.resolutionRank - a.resolutionRank;
    if (rDiff !== 0) return rDiff;
    // 5. Seeders / size
    return (b.seeders ?? 0) - (a.seeders ?? 0) || b.sizeBytes - a.sizeBytes;
  });
}

export async function searchTorboxCombined(params: {
  query?: string;
  imdbId?: string;
  season?: number | null;
  episode?: number | null;
  plOnly?: boolean;
}): Promise<{
  libraryMatches: TorboxSearchCandidate[];
  externalMatches: TorboxSearchCandidate[];
  externalSearchAvailable: boolean;
  externalNote: string | null;
}> {
  if (!isTorboxConfigured()) {
    return {
      libraryMatches: [],
      externalMatches: [],
      externalSearchAvailable: false,
      externalNote: 'Ustaw zmienną TORBOX_API_KEY na serwerze, aby wyszukiwać źródła.',
    };
  }

  const library = await getTorboxLibrary().catch(() => [] as TorboxTorrentItem[]);
  const query = (params.query || '').trim();
  const libraryMatches: TorboxSearchCandidate[] = [];

  for (const item of library) {
    const file = pickBestVideoFile(item, params.season, params.episode);
    if (!file) continue;

    const matchByQuery = query
      ? matchesTitleTokens(`${item.name} ${file.shortName}`, query)
      : true;
    const matchByImdb = params.imdbId
      ? `${item.name} ${file.shortName}`.toLowerCase().includes(params.imdbId.toLowerCase())
      : false;
    const matchByEpisode =
      params.season && params.episode
        ? file.season === params.season && file.episode === params.episode
        : true;

    if ((query || params.imdbId) && !matchByQuery && !matchByImdb) continue;
    if (params.season && params.episode && !matchByEpisode) continue;
    if (params.plOnly && item.polishTag === 'none' && file.polishTag === 'none') continue;

    const combinedPl = detectPolishTags(
      `${item.name} ${file.shortName}`,
      item.hasPolishSubtitleFile || file.isPolishSubtitle,
    );
    const quality = detectQualityInfo(`${item.name} ${file.shortName}`);

    libraryMatches.push({
      source: 'library',
      id: `lib:${item.id}:${file.id}`,
      torrentId: item.id,
      fileId: file.id,
      hash: item.hash,
      title: item.name,
      fileName: file.shortName,
      sizeBytes: file.sizeBytes || item.sizeBytes,
      cached: item.cached,
      ready: item.downloadFinished,
      seeders: null,
      tracker: 'Twoja chmura TorBox',
      polishTag: combinedPl.primary,
      polishTags: combinedPl.tags,
      polishLabel: combinedPl.label,
      qualityLabel: quality.label,
      resolutionRank: quality.rank,
      hasPolishSubtitleFile: item.hasPolishSubtitleFile,
      season: file.season,
      episode: file.episode,
    });
  }

  let externalMatches: TorboxSearchCandidate[] = [];
  let externalSearchAvailable = true;
  let externalNote: string | null = null;

  if (params.imdbId && /^tt\d{5,12}$/i.test(params.imdbId.trim())) {
    const ext = await searchTorboxExternalByImdb(params.imdbId, {
      season: params.season,
      episode: params.episode,
    });
    externalSearchAvailable = ext.searchAvailable;
    externalNote = ext.note;

    const existingHashes = new Set(libraryMatches.map((m) => m.hash).filter(Boolean));
    externalMatches = ext.items.filter((m) => {
      if (existingHashes.has(m.hash)) return false;
      if (params.plOnly && m.polishTag === 'none') return false;
      return true;
    });
  } else if (query) {
    externalNote = 'Aby przeszukać również źródła poza biblioteką TorBox, podaj ID IMDb (np. tt0133093) lub ustaw TMDB_API_KEY do automatycznego dopasowania tytułów.';
  }

  return {
    libraryMatches: sortTorboxCandidates(libraryMatches),
    externalMatches: sortTorboxCandidates(externalMatches).slice(0, 40),
    externalSearchAvailable,
    externalNote,
  };
}

export async function resolveAndPlayByHash(
  hash: string,
  season?: number | null,
  episode?: number | null,
): Promise<string> {
  const cleanHash = hash.trim().toLowerCase();
  if (!isValidInfoHash(cleanHash)) {
    throw new Error('Nieprawidłowy hash torrenta.');
  }

  // Reuse if already in user's library
  const library = await getTorboxLibrary(false);
  let target = library.find((i) => i.hash === cleanHash);

  if (!target) {
    const magnet = `magnet:?xt=urn:btih:${cleanHash}`;
    const added = await addTorboxMagnet(magnet, { addOnlyIfCached: true });
    if (added.torrentId) {
      const refreshed = await getTorboxLibrary(true);
      target = refreshed.find((i) => i.id === added.torrentId || i.hash === cleanHash);
    }
  }

  if (!target) {
    throw new Error('Pozycja nie jest obecnie dostępna w cache TorBox.');
  }

  const videoFile = pickBestVideoFile(target, season, episode);
  if (!videoFile) {
    throw new Error('Nie znaleziono pliku wideo w wybranej pozycji TorBox.');
  }

  return getTorboxStreamRedirectUrl(target.id, videoFile.id);
}

export function formatBytesPl(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export type TorboxM3uCategory = 'Filmy' | 'Seriale' | 'Inne';

const SERIES_MARKER_RE =
  /(?:\bs\d{1,2}\s*e\d{1,3}\b|\b\d{1,2}x\d{1,3}\b|\bsezon\s*\d+|\bseason\s*\d+|\bodcinek\s*\d+|\bcomplete[\s._-]+series\b|\bminiseries\b)/i;
const MOVIE_MARKER_RE =
  /(?:\b(19\d{2}|20\d{2})\b|\b(2160p|4k|uhd|1080p|720p|bluray|bdrip|web[\s._-]?dl|webrip|hdrip|dvdrip|remux)\b|\b(lektor|dubbing|napisy)\b)/i;
const SAMPLE_FILE_RE = /(?:^|[\s._/-])sample(?:[\s._/-]|\.)/i;

function escapeM3uAttr(value: string): string {
  return value.replaceAll('"', "'").replaceAll('\r', ' ').replaceAll('\n', ' ').trim();
}

function cleanM3uDisplayTitle(raw: string): string {
  return raw
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export function cleanDisplayTitleWithoutTags(raw: string): string {
  const cleaned = cleanM3uDisplayTitle(raw);
  if (!cleaned) return '';
  const parsed = parseReleaseTitleForTmdb(cleaned).title.trim();
  const base = parsed.includes(' / ') ? parsed.split(' / ')[0]!.trim() : parsed;
  return (base || cleaned)
    .replace(/\s*[-–—:,|]+\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export function classifyTorboxCategory(
  item: TorboxTorrentItem,
  file?: TorboxFileEntry,
): TorboxM3uCategory {
  const fileText = file ? `${file.shortName} ${file.name}` : '';
  const combined = `${item.name} ${fileText}`.trim();

  if (
    (file && file.season !== null && file.episode !== null) ||
    SERIES_MARKER_RE.test(fileText) ||
    SERIES_MARKER_RE.test(item.name)
  ) {
    return 'Seriale';
  }

  const episodeFileCount = item.videoFiles.filter(
    (vf) => vf.season !== null || vf.episode !== null || SERIES_MARKER_RE.test(vf.shortName),
  ).length;
  if (episodeFileCount >= 2) {
    return 'Seriale';
  }

  const sizeBytes = file?.sizeBytes ?? item.sizeBytes;
  if (sizeBytes >= 80 * 1024 * 1024 || MOVIE_MARKER_RE.test(combined)) {
    return 'Filmy';
  }

  return 'Inne';
}

const DEDUPE_NOISE_RE =
  /\b(?:2160p|1080p|720p|480p|576p|4k|uhd|fhd|hd|sd|bluray|blu\s+ray|bdrip|brrip|web\s+dl|webdl|webrip|web|hdtv|hdrip|dvdrip|remux|hdr10|hdr|dv|dovi|dolby|vision|atmos|x264|x265|h264|h265|hevc|av1|xvid|aac|ac3|eac3|dts|truehd|flac|ddp\d?|dd\d?|multi|dual|pl|pol|polish|eng|lektor|dubbing|dub|napisy|sub|subs|subbed|amzn|nf|dsnp|hmax|atvp|proper|repack|internal|limited|extended|unrated|imax|pldub|plsub)\b/gi;

function normalizeTitleForDedupe(raw: string): string {
  const withoutExt = raw.replace(/\.(mp4|mkv|avi|mov|wmv|webm|m4v|ts|m2ts|mpg|mpeg)$/i, '');
  const yearMatch = withoutExt.match(/(?:^|[\s._\-(\[])((?:19|20)\d{2})(?:[\s._\-)\]]|$)/);
  const year = yearMatch?.[1] || '';
  const epMatch = withoutExt.match(/\b(s\d{1,2}\s*e\d{1,3})\b/i);
  const ep = epMatch ? epMatch[1]!.replace(/\s+/g, '').toLowerCase() : '';

  let cleaned = withoutExt
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[._()\-+]+/g, ' ')
    .replace(DEDUPE_NOISE_RE, ' ');
  if (year) {
    cleaned = cleaned.replace(new RegExp(`\\b${year}\\b`, 'g'), ' ');
  }
  if (ep) {
    cleaned = cleaned.replace(/\bs\d{1,2}\s*e\d{1,3}\b/gi, ' ');
  }
  cleaned = cleaned
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replaceAll('ł', 'l')
    .replaceAll('Ł', 'L')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length < 2) {
    cleaned = withoutExt.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }
  return [cleaned, year, ep].filter(Boolean).join('|');
}

function scoreTorboxItem(item: TorboxTorrentItem, file?: TorboxFileEntry): number {
  let score = 0;
  if (item.downloadFinished) score += 1000;
  else if (item.cached) score += 700;

  const tag = file?.polishTag ?? item.polishTag;
  if (tag === 'lektor') score += 400;
  else if (tag === 'dubbing') score += 350;
  else if (tag === 'napisy') score += 250;
  else if (tag === 'pl') score += 150;

  score += item.resolutionRank * 25;
  if (item.hasPolishSubtitleFile) score += 20;

  const sizeMb = (file?.sizeBytes ?? item.sizeBytes) / (1024 * 1024);
  score += Math.min(15, Math.log10(Math.max(10, sizeMb)) * 3);
  return score;
}

export interface TorboxDuplicateGroup {
  key: string;
  displayTitle: string;
  keep: TorboxTorrentItem;
  duplicates: TorboxTorrentItem[];
}

export function findTorboxDuplicates(items: TorboxTorrentItem[]): {
  groups: TorboxDuplicateGroup[];
  duplicateCount: number;
  reclaimableBytes: number;
} {
  const byKey = new Map<string, TorboxTorrentItem[]>();

  for (const item of items) {
    const baseName = item.name || item.videoFiles[0]?.shortName || '';
    const key = normalizeTitleForDedupe(baseName) || (item.hash ? `hash:${item.hash.toLowerCase()}` : `id:${item.id}`);
    const list = byKey.get(key);
    if (list) {
      list.push(item);
    } else {
      byKey.set(key, [item]);
    }
  }

  const groups: TorboxDuplicateGroup[] = [];
  let duplicateCount = 0;
  let reclaimableBytes = 0;

  for (const [key, list] of byKey.entries()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => scoreTorboxItem(b) - scoreTorboxItem(a));
    const keep = sorted[0]!;
    const duplicates = sorted.slice(1);
    duplicateCount += duplicates.length;
    for (const dup of duplicates) {
      reclaimableBytes += dup.sizeBytes || 0;
    }
    groups.push({
      key,
      displayTitle: cleanM3uDisplayTitle(keep.name),
      keep,
      duplicates,
    });
  }

  groups.sort((a, b) => b.duplicates.length - a.duplicates.length || a.displayTitle.localeCompare(b.displayTitle, 'pl'));
  return { groups, duplicateCount, reclaimableBytes };
}

export function buildTorboxM3uPlaylist(
  items: TorboxTorrentItem[],
  buildStreamUrl: (torrentId: number, fileId: number) => string,
  options?: {
    category?: TorboxM3uCategory | 'all';
    postersByTorrentId?: Record<number, string>;
    titlesByTorrentId?: Record<number, string>;
    dedupe?: boolean;
    cleanTitles?: boolean;
  },
): {
  m3u: string;
  counts: { Filmy: number; Seriale: number; Inne: number; total: number; dedupedCount: number };
} {
  const filterCategory = options?.category && options.category !== 'all' ? options.category : null;
  const posters = options?.postersByTorrentId;
  const officialTitles = options?.titlesByTorrentId;
  const shouldDedupe = options?.dedupe !== false;
  const useCleanTitles = options?.cleanTitles !== false;
  const counts = { Filmy: 0, Seriale: 0, Inne: 0, total: 0, dedupedCount: 0 };
  const rawEntries: Array<{
    category: TorboxM3uCategory;
    title: string;
    url: string;
    id: string;
    logoUrl: string;
    dedupeKey: string;
    qualityScore: number;
  }> = [];

  for (const item of items) {
    if (!item.downloadFinished && !item.cached) continue;
    const usableFiles = item.videoFiles.filter((vf) => !SAMPLE_FILE_RE.test(vf.shortName));
    if (usableFiles.length === 0) continue;
    const itemLogo = posters?.[item.id] || '';
    const officialTitle = officialTitles?.[item.id]?.trim() || '';

    for (const vf of usableFiles) {
      const category = classifyTorboxCategory(item, vf);
      const episodeBadge =
        vf.season !== null && vf.episode !== null
          ? ` S${String(vf.season).padStart(2, '0')}E${String(vf.episode).padStart(2, '0')}`
          : '';

      let title: string;
      if (useCleanTitles) {
        if (officialTitle) {
          const hasEp = /\bs\d{1,2}\s*e\d{1,3}\b/i.test(officialTitle);
          title = `${officialTitle}${hasEp ? '' : episodeBadge}`.trim();
        } else {
          const rawForTitle =
            usableFiles.length === 1
              ? item.name || vf.shortName
              : episodeBadge
                ? item.name || vf.shortName
                : vf.shortName || item.name;
          const cleanBase = cleanDisplayTitleWithoutTags(rawForTitle);
          const hasEp = /\bs\d{1,2}\s*e\d{1,3}\b/i.test(cleanBase);
          title = `${cleanBase}${hasEp ? '' : episodeBadge}`.trim();
        }
      } else {
        const baseTitle =
          usableFiles.length === 1
            ? cleanM3uDisplayTitle(item.name || vf.shortName)
            : cleanM3uDisplayTitle(vf.shortName || item.name);
        const hasEpisodeInTitle = /\bs\d{1,2}\s*e\d{1,3}\b/i.test(baseTitle);
        const plBadge = vf.polishTag !== 'none' ? ` [${vf.polishTag.toUpperCase()}]` : '';
        title = `${baseTitle}${hasEpisodeInTitle ? '' : episodeBadge}${plBadge}`.trim();
      }

      const dedupeSource =
        usableFiles.length === 1 ? item.name || vf.shortName : `${vf.shortName}${episodeBadge}`;
      const dedupeKey = `${category}:${normalizeTitleForDedupe(dedupeSource)}`;

      rawEntries.push({
        category,
        title: title || `TorBox #${item.id}`,
        url: buildStreamUrl(item.id, vf.id),
        id: `torbox-${item.id}-${vf.id}`,
        logoUrl: itemLogo,
        dedupeKey,
        qualityScore: scoreTorboxItem(item, vf),
      });
    }
  }

  let selectedEntries = rawEntries;
  if (shouldDedupe) {
    const bestByKey = new Map<string, (typeof rawEntries)[number]>();
    for (const entry of rawEntries) {
      const existing = bestByKey.get(entry.dedupeKey);
      if (!existing || entry.qualityScore > existing.qualityScore) {
        if (existing) counts.dedupedCount += 1;
        bestByKey.set(entry.dedupeKey, entry);
      } else {
        counts.dedupedCount += 1;
      }
    }
    selectedEntries = Array.from(bestByKey.values());
  }

  const entries: typeof rawEntries = [];
  for (const entry of selectedEntries) {
    counts[entry.category] += 1;
    counts.total += 1;
    if (filterCategory && entry.category !== filterCategory) continue;
    entries.push(entry);
  }

  const orderRank: Record<TorboxM3uCategory, number> = {
    Filmy: 0,
    Seriale: 1,
    Inne: 2,
  };
  entries.sort((a, b) => {
    const rankDiff = orderRank[a.category] - orderRank[b.category];
    if (rankDiff !== 0) return rankDiff;
    return a.title.localeCompare(b.title, 'pl', { numeric: true });
  });

  const lines = ['#EXTM3U'];
  for (const entry of entries) {
    const logoAttr = entry.logoUrl ? ` tvg-logo="${escapeM3uAttr(entry.logoUrl)}"` : '';
    lines.push(
      `#EXTINF:-1 tvg-id="${escapeM3uAttr(entry.id)}" tvg-name="${escapeM3uAttr(entry.title)}"${logoAttr} group-title="${escapeM3uAttr(entry.category)}",${entry.title}`,
    );
    lines.push(entry.url);
  }

  return {
    m3u: `${lines.join('\n')}\n`,
    counts,
  };
}
