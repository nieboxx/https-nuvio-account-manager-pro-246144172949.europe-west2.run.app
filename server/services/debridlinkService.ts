import {
  detectPolishTags,
  detectQualityInfo,
  isPolishFileName,
  parseEpisodeFromText,
  parseMagnetInfoHash,
  type PolishTag,
} from './torboxService.ts';

export interface DebridlinkAccountStatus {
  configured: boolean;
  reachable: boolean;
  message: string;
  accountType: number | null;
  planLabel: string;
  isPremium: boolean;
  premiumExpiresAt: string | null;
  points: number;
  accountHint: string | null;
  activeTorrentsCount: number;
  plReadyCount: number;
}

export interface DebridlinkFileEntry {
  id: string;
  name: string;
  shortName: string;
  sizeBytes: number;
  isVideo: boolean;
  isSubtitle: boolean;
  isPolishSubtitle: boolean;
  polishTag: PolishTag;
  season: number | null;
  episode: number | null;
  hasDownloadUrl: boolean;
}

export interface DebridlinkTorrentItem {
  id: string;
  hash: string;
  name: string;
  sizeBytes: number;
  downloadFinished: boolean;
  progress: number;
  createdAt: string;
  polishTag: PolishTag;
  polishTags: PolishTag[];
  polishLabel: string;
  qualityLabel: string;
  resolutionRank: number;
  videoFiles: DebridlinkFileEntry[];
  subtitleFiles: DebridlinkFileEntry[];
  hasPolishSubtitleFile: boolean;
}

export interface DebridlinkStreamMatch {
  torrentId: string;
  fileId: string;
  hash: string;
  title: string;
  fileName: string;
  sizeBytes: number;
  polishTag: PolishTag;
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

interface RawDebridlinkFile {
  id?: string;
  name?: string;
  size?: number;
  downloadPercent?: number;
  downloadUrl?: string;
}

interface RawDebridlinkTorrent {
  id?: string;
  hashString?: string;
  name?: string;
  totalSize?: number;
  downloadPercent?: number;
  status?: number;
  created?: number;
  files?: RawDebridlinkFile[];
}

const DEBRIDLINK_API_BASE = 'https://debrid-link.com/api/v2';
const REQUEST_TIMEOUT_MS = 10_000;
const STATUS_TTL_MS = 60_000;
const LIBRARY_TTL_MS = 60_000;

const VIDEO_EXT_RE = /\.(mp4|mkv|avi|mov|wmv|webm|m4v|ts|m2ts|mpg|mpeg)$/i;
const SUBTITLE_EXT_RE = /\.(srt|ass|ssa|vtt|sub)$/i;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;

const POLISH_PRIORITY: Record<PolishTag, number> = {
  lektor: 5,
  dubbing: 4,
  napisy: 3,
  pl: 2,
  none: 1,
};

const cache = new Map<string, CacheEntry<unknown>>();
const streamUrlCache = new Map<string, CacheEntry<string>>();

function getCached<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    map.delete(key);
    return null;
  }
  return entry.value;
}

function setCached<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, ttlMs: number): void {
  if (map.size > 400) {
    const now = Date.now();
    for (const [k, entry] of map.entries()) {
      if (entry.expiresAt <= now) map.delete(k);
    }
    if (map.size > 400) map.clear();
  }
  map.set(key, { expiresAt: Date.now() + ttlMs, value });
}

export function clearDebridlinkCaches(): void {
  cache.clear();
  streamUrlCache.clear();
}

export function getDebridlinkApiKey(): string {
  return (process.env.DEBRIDLINK_API_KEY || '').trim();
}

export function isDebridlinkConfigured(): boolean {
  return getDebridlinkApiKey().length >= 16;
}

export function isSafeDebridlinkId(id: string): boolean {
  return SAFE_ID_RE.test(id.trim());
}

function maskEmail(raw: string): string | null {
  const trimmed = raw.trim();
  const at = trimmed.indexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return null;
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

function planLabelFromType(accountType: number | null): string {
  switch (accountType) {
    case 0:
      return 'Darmowy';
    case 1:
      return 'Premium';
    case 2:
      return 'Life';
    default:
      return 'Nieznany';
  }
}

function shortBaseName(name: string): string {
  const parts = name.split(/[/\\]/);
  return parts[parts.length - 1] || name;
}

function assertHttpsUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Debrid-Link zwrócił nieprawidłowy adres strumienia.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Zablokowano niebezpieczny protokół strumienia.');
  }
  return parsed.toString();
}

async function debridlinkFetchJson<T>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'DELETE'; body?: Record<string, unknown> } = {},
): Promise<T> {
  const apiKey = getDebridlinkApiKey();
  if (!apiKey) {
    throw new Error('Brak zmiennej środowiskowej DEBRIDLINK_API_KEY na serwerze.');
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
  };
  let body: string | undefined;
  if (options.body) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const response = await fetch(`${DEBRIDLINK_API_BASE}${path}`, {
    method: options.method || 'GET',
    headers,
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (response.status === 401 || response.status === 403) {
    throw new Error('Nieprawidłowy lub wygasły klucz DEBRIDLINK_API_KEY.');
  }
  if (!response.ok) {
    throw new Error(`API Debrid-Link odpowiedziało kodem HTTP ${response.status}.`);
  }
  return (await response.json()) as T;
}

function normalizeTorrent(raw: RawDebridlinkTorrent): DebridlinkTorrentItem | null {
  const id = String(raw.id || '').trim();
  if (!id || !isSafeDebridlinkId(id)) return null;
  const name = String(raw.name || 'Bez nazwy').trim();
  const files = Array.isArray(raw.files) ? raw.files : [];

  const subtitleFiles: DebridlinkFileEntry[] = [];
  const videoFiles: DebridlinkFileEntry[] = [];
  let hasPolishSubtitleFile = false;

  for (const f of files) {
    const fileId = String(f.id || '').trim();
    const fullName = String(f.name || '').trim();
    if (!fileId || !fullName) continue;
    const baseName = shortBaseName(fullName);
    const isVideo = VIDEO_EXT_RE.test(baseName);
    const isSubtitle = SUBTITLE_EXT_RE.test(baseName);
    if (!isVideo && !isSubtitle) continue;

    const isPlSub = isSubtitle && isPolishFileName(fullName);
    if (isPlSub) hasPolishSubtitleFile = true;
    const plInfo = detectPolishTags(fullName, isPlSub);
    const epInfo = parseEpisodeFromText(baseName);
    const dlUrl = typeof f.downloadUrl === 'string' && f.downloadUrl.startsWith('https://')
      ? f.downloadUrl
      : '';
    if (dlUrl) {
      setCached(streamUrlCache, `${id}:${fileId}`, dlUrl, LIBRARY_TTL_MS * 2);
    }

    const entry: DebridlinkFileEntry = {
      id: fileId,
      name: fullName,
      shortName: baseName,
      sizeBytes: Number(f.size || 0),
      isVideo,
      isSubtitle,
      isPolishSubtitle: isPlSub,
      polishTag: plInfo.primary,
      season: epInfo.season,
      episode: epInfo.episode,
      hasDownloadUrl: Boolean(dlUrl),
    };
    if (isVideo) videoFiles.push(entry);
    else subtitleFiles.push(entry);
  }

  const combinedText = `${name} ${videoFiles.map((v) => v.shortName).join(' ')}`;
  const polish = detectPolishTags(combinedText, hasPolishSubtitleFile);
  const quality = detectQualityInfo(combinedText);
  const pct = Number(raw.downloadPercent ?? 0);
  const createdSec = Number(raw.created || 0);

  return {
    id,
    hash: String(raw.hashString || '').toLowerCase(),
    name,
    sizeBytes: Number(raw.totalSize || 0),
    downloadFinished: pct >= 100 || raw.status === 6 || raw.status === 100,
    progress: Math.max(0, Math.min(1, pct / 100)),
    createdAt: createdSec > 0 ? new Date(createdSec * 1000).toISOString() : new Date().toISOString(),
    polishTag: polish.primary,
    polishTags: polish.tags,
    polishLabel: polish.label,
    qualityLabel: quality.label,
    resolutionRank: quality.rank,
    videoFiles,
    subtitleFiles,
    hasPolishSubtitleFile,
  };
}

export async function getDebridlinkLibrary(bypassCache = false): Promise<DebridlinkTorrentItem[]> {
  if (!isDebridlinkConfigured()) return [];
  const cacheKey = 'dl:library';
  if (!bypassCache) {
    const cached = getCached(cache, cacheKey) as DebridlinkTorrentItem[] | null;
    if (cached) return cached;
  }

  const data = await debridlinkFetchJson<{ success?: boolean; value?: RawDebridlinkTorrent[] }>(
    '/seedbox/list?page=0&perPage=100',
  );
  const rows = Array.isArray(data?.value) ? data.value : [];
  const items = rows
    .map((r) => normalizeTorrent(r))
    .filter((i): i is DebridlinkTorrentItem => i !== null)
    .sort((a, b) => {
      const pa = POLISH_PRIORITY[a.polishTag];
      const pb = POLISH_PRIORITY[b.polishTag];
      if (pb !== pa) return pb - pa;
      if (b.resolutionRank !== a.resolutionRank) return b.resolutionRank - a.resolutionRank;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });

  setCached(cache, cacheKey, items, LIBRARY_TTL_MS);
  return items;
}

export async function getDebridlinkAccountStatus(
  bypassCache = false,
): Promise<DebridlinkAccountStatus> {
  if (!isDebridlinkConfigured()) {
    return {
      configured: false,
      reachable: false,
      message: 'Dodaj zmienną środowiskową DEBRIDLINK_API_KEY na serwerze (np. w Render → Environment).',
      accountType: null,
      planLabel: 'Brak klucza',
      isPremium: false,
      premiumExpiresAt: null,
      points: 0,
      accountHint: null,
      activeTorrentsCount: 0,
      plReadyCount: 0,
    };
  }

  const cacheKey = 'dl:status';
  if (!bypassCache) {
    const cached = getCached(cache, cacheKey) as DebridlinkAccountStatus | null;
    if (cached) return cached;
  }

  try {
    const [infoRes, library] = await Promise.all([
      debridlinkFetchJson<{
        success?: boolean;
        value?: {
          email?: string;
          accountType?: number;
          premiumLeft?: number;
          pts?: number;
        };
      }>('/account/infos'),
      getDebridlinkLibrary(bypassCache).catch(() => [] as DebridlinkTorrentItem[]),
    ]);

    const val = infoRes?.value || {};
    const accountType = typeof val.accountType === 'number' ? val.accountType : null;
    const premiumLeftSec = Number(val.premiumLeft || 0);
    const isPremium = accountType === 2 || premiumLeftSec > 0;
    const premiumExpiresAt =
      premiumLeftSec > 0 ? new Date(Date.now() + premiumLeftSec * 1000).toISOString() : null;

    const status: DebridlinkAccountStatus = {
      configured: true,
      reachable: true,
      message: isPremium
        ? `Połączono z Debrid-Link (${planLabelFromType(accountType)}).`
        : 'Połączono z Debrid-Link (plan darmowy lub wygasły).',
      accountType,
      planLabel: planLabelFromType(accountType),
      isPremium,
      premiumExpiresAt,
      points: Number(val.pts || 0),
      accountHint: val.email ? maskEmail(val.email) : null,
      activeTorrentsCount: library.length,
      plReadyCount: library.filter((i) => i.polishTag !== 'none').length,
    };
    setCached(cache, cacheKey, status, STATUS_TTL_MS);
    return status;
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      message: err instanceof Error ? err.message : 'Nie udało się połączyć z API Debrid-Link.',
      accountType: null,
      planLabel: 'Błąd połączenia',
      isPremium: false,
      premiumExpiresAt: null,
      points: 0,
      accountHint: null,
      activeTorrentsCount: 0,
      plReadyCount: 0,
    };
  }
}

export async function addDebridlinkMagnet(
  rawMagnet: string,
): Promise<{ torrentId: string | null; hash: string; detail: string }> {
  const hash = parseMagnetInfoHash(rawMagnet);
  if (!hash) {
    throw new Error('Podaj poprawny link magnet (zaczynający się od magnet:?xt=urn:btih:...).');
  }
  const data = await debridlinkFetchJson<{
    success?: boolean;
    value?: { id?: string; name?: string };
    error?: string;
  }>('/seedbox/add', {
    method: 'POST',
    body: {
      url: rawMagnet.trim(),
      async: true,
    },
  });
  if (data && data.success === false) {
    throw new Error(data.error || 'Debrid-Link odrzucił ten link magnet.');
  }
  clearDebridlinkCaches();
  return {
    torrentId: data?.value?.id ? String(data.value.id) : null,
    hash,
    detail: data?.value?.name
      ? `Dodano do chmury Debrid-Link: ${data.value.name}`
      : 'Dodano link magnet do chmury Debrid-Link.',
  };
}

export async function deleteDebridlinkTorrent(torrentId: string): Promise<void> {
  const cleanId = torrentId.trim();
  if (!isSafeDebridlinkId(cleanId)) {
    throw new Error('Nieprawidłowy identyfikator torrenta.');
  }
  await debridlinkFetchJson(`/seedbox/${encodeURIComponent(cleanId)}/remove`, {
    method: 'DELETE',
  });
  clearDebridlinkCaches();
}

export async function getDebridlinkStreamUrl(torrentId: string, fileId: string): Promise<string> {
  if (!isSafeDebridlinkId(torrentId) || !isSafeDebridlinkId(fileId)) {
    throw new Error('Nieprawidłowe parametry strumienia Debrid-Link.');
  }
  const cacheKey = `${torrentId}:${fileId}`;
  const cached = getCached(streamUrlCache, cacheKey);
  if (cached) return assertHttpsUrl(cached);

  await getDebridlinkLibrary(true);
  const refreshed = getCached(streamUrlCache, cacheKey);
  if (!refreshed) {
    throw new Error('Plik w Debrid-Link nie ma jeszcze gotowego linku do odtwarzania.');
  }
  return assertHttpsUrl(refreshed);
}

export async function searchDebridlinkLibrary(params: {
  query: string;
  season?: number | null;
  episode?: number | null;
}): Promise<DebridlinkStreamMatch[]> {
  if (!isDebridlinkConfigured()) return [];
  const q = params.query.trim().toLowerCase();
  if (!q) return [];
  const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) return [];

  const library = await getDebridlinkLibrary();
  const matches: DebridlinkStreamMatch[] = [];

  for (const item of library) {
    if (!item.videoFiles.length) continue;
    const itemLower = item.name.toLowerCase();
    const itemMatches = tokens.every((t) => itemLower.includes(t));

    for (const vf of item.videoFiles) {
      const fileLower = `${itemLower} ${vf.shortName.toLowerCase()}`;
      if (!itemMatches && !tokens.every((t) => fileLower.includes(t))) continue;
      if (params.season && params.episode) {
        if (vf.season !== null && vf.season !== params.season) continue;
        if (vf.episode !== null && vf.episode !== params.episode) continue;
      }
      const pl = detectPolishTags(`${item.name} ${vf.shortName}`, item.hasPolishSubtitleFile);
      const qual = detectQualityInfo(`${item.name} ${vf.shortName}`);
      matches.push({
        torrentId: item.id,
        fileId: vf.id,
        hash: item.hash,
        title: item.name,
        fileName: vf.shortName,
        sizeBytes: vf.sizeBytes || item.sizeBytes,
        polishTag: pl.primary,
        polishLabel: pl.label,
        qualityLabel: qual.label,
        resolutionRank: qual.rank,
        hasPolishSubtitleFile: item.hasPolishSubtitleFile,
        season: vf.season,
        episode: vf.episode,
      });
    }
  }

  return matches.sort((a, b) => {
    const pa = POLISH_PRIORITY[a.polishTag];
    const pb = POLISH_PRIORITY[b.polishTag];
    if (pb !== pa) return pb - pa;
    return b.resolutionRank - a.resolutionRank;
  });
}
