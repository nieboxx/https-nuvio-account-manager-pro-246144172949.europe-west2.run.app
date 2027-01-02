import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { and, asc, desc, eq, ilike, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import {
  accounts,
  addonTokens,
  appSettings,
  channelGroupPrefs,
  iptvChannels,
  iptvFavorites,
  iptvPlaylists,
  proxiedAddons,
  tmdbCustomLists,
  vodEpisodes,
  vodItems,
  vodLibraries,
} from '../../src/db/schema.ts';
import type {
  AccountRecord,
  AddonTokenRecord,
  IptvChannelRecord,
  ProxiedAddonRecord,
  TmdbCustomListRecord,
  VodItemRecord,
} from '../../src/db/schema.ts';
import type { NuvioTVAdapter } from '../integrations/nuvioAdapter.ts';
import { SlidingWindowRateLimiter, hashApiKey, isPrivateOrLoopbackHost, validateExternalHttpsUrl } from '../security.ts';

function safeDecodeParam(value: unknown): string {
  const raw = String(value ?? '');
  try {
    return decodeURIComponent(raw);
  } catch {
    return '';
  }
}

function sanitizeSafeMediaContentType(rawHeader: string | null, filename: string): string {
  const base = (rawHeader || '').split(';')[0]?.trim().toLowerCase() || '';
  if (base.startsWith('video/') || base.startsWith('audio/') || base === 'application/octet-stream') {
    return base;
  }
  return guessVideoContentType(filename);
}

function sanitizeDispositionFilename(filename: string): string {
  const clean = filename.replace(/[\r\n"\\/;]/g, '_').replace(/[^\x20-\x7E]/g, '_').trim();
  return clean.slice(0, 120) || 'video.mp4';
}
import { processExpiredAccounts } from '../services/expirationService.ts';
import { buildM3uExport } from '../services/iptvParser.ts';
import {
  formatEpgFullDescription,
  formatEpgShortSummary,
  getEpgScheduleMap,
  getRawXmltv,
  type ChannelEpgSchedule,
} from '../services/epgService.ts';
import {
  BUILT_IN_TMDB_CATALOGS,
  fetchTmdbCatalog,
  fetchTmdbCustomList,
  fetchTmdbMeta,
  findTmdbMatchForRelease,
  getTmdbGenres,
  isTmdbConfigured,
  type TmdbCatalogKind,
} from '../services/tmdbService.ts';
import {
  buildTorboxM3uPlaylist,
  cleanDisplayTitleWithoutTags,
  formatBytesPl,
  getTorboxLibrary,
  getTorboxStreamRedirectUrl,
  isTorboxConfigured,
  isValidInfoHash,
  resolveAndPlayByHash,
  searchTorboxCombined,
  type TorboxM3uCategory,
  type TorboxTorrentItem,
} from '../services/torboxService.ts';
import {
  computeTorboxListLockStatus,
  loadTorboxListLock,
} from '../services/torboxLockService.ts';
import {
  buildJellyfinM3uPlaylist,
  fetchJellyfinServerPreview,
  getJellyfinImageAuth,
  loadJellyfinServers,
  resolveJellyfinPlayback,
  type JellyfinM3uScope,
  type JellyfinMediaEntry,
} from '../services/jellyfinService.ts';
import { Readable } from 'node:stream';
import {
  decodeWebdavPathId,
  encodeWebdavPathId,
  fetchWebdavStreamResponse,
  formatBytesPl as formatWebdavBytes,
  guessVideoContentType,
  listWebdavVideosRecursive,
  loadWebdavServers,
} from '../services/webdavService.ts';
import {
  getOpenSubtitleDownloadLink,
  isOpenSubtitlesConfigured,
  searchPolishSubtitles,
} from '../services/subtitlesService.ts';
import { fetchTraktList, isTraktConfigured } from '../services/traktService.ts';
import {
  getDebridlinkLibrary,
  getDebridlinkStreamUrl,
  isDebridlinkConfigured,
  searchDebridlinkLibrary,
  type DebridlinkTorrentItem,
} from '../services/debridlinkService.ts';
import { recordAddonUsageAndCheckLimit } from '../services/usageService.ts';
import { recordAccountWatchEvent } from '../services/watchHistoryService.ts';
import { getBannerPng, getLogoPng, getPosterPng } from './addonPng.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PROXY_RESPONSE_BYTES = 10 * 1024 * 1024;
const ALLOWED_PROXY_RESOURCES = new Set(['catalog', 'meta', 'stream', 'subtitles', 'addon_catalog']);

export function validateUpstreamManifestUrl(rawUrl: string): {
  valid: boolean;
  reason?: string;
  manifestUrl?: string;
  upstreamBaseUrl?: string;
  upstreamSearch?: string;
  host?: string;
} {
  let trimmed = rawUrl.trim();
  if (/^stremio:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed.slice('stremio://'.length)}`;
  }
  if (trimmed.includes('..') || trimmed.includes('\\')) {
    return { valid: false, reason: 'Ścieżka adresu dodatku zawiera niedozwolone znaki.' };
  }
  const check = validateExternalHttpsUrl(trimmed);
  if (!check.valid || !check.url) {
    return { valid: false, reason: check.reason || 'Podaj poprawny publiczny adres HTTPS.' };
  }
  const parsed = check.url;
  if (parsed.username || parsed.password || parsed.hash) {
    return { valid: false, reason: 'Adres dodatku nie może zawierać danych logowania ani fragmentu #.' };
  }
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (!pathname.endsWith('/manifest.json')) {
    pathname = pathname.replace(/\/configure$/i, '').replace(/\/+$/, '');
    pathname = `${pathname}/manifest.json`;
  }
  const manifestUrl = `${parsed.protocol}//${parsed.host}${pathname}${parsed.search}`;
  const basePath = pathname.slice(0, -'/manifest.json'.length).replace(/\/+$/, '');
  const upstreamBaseUrl = `${parsed.protocol}//${parsed.host}${basePath}`;
  return {
    valid: true,
    manifestUrl,
    upstreamBaseUrl,
    upstreamSearch: parsed.search || '',
    host: parsed.hostname,
  };
}

function encodeStremioPathSegment(segment: string): string {
  // Stremio/AIOStreams expect literal ':' in series/episode IDs (e.g. tt1234567:1:2)
  return encodeURIComponent(segment).replaceAll('%3A', ':');
}

function safeUpstreamHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return 'unknown';
  }
}

export async function fetchUpstreamJson(
  url: string,
  timeoutMs = 12_000,
): Promise<{
  ok: boolean;
  status?: number;
  data?: unknown;
  error?: string;
  latencyMs: number;
}> {
  const started = Date.now();
  const maxRedirects = 3;
  let currentUrl = url;

  try {
    let response: globalThis.Response | null = null;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const elapsed = Date.now() - started;
      const remainingMs = timeoutMs - elapsed;
      if (remainingMs <= 250) {
        return {
          ok: false,
          status: 504,
          latencyMs: elapsed,
          error: 'Przekroczono limit czasu odpowiedzi serwera źródłowego.',
        };
      }

      response = await fetch(currentUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json, */*',
          'Accept-Language': 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7',
          'User-Agent': 'Mozilla/5.0 (compatible; Stremio/4.4)',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(remainingMs),
      });

      if (
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308
      ) {
        const location = response.headers.get('location');
        if (!location || hop === maxRedirects) {
          return {
            ok: false,
            status: 502,
            latencyMs: Date.now() - started,
            error: 'Serwer źródłowy zwrócił zbyt wiele przekierowań.',
          };
        }
        let resolvedNext = '';
        try {
          resolvedNext = new URL(location, currentUrl).toString();
        } catch {
          return {
            ok: false,
            status: 502,
            latencyMs: Date.now() - started,
            error: 'Nieprawidłowy adres przekierowania serwera źródłowego.',
          };
        }
        const redirectCheck = validateExternalHttpsUrl(resolvedNext);
        if (!redirectCheck.valid || !redirectCheck.url) {
          return {
            ok: false,
            status: 502,
            latencyMs: Date.now() - started,
            error: 'Zablokowano niebezpieczne przekierowanie serwera źródłowego.',
          };
        }
        currentUrl = redirectCheck.url.toString();
        continue;
      }

      break;
    }

    const latencyMs = Date.now() - started;
    if (!response) {
      return { ok: false, status: 502, latencyMs, error: 'Brak odpowiedzi z serwera źródłowego.' };
    }

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        latencyMs,
        error: `Serwer źródłowy odpowiedział kodem HTTP ${response.status}.`,
      };
    }

    const contentLength = Number.parseInt(response.headers.get('content-length') || '0', 10);
    if (Number.isFinite(contentLength) && contentLength > MAX_PROXY_RESPONSE_BYTES) {
      return {
        ok: false,
        status: 502,
        latencyMs,
        error: 'Odpowiedź serwera źródłowego przekracza limit 10 MB.',
      };
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return { ok: false, status: 502, latencyMs, error: 'Brak treści w odpowiedzi serwera źródłowego.' };
    }
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_PROXY_RESPONSE_BYTES) {
          await reader.cancel();
          return {
            ok: false,
            status: 502,
            latencyMs,
            error: 'Odpowiedź serwera źródłowego przekracza limit 10 MB.',
          };
        }
        chunks.push(value);
      }
    }

    const text = Buffer.concat(chunks).toString('utf8');
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        ok: false,
        status: 502,
        latencyMs,
        error: 'Serwer źródłowy nie zwrócił poprawnego JSON.',
      };
    }

    return { ok: true, status: response.status, data, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - started;
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return { ok: false, status: 504, latencyMs, error: 'Przekroczono limit czasu odpowiedzi serwera źródłowego.' };
    }
    return { ok: false, status: 502, latencyMs, error: 'Nie udało się połączyć z serwerem źródłowym dodatku.' };
  }
}

function isSafePathSegment(segment: string): boolean {
  if (!segment || segment.length > 300) return false;
  if (segment.includes('..') || segment.includes('\\') || segment.includes('\0') || segment.startsWith('/')) {
    return false;
  }
  return true;
}

const torboxM3uPosterCache = new Map<string, { url: string; title: string; expiresAt: number }>();
const MAX_TORBOX_POSTER_CACHE = 800;

export function clearTorboxM3uPosterCache(): void {
  torboxM3uPosterCache.clear();
}

export async function resolveTorboxM3uPosters(
  items: TorboxTorrentItem[],
  fallbackPosterUrl: string,
): Promise<{
  posters: Record<number, string>;
  titles: Record<number, string>;
  matchedCount: number;
  eligibleCount: number;
}> {
  const posters: Record<number, string> = {};
  const titles: Record<number, string> = {};
  const now = Date.now();
  const pending: TorboxTorrentItem[] = [];
  let eligibleCount = 0;
  let matchedCount = 0;

  for (const item of items) {
    if (!item.downloadFinished && !item.cached) continue;
    if (item.videoFiles.length === 0) continue;
    eligibleCount += 1;
    const cacheKey = item.name.trim().toLowerCase();
    const cached = torboxM3uPosterCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      if (cached.url) matchedCount += 1;
      posters[item.id] = cached.url || fallbackPosterUrl;
      if (cached.title) titles[item.id] = cached.title;
    } else {
      pending.push(item);
    }
  }

  // Cap uncached lookups per request at 120 with concurrency 8 so large libraries stay fast
  const toLookup = pending.slice(0, 120);
  const batchSize = 8;
  for (let i = 0; i < toLookup.length; i += batchSize) {
    const batch = toLookup.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (item) => {
        const cacheKey = item.name.trim().toLowerCase();
        let match = await findTmdbMatchForRelease(item.name).catch(() => null);
        const firstVideo = item.videoFiles[0]?.shortName;
        if (!match && firstVideo && firstVideo !== item.name) {
          match = await findTmdbMatchForRelease(firstVideo).catch(() => null);
        }
        const posterUrl = match?.poster || '';
        const cleanTitle = match?.name?.trim() || '';
        if (torboxM3uPosterCache.size >= MAX_TORBOX_POSTER_CACHE) {
          const oldest = torboxM3uPosterCache.keys().next().value;
          if (oldest !== undefined) torboxM3uPosterCache.delete(oldest);
        }
        torboxM3uPosterCache.set(cacheKey, {
          url: posterUrl,
          title: cleanTitle,
          expiresAt: Date.now() + (posterUrl || cleanTitle ? 24 * 60 * 60 * 1000 : 5 * 60 * 1000),
        });
        if (posterUrl) matchedCount += 1;
        posters[item.id] = posterUrl || fallbackPosterUrl;
        if (cleanTitle) titles[item.id] = cleanTitle;
      }),
    );
  }

  for (const item of pending.slice(120)) {
    posters[item.id] = fallbackPosterUrl;
  }

  return { posters, titles, matchedCount, eligibleCount };
}

export async function resolveSavedAddonPublicUrl(db: AppDatabase): Promise<string | null> {
  try {
    const rows = await db
      .select({ addonPublicUrl: appSettings.addonPublicUrl })
      .from(appSettings)
      .where(eq(appSettings.id, 'default'))
      .limit(1);
    const saved = normalizePublicBaseUrl(rows[0]?.addonPublicUrl);
    if (saved) return saved;
  } catch (err) {
    console.error('[Nuvio] Nie udało się odczytać zapisanego adresu publicznego:', err);
  }
  return normalizePublicBaseUrl(process.env.ADDON_PUBLIC_URL);
}

export function normalizePublicBaseUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const pathname = parsed.pathname.replace(/\/+$/, '');
  if (pathname && pathname !== '') return null;
  return `${parsed.protocol}//${parsed.host}`;
}

export function isPrivateOrAuthGatedBaseUrl(baseUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return true;
  }
  const host = parsed.hostname.toLowerCase();
  // AI Studio dev preview URLs redirect external clients to Google login (302 HTML)
  if (/^ais-dev-.*\.run\.app$/.test(host)) return true;
  return isPrivateOrLoopbackHost(host);
}

export function buildAddonBaseUrl(
  req: Request,
  overrideBaseUrl?: string | null,
  savedPublicUrl?: string | null,
): string {
  const normalizedOverride = normalizePublicBaseUrl(overrideBaseUrl);
  if (normalizedOverride) return normalizedOverride;

  const normalizedSaved = normalizePublicBaseUrl(savedPublicUrl);
  if (normalizedSaved) return normalizedSaved;

  const envPublic = normalizePublicBaseUrl(process.env.ADDON_PUBLIC_URL);
  if (envPublic) return envPublic;

  const protoHeader = req.headers['x-forwarded-proto'];
  const proto =
    typeof protoHeader === 'string' && protoHeader.split(',')[0]?.trim()
      ? protoHeader.split(',')[0]!.trim()
      : req.protocol;
  const host = req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function buildBlockedProxyMeta(account: AccountRecord, proxyName: string, baseUrl: string, type: string) {
  const isSuspended = account.status === 'suspended';
  const title = isSuspended ? `Konto zablokowane — ${proxyName}` : `Abonament wygasł — ${proxyName}`;
  const poster = isSuspended ? `${baseUrl}/addon/poster-blocked.png` : `${baseUrl}/addon/poster-expired.png`;
  const description = isSuspended
    ? `Dostęp do dodatku „${proxyName}” został zablokowany przez administratora.`
    : `Abonament konta ${account.login} wygasł (${formatDatePl(account.endDate)}). Dostęp do dodatku „${proxyName}” został automatycznie wstrzymany — odnów abonament, aby przywrócić odtwarzanie.`;
  return {
    id: `nmp-blocked-${account.status}`,
    type: type || 'movie',
    name: title,
    poster,
    posterShape: 'poster',
    background: `${baseUrl}/addon/banner.png`,
    description,
    releaseInfo: isSuspended ? 'ZABLOKOWANE' : 'WYGASŁO',
  };
}

function formatRemainingPl(endDateIso: string, status: string): string {
  if (status === 'suspended') return 'Konto zablokowane przez administratora';
  const diffMs = Date.parse(endDateIso) - Date.now();
  if (status === 'expired' || !Number.isFinite(diffMs) || diffMs <= 0) {
    return 'Abonament wygasł';
  }
  const totalSec = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const dayWord = days === 1 ? 'dzień' : 'dni';
  return `${days} ${dayWord}, ${hours} godz., ${minutes} min.`;
}

function formatRemainingShortPl(endDateIso: string, status: string): string {
  if (status === 'suspended') return 'ZABLOKOWANE';
  const diffMs = Date.parse(endDateIso) - Date.now();
  if (status === 'expired' || !Number.isFinite(diffMs) || diffMs <= 0) {
    return 'WYGASŁO';
  }
  const totalMin = Math.floor(diffMs / 60000);
  if (totalMin < 1) return '< 1 min';
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const minutes = totalMin % 60;
  if (days > 0) {
    const dayWord = days === 1 ? 'dzień' : 'dni';
    return hours > 0 ? `${days} ${dayWord}, ${hours} godz.` : `${days} ${dayWord}`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours} godz., ${minutes} min` : `${hours} godz.`;
  }
  return `${minutes} min`;
}

function formatDatePl(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('pl-PL', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

function statusTitlePl(account: AccountRecord): string {
  if (account.status === 'suspended') return 'ZABLOKOWANE';
  const diffMs = Date.parse(account.endDate) - Date.now();
  if (account.status === 'expired' || diffMs <= 0) return 'WYGASŁE';
  if (diffMs <= 7 * DAY_MS) return 'KOŃCZY SIĘ';
  return 'AKTYWNE';
}

export function buildAccountManifest(account: AccountRecord, baseUrl: string, tokenPrefix: string) {
  const statusLabel = statusTitlePl(account);
  const remaining = formatRemainingPl(account.endDate, account.status);
  const shortRemaining = formatRemainingShortPl(account.endDate, account.status);
  const safeIdSuffix = tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'user';

  return {
    id: `pro.nuvio.manager.${safeIdSuffix}`,
    version: '1.0.0',
    name: `Nuvio (${shortRemaining})`,
    description: `Konto: ${account.login} · ID: ${account.accountId} · Status: ${statusLabel} · Pozostało: ${remaining} · Koniec: ${formatDatePl(account.endDate)}`,
    logo: `${baseUrl}/addon/logo.png`,
    background: `${baseUrl}/addon/banner.png`,
    resources: ['catalog', 'meta'],
    types: ['movie'],
    idPrefixes: ['nmp:'],
    catalogs: [
      {
        type: 'movie',
        id: 'nmp-status',
        name:
          account.status === 'active' && Date.parse(account.endDate) > Date.now()
            ? `Pozostały czas: ${shortRemaining}`
            : `Status abonamentu: ${statusLabel}`,
      },
    ],
    behaviorHints: {
      configurable: false,
      configurationRequired: false,
    },
  };
}

export function buildStatusCardMeta(account: AccountRecord, baseUrl: string) {
  const statusLabel = statusTitlePl(account);
  const remaining = formatRemainingPl(account.endDate, account.status);
  const shortRemaining = formatRemainingShortPl(account.endDate, account.status);
  const endText = formatDatePl(account.endDate);
  const startText = formatDatePl(account.startDate);
  const metaId = `nmp:status:${account.id}`;

  const diffMs = Date.parse(account.endDate) - Date.now();
  const isLiveActive = account.status === 'active' && Number.isFinite(diffMs) && diffMs > 0;
  const posterPng =
    account.status === 'suspended'
      ? `${baseUrl}/addon/poster-blocked.png`
      : account.status === 'expired' || diffMs <= 0
        ? `${baseUrl}/addon/poster-expired.png`
        : diffMs <= 7 * DAY_MS
          ? `${baseUrl}/addon/poster-expiring.png`
          : `${baseUrl}/addon/poster-active.png`;

  return {
    id: metaId,
    type: 'movie',
    name: isLiveActive
      ? `Pozostało: ${shortRemaining} (${account.login})`
      : `${statusLabel} (${account.login})`,
    poster: posterPng,
    posterShape: 'poster',
    background: `${baseUrl}/addon/banner.png`,
    description: [
      `Login: ${account.login}`,
      `Identyfikator konta: ${account.accountId}`,
      `Status: ${statusLabel}`,
      `Pozostały czas: ${remaining}`,
      `Data rozpoczęcia: ${startText}`,
      `Data zakończenia: ${endText}`,
      account.status === 'expired'
        ? 'Twój abonament wygasł. Skontaktuj się z administratorem, aby przedłużyć dostęp.'
        : account.status === 'suspended'
          ? 'Twoje konto zostało tymczasowo zablokowane przez administratora.'
          : 'Twój abonament jest aktywny.',
    ].join('\n'),
    releaseInfo: `${account.accountId}`,
    genres: [statusLabel, 'Nuvio Manager PRO'],
    behaviorHints: {
      defaultVideoId: metaId,
    },
  };
}

export function buildIptvManifest(
  account: Pick<AccountRecord, 'login' | 'status' | 'endDate'> | null,
  baseUrl: string,
  tokenPrefix: string,
  groups: string[],
  totalChannels: number,
  favoritesCount = 0,
) {
  const safeIdSuffix = tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'iptv';
  const cleanGroups = Array.from(new Set(groups.map((g) => g.trim()).filter(Boolean))).slice(0, 60);

  if (account) {
    const isSuspended = account.status === 'suspended';
    const isActive = account.status === 'active' && Date.parse(account.endDate) > Date.now();
    if (!isActive) {
      return {
        id: `pro.nuvio.iptv.${safeIdSuffix}.blocked`,
        version: '1.0.0',
        name: isSuspended ? '[ZABLOKOWANE] Nuvio IPTV' : '[WYGASŁO] Nuvio IPTV',
        description: isSuspended
          ? 'Dostęp do telewizji IPTV został zablokowany przez administratora.'
          : `Abonament konta ${account.login} wygasł (${formatDatePl(account.endDate)}). Odnów dostęp, aby przywrócić kanały na żywo.`,
        logo: `${baseUrl}/addon/logo.png`,
        background: `${baseUrl}/addon/banner.png`,
        resources: ['catalog', 'meta', 'stream'],
        types: ['tv'],
        idPrefixes: ['niptv:'],
        catalogs: [
          {
            type: 'tv',
            id: 'niptv-all',
            name: isSuspended ? 'IPTV zablokowane' : 'IPTV wygasłe',
          },
        ],
      };
    }
  }

  const shortRemaining = account ? formatRemainingShortPl(account.endDate, account.status) : 'Podgląd';
  const fullRemaining = account ? formatRemainingPl(account.endDate, account.status) : 'Aktywny podgląd';
  const extraDefs = [
    { name: 'search', isRequired: false },
    { name: 'skip', isRequired: false },
    ...(cleanGroups.length > 0 ? [{ name: 'genre', isRequired: false, options: cleanGroups }] : []),
  ];

  return {
    id: `pro.nuvio.iptv.${safeIdSuffix}`,
    version: '1.0.0',
    name: `Nuvio IPTV • ${shortRemaining}`,
    description: account
      ? `Telewizja na żywo (${totalChannels} kanałów). Pozostało: ${fullRemaining} (do ${formatDatePl(account.endDate)}).`
      : `Telewizja na żywo (${totalChannels} kanałów) dla aplikacji Nuvio TV.`,
    logo: `${baseUrl}/addon/logo.png`,
    background: `${baseUrl}/addon/banner.png`,
    resources: ['catalog', 'meta', 'stream'],
    types: ['tv'],
    idPrefixes: ['niptv:'],
    catalogs: [
      ...(favoritesCount > 0
        ? [
            {
              type: 'tv',
              id: 'niptv-fav',
              name: '★ Ulubione kanały',
              extra: [
                { name: 'search', isRequired: false },
                { name: 'skip', isRequired: false },
              ],
            },
          ]
        : []),
      {
        type: 'tv',
        id: 'niptv-all',
        name: 'Wszystkie kanały IPTV',
        extra: extraDefs,
      },
      ...cleanGroups.slice(0, 12).map((group, idx) => ({
        type: 'tv',
        id: `niptv-g-${idx}`,
        name: group,
        extra: [
          { name: 'search', isRequired: false },
          { name: 'skip', isRequired: false },
        ],
      })),
    ],
    behaviorHints: {
      configurable: false,
      configurationRequired: false,
    },
  };
}

function buildIptvChannelMeta(
  channel: Pick<IptvChannelRecord, 'id' | 'name' | 'groupTitle' | 'logoUrl' | 'tvgId'>,
  baseUrl: string,
  includeDetails = false,
  epgSchedule?: ChannelEpgSchedule | null,
) {
  const metaId = `niptv:${channel.id}`;
  const poster = channel.logoUrl || `${baseUrl}/addon/poster-active.png`;
  const logo = channel.logoUrl || `${baseUrl}/addon/logo.png`;
  const epgSummary = includeDetails
    ? formatEpgFullDescription(epgSchedule)
    : formatEpgShortSummary(epgSchedule);
  return {
    id: metaId,
    type: 'tv',
    name: channel.name,
    poster,
    logo,
    posterShape: 'square',
    background: `${baseUrl}/addon/banner.png`,
    genres: [channel.groupTitle || 'Ogólne'],
    description: includeDetails
      ? [
          ...(epgSummary ? [epgSummary, ''] : []),
          `Kanał na żywo: ${channel.name}`,
          `Kategoria: ${channel.groupTitle || 'Ogólne'}`,
          ...(channel.tvgId ? [`ID EPG: ${channel.tvgId}`] : []),
          'Kliknij Odtwórz, aby uruchomić transmisję.',
        ].join('\n')
      : epgSummary
        ? `${channel.groupTitle || 'Ogólne'} · Na żywo\n${epgSummary}`
        : `${channel.groupTitle || 'Ogólne'} · Na żywo`,
    ...(includeDetails ? { behaviorHints: { defaultVideoId: metaId } } : {}),
  };
}

export function buildVodManifest(
  account: Pick<AccountRecord, 'login' | 'status' | 'endDate'> | null,
  baseUrl: string,
  tokenPrefix: string,
  movieGenres: string[],
  seriesGenres: string[],
  movieCount: number,
  seriesCount: number,
) {
  const safeIdSuffix = tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'vod';
  const cleanMovieGenres = Array.from(new Set(movieGenres.map((g) => g.trim()).filter(Boolean))).slice(0, 60);
  const cleanSeriesGenres = Array.from(new Set(seriesGenres.map((g) => g.trim()).filter(Boolean))).slice(0, 60);

  if (account) {
    const isSuspended = account.status === 'suspended';
    const isActive = account.status === 'active' && Date.parse(account.endDate) > Date.now();
    if (!isActive) {
      return {
        id: `pro.nuvio.vod.${safeIdSuffix}.blocked`,
        version: '1.0.0',
        name: isSuspended ? '[ZABLOKOWANE] Nuvio VOD' : '[WYGASŁO] Nuvio VOD',
        description: isSuspended
          ? 'Dostęp do biblioteki filmów i seriali VOD został zablokowany przez administratora.'
          : `Abonament konta ${account.login} wygasł (${formatDatePl(account.endDate)}). Odnów dostęp, aby oglądać filmy i seriale VOD.`,
        logo: `${baseUrl}/addon/logo.png`,
        background: `${baseUrl}/addon/banner.png`,
        resources: ['catalog', 'meta', 'stream'],
        types: ['movie', 'series'],
        idPrefixes: ['nvod:'],
        catalogs: [
          {
            type: 'movie',
            id: 'nvod-movies',
            name: isSuspended ? 'VOD zablokowane' : 'VOD wygasłe',
          },
        ],
      };
    }
  }

  const shortRemaining = account ? formatRemainingShortPl(account.endDate, account.status) : 'Podgląd';
  const fullRemaining = account ? formatRemainingPl(account.endDate, account.status) : 'Aktywny podgląd';
  const catalogs: Array<Record<string, unknown>> = [];

  if (movieCount > 0 || !account || seriesCount === 0) {
    catalogs.push({
      type: 'movie',
      id: 'nvod-movies',
      name: 'Filmy VOD',
      extra: [
        { name: 'search', isRequired: false },
        { name: 'skip', isRequired: false },
        ...(cleanMovieGenres.length > 0 ? [{ name: 'genre', isRequired: false, options: cleanMovieGenres }] : []),
      ],
    });
  }
  if (seriesCount > 0 || !account) {
    catalogs.push({
      type: 'series',
      id: 'nvod-series',
      name: 'Seriale VOD',
      extra: [
        { name: 'search', isRequired: false },
        { name: 'skip', isRequired: false },
        ...(cleanSeriesGenres.length > 0 ? [{ name: 'genre', isRequired: false, options: cleanSeriesGenres }] : []),
      ],
    });
  }

  return {
    id: `pro.nuvio.vod.${safeIdSuffix}`,
    version: '1.0.0',
    name: `Nuvio VOD • ${shortRemaining}`,
    description: account
      ? `Filmy (${movieCount}) i seriale (${seriesCount}) VOD. Pozostało: ${fullRemaining} (do ${formatDatePl(account.endDate)}).`
      : `Biblioteka VOD (${movieCount} filmów, ${seriesCount} seriali) dla aplikacji Nuvio TV.`,
    logo: `${baseUrl}/addon/logo.png`,
    background: `${baseUrl}/addon/banner.png`,
    resources: ['catalog', 'meta', 'stream'],
    types: ['movie', 'series'],
    idPrefixes: ['nvod:'],
    catalogs,
    behaviorHints: {
      configurable: false,
      configurationRequired: false,
    },
  };
}

function buildVodMetaSummary(
  item: Pick<
    VodItemRecord,
    | 'id'
    | 'type'
    | 'title'
    | 'groupTitle'
    | 'genres'
    | 'description'
    | 'posterUrl'
    | 'year'
    | 'rating'
    | 'imdbId'
    | 'director'
    | 'castList'
    | 'audioInfo'
    | 'videoInfo'
    | 'durationSec'
  >,
  baseUrl: string,
) {
  const isSeries = item.type === 'series';
  const metaId = isSeries ? `nvod:s:${item.id}` : `nvod:m:${item.id}`;
  const poster = item.posterUrl || `${baseUrl}/addon/poster-active.png`;
  const genres = item.genres
    ? item.genres
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean)
    : item.groupTitle
      ? [item.groupTitle]
      : [];

  return {
    id: metaId,
    type: isSeries ? 'series' : 'movie',
    name: item.title,
    poster,
    posterShape: 'poster',
    background: poster,
    genres,
    releaseInfo: item.year || undefined,
    imdbRating: item.rating || undefined,
    description: item.description || `${item.groupTitle || 'VOD'}${item.year ? ` (${item.year})` : ''}`,
    runtime: item.durationSec > 0 ? `${Math.round(item.durationSec / 60)} min` : undefined,
  };
}

function parseStremioExtra(extraRaw: string): { search: string; genre: string; skip: number } {
  const out = { search: '', genre: '', skip: 0 };
  if (!extraRaw) return out;
  for (const part of extraRaw.split('&')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx);
    const val = part.slice(eqIdx + 1);
    let decoded = val;
    try {
      decoded = decodeURIComponent(val.replaceAll('+', ' '));
    } catch {
      decoded = val;
    }
    if (key === 'search') out.search = decoded.trim().slice(0, 80);
    else if (key === 'genre') out.genre = decoded.trim().slice(0, 80);
    else if (key === 'skip') {
      const n = Number.parseInt(decoded, 10);
      if (Number.isFinite(n) && n > 0) out.skip = n;
    }
  }
  return out;
}

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <rect width="256" height="256" rx="44" fill="#09101D"/>
  <rect x="8" y="8" width="240" height="240" rx="38" fill="none" stroke="#2563EB" stroke-width="6" stroke-opacity="0.65"/>
  <path d="M58 180V76L134 180V76" fill="none" stroke="#3B82F6" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M166 88L204 128L166 168" fill="none" stroke="#60A5FA" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

const BANNER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#060A12"/>
      <stop offset="55%" stop-color="#0B162C"/>
      <stop offset="100%" stop-color="#0F2654"/>
    </linearGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#bg)"/>
  <circle cx="1050" cy="180" r="280" fill="#2563EB" fill-opacity="0.12"/>
  <text x="80" y="340" font-family="system-ui, sans-serif" font-size="60" font-weight="700" fill="#E6ECF5">Nuvio Account Manager PRO</text>
  <text x="80" y="400" font-family="system-ui, sans-serif" font-size="28" fill="#93C5FD">Status abonamentu i monitorowanie dostępu</text>
</svg>`;

function buildPosterSvg(headline: string, subtitle: string, accent: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
    <defs>
      <linearGradient id="pbg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0B1323"/>
        <stop offset="100%" stop-color="#060A12"/>
      </linearGradient>
    </defs>
    <rect width="400" height="600" fill="url(#pbg)"/>
    <rect x="20" y="20" width="360" height="560" rx="24" fill="none" stroke="${accent}" stroke-width="4" stroke-opacity="0.7"/>
    <path d="M136 250V170L196 250V170" fill="none" stroke="#3B82F6" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M222 180L258 210L222 240" fill="none" stroke="#60A5FA" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="200" y="340" text-anchor="middle" font-family="system-ui, sans-serif" font-size="36" font-weight="700" fill="${accent}">${headline}</text>
    <text x="200" y="388" text-anchor="middle" font-family="system-ui, sans-serif" font-size="20" fill="#CBD5E1">${subtitle}</text>
    <text x="200" y="520" text-anchor="middle" font-family="system-ui, sans-serif" font-size="16" fill="#64748B">Nuvio Manager PRO</text>
  </svg>`;
}

interface AddonRouterDeps {
  db: AppDatabase;
  nuvioAdapter: NuvioTVAdapter;
}

type AddonRequest = Request & { addonAccount?: AccountRecord; addonToken?: AddonTokenRecord };

export function createAddonRouter({ db, nuvioAdapter }: AddonRouterDeps) {
  const router = express.Router();
  const limiter = new SlidingWindowRateLimiter(300, 60 * 1000);
  const invalidTokenLimiter = new SlidingWindowRateLimiter(30, 60 * 1000);

  // Stremio / Nuvio addons MUST expose permissive CORS headers so TV/mobile clients can install them
  router.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Origin');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Type, Cache-Control');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Public PNG visual assets referenced by manifest.json (compatible with Android/TV/React Native loaders)
  router.get('/logo.png', (_req, res) => {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(getLogoPng());
  });

  router.get('/banner.png', (_req, res) => {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(getBannerPng());
  });

  router.get('/poster-active.png', (_req, res) => {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(getPosterPng('active'));
  });

  router.get('/poster-expiring.png', (_req, res) => {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(getPosterPng('expiring'));
  });

  router.get('/poster-expired.png', (_req, res) => {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(getPosterPng('expired'));
  });

  router.get('/poster-blocked.png', (_req, res) => {
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(getPosterPng('blocked'));
  });

  // Legacy SVG visual assets kept for backwards compatibility
  router.get('/logo.svg', (_req, res) => {
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(LOGO_SVG);
  });

  router.get('/banner.svg', (_req, res) => {
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(BANNER_SVG);
  });

  router.get('/poster-active.svg', (_req, res) => {
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(buildPosterSvg('AKTYWNE', 'Abonament opłacony', '#34D399'));
  });

  router.get('/poster-expired.svg', (_req, res) => {
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(buildPosterSvg('WYGASŁE', 'Odnów abonament', '#F87171'));
  });

  router.get('/poster-blocked.svg', (_req, res) => {
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(buildPosterSvg('ZABLOKOWANE', 'Skontaktuj się z adminem', '#FBBF24'));
  });

  function escapeHtml(value: string): string {
    return value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  // Public landing page confirming the addon server is online
  router.get('/', async (req, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      const safeInstall = escapeHtml(`${baseUrl}/addon/<TOKEN_KONTA>/manifest.json`);
      const safeRootManifest = escapeHtml(`${baseUrl}/addon/manifest.json`);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`<!doctype html>
<html lang="pl">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Dodatek Nuvio — Nuvio Account Manager PRO</title>
    <style>
      *{box-sizing:border-box}
      body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#060A12;color:#E6ECF5;font-family:system-ui,-apple-system,sans-serif;padding:24px}
      .card{max-width:560px;width:100%;background:#0B1323;border:1px solid #1D2E4E;border-radius:16px;padding:28px}
      .head{display:flex;align-items:center;gap:14px;margin-bottom:18px}
      .head img{width:52px;height:52px;border-radius:12px}
      h1{margin:0;font-size:20px;line-height:1.25}
      .sub{margin:2px 0 0;font-size:13px;color:#94A3B8}
      p{font-size:14px;line-height:1.6;color:#CBD5E1;margin:12px 0}
      code{display:block;background:#060A12;border:1px solid #1D2E4E;border-radius:10px;padding:12px 14px;font-family:ui-monospace,monospace;font-size:12px;color:#93C5FD;word-break:break-all;margin:8px 0 16px}
      .status{font-size:13px;font-weight:600;color:#34D399;margin:0 0 12px}
      .actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}
      a.btn{display:inline-flex;align-items:center;justify-content:center;padding:10px 16px;border-radius:10px;text-decoration:none;font-size:13px;font-weight:600}
      a.primary{background:#2563EB;color:#fff}
      a.ghost{border:1px solid #1D2E4E;color:#CBD5E1}
    </style>
  </head>
  <body>
    <main class="card">
      <div class="head">
        <img src="/addon/logo.png" alt="Nuvio Manager PRO" />
        <div>
          <h1>Nuvio Account Manager PRO</h1>
          <p class="sub">Serwer dodatku Nuvio / Stremio v3</p>
        </div>
      </div>
      <p class="status">Serwer dodatku działa poprawnie</p>
      <p>Aby zainstalować osobisty dodatek ze statusem abonamentu w aplikacji Nuvio (<strong>Ustawienia → Dodatki</strong>), wygeneruj prywatny link w panelu administratora:</p>
      <code>${safeInstall}</code>
      <p>Manifest konfiguracyjny (bez danych konta):</p>
      <code>${safeRootManifest}</code>
      <div class="actions">
        <a class="btn primary" href="/">Otwórz panel administratora</a>
        <a class="btn ghost" href="/addon/info">Status JSON</a>
      </div>
    </main>
  </body>
</html>`);
    } catch (err) {
      next(err);
    }
  });

  router.get('/configure', (_req, res) => {
    res.redirect(302, '/addon');
  });

  // Public configurable root manifest (no account data exposed)
  router.get('/manifest.json', async (req, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json({
        id: 'pro.nuvio.manager.hub',
        version: '1.0.0',
        name: 'Nuvio Account Manager PRO',
        description:
          'Aby zobaczyć status swojego abonamentu, wygeneruj osobisty link /addon/<TOKEN>/manifest.json w panelu administratora.',
        logo: `${baseUrl}/addon/logo.png`,
        background: `${baseUrl}/addon/banner.png`,
        resources: [],
        types: ['movie'],
        catalogs: [],
        behaviorHints: {
          configurable: true,
          configurationRequired: true,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/info', async (req, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.json({
        protocol: 'stremio-nuvio-addon-v3',
        status: 'ok',
        description:
          'Personalizowany dodatek Nuvio Account Manager PRO wyświetlający status abonamentu w aplikacji Nuvio.',
        installFormat: `${baseUrl}/addon/<TOKEN_KONTA>/manifest.json`,
        howToInstall: [
          'Wygeneruj osobisty link dodatku dla konta w panelu administratora (zakładka Dodatek Nuvio).',
          'Skopiuj adres zakończony na /manifest.json.',
          'W aplikacji Nuvio otwórz Ustawienia -> Dodatki (Addons) -> Dodaj dodatek i wklej link.',
        ],
      });
    } catch (err) {
      next(err);
    }
  });

  async function resolveAddonToken(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const rawToken = String(req.params.token || '').trim();
      if (!rawToken.startsWith('nad_') || rawToken.length < 24 || rawToken.length > 96) {
        res.status(404).json({ error: 'Nieprawidłowy lub nieaktywny link dodatku.' });
        return;
      }

      const ip =
        (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
        req.socket.remoteAddress ||
        'unknown';
      const tokenHash = hashApiKey(rawToken);
      const invalidKey = `invalid:${ip}`;
      const invalidCheck = invalidTokenLimiter.check(invalidKey);
      if (!invalidCheck.allowed) {
        res.setHeader('Retry-After', String(invalidCheck.retryAfterSec));
        res.status(429).json({ error: 'Zbyt wiele nieprawidłowych prób dostępu.' });
        return;
      }

      const rateKey = `${ip}:${tokenHash.slice(0, 16)}`;
      const check = limiter.check(rateKey);
      if (!check.allowed) {
        res.setHeader('Retry-After', String(check.retryAfterSec));
        res.status(429).json({ error: 'Zbyt wiele żądań do dodatku.' });
        return;
      }
      limiter.recordFailure(rateKey);

      const tokenRows = await db
        .select()
        .from(addonTokens)
        .where(eq(addonTokens.tokenHash, tokenHash))
        .limit(1);
      const tokenRow = tokenRows[0];

      if (!tokenRow || !tokenRow.isActive || tokenRow.revokedAt) {
        invalidTokenLimiter.recordFailure(invalidKey);
        res.status(404).json({ error: 'Link dodatku został unieważniony lub nie istnieje.' });
        return;
      }

      await processExpiredAccounts(db, nuvioAdapter, 'addon-sync');

      const accountRows = await db
        .select()
        .from(accounts)
        .where(eq(accounts.id, tokenRow.accountRefId))
        .limit(1);
      const account = accountRows[0];

      if (!account) {
        res.status(404).json({ error: 'Powiązane konto nie istnieje.' });
        return;
      }

      await db
        .update(addonTokens)
        .set({
          lastAccessedAt: new Date().toISOString(),
          accessCount: sql`${addonTokens.accessCount} + 1`,
        })
        .where(eq(addonTokens.id, tokenRow.id));

      req.addonToken = tokenRow;
      req.addonAccount = account;
      next();
    } catch (err) {
      next(err);
    }
  }

  // Installable Stremio/Nuvio manifest.json
  router.get('/:token/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      res.json(buildAccountManifest(req.addonAccount!, baseUrl, req.addonToken!.tokenPrefix));
    } catch (err) {
      next(err);
    }
  });

  // Live catalog endpoint showing user's subscription card
  async function handleCatalog(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      if (req.params.type !== 'movie' || req.params.id !== 'nmp-status') {
        res.json({ metas: [] });
        return;
      }
      const extraRaw = String(req.params.extra || '');
      const skipMatch = extraRaw.match(/(?:^|&)skip=(\d+)/);
      if (skipMatch && Number.parseInt(skipMatch[1]!, 10) > 0) {
        res.json({ metas: [] });
        return;
      }
      res.json({
        metas: [buildStatusCardMeta(req.addonAccount!, baseUrl)],
      });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/catalog/:type/:id.json', resolveAddonToken, handleCatalog);
  router.get('/:token/catalog/:type/:id/:extra.json', resolveAddonToken, handleCatalog);

  // Detailed meta endpoint
  async function handleStatusMeta(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      const meta = buildStatusCardMeta(req.addonAccount!, baseUrl);
      res.setHeader('Cache-Control', 'no-store');
      if (req.params.type !== 'movie' || req.params.id !== meta.id) {
        res.status(404).json({ meta: null });
        return;
      }
      res.json({ meta });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/meta/:type/:id.json', resolveAddonToken, handleStatusMeta);

  function isAccountActive(account: AccountRecord): boolean {
    return account.status === 'active' && Date.parse(account.endDate) > Date.now();
  }

  async function loadEnabledProxy(proxyId: string, res: Response): Promise<ProxiedAddonRecord | null> {
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(proxyId)) {
      res.status(404).json({ error: 'Nieprawidłowy identyfikator bramki proxy.' });
      return null;
    }
    const rows = await db
      .select()
      .from(proxiedAddons)
      .where(and(eq(proxiedAddons.id, proxyId), eq(proxiedAddons.isEnabled, true)))
      .limit(1);
    const row = rows[0];
    if (!row) {
      res.status(404).json({ error: 'Ta bramka proxy jest wyłączona lub nie istnieje.' });
      return null;
    }
    return row;
  }

  // Proxied addon manifest (automatically cuts off upstream and shows WYGASŁO when expired)
  router.get('/:token/p/:proxyId/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const proxyRow = await loadEnabledProxy(String(req.params.proxyId || ''), res);
      if (!proxyRow) return;

      const account = req.addonAccount!;
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);

      if (!isAccountActive(account)) {
        const isSuspended = account.status === 'suspended';
        res.json({
          id: `pro.nuvio.proxy.${proxyRow.id.slice(0, 12)}.blocked`,
          version: '1.0.0',
          name: `${isSuspended ? '[ZABLOKOWANE]' : '[WYGASŁO]'} ${proxyRow.name}`,
          description: isSuspended
            ? `Dostęp do dodatku „${proxyRow.name}” został zablokowany przez administratora.`
            : `Abonament konta ${account.login} wygasł. Dostęp do dodatku „${proxyRow.name}” został automatycznie wstrzymany — odnów abonament, aby przywrócić działanie.`,
          logo: `${baseUrl}/addon/logo.png`,
          background: `${baseUrl}/addon/banner.png`,
          resources: ['catalog', 'meta', 'stream'],
          types: ['movie', 'series'],
          catalogs: [
            {
              type: 'movie',
              id: 'nmp-gate-status',
              name: isSuspended ? 'Konto zablokowane' : 'Abonament wygasł',
            },
          ],
        });
        return;
      }

      const upstreamCheck = validateUpstreamManifestUrl(proxyRow.upstreamManifestUrl);
      if (!upstreamCheck.valid || !upstreamCheck.manifestUrl) {
        res.status(502).json({ error: 'Konfiguracja adresu źródłowego jest nieprawidłowa.' });
        return;
      }

      const upstream = await fetchUpstreamJson(upstreamCheck.manifestUrl, 10_000);
      if (!upstream.ok || !upstream.data || typeof upstream.data !== 'object' || Array.isArray(upstream.data)) {
        res
          .status(upstream.status || 502)
          .json({ error: upstream.error || 'Nie udało się pobrać manifestu źródłowego.' });
        return;
      }

      const manifest = { ...(upstream.data as Record<string, unknown>) };
      const origId = typeof manifest.id === 'string' && manifest.id.trim() ? manifest.id.trim() : proxyRow.id;
      const origName =
        typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : proxyRow.name;
      const origDesc = typeof manifest.description === 'string' ? manifest.description : '';
      const shortRemaining = formatRemainingShortPl(account.endDate, account.status);
      const fullRemaining = formatRemainingPl(account.endDate, account.status);

      manifest.id = `${origId}.nmp.${proxyRow.id.slice(0, 8)}`;
      manifest.name = `${origName} • ${shortRemaining}`;
      manifest.description = `Pozostało: ${fullRemaining} (do ${formatDatePl(account.endDate)}). ${origDesc}`.trim();

      res.json(manifest);
    } catch (err) {
      next(err);
    }
  });

  // Proxied addon resources: catalog, meta, stream, subtitles, addon_catalog
  async function handleProxiedResource(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const proxyRow = await loadEnabledProxy(String(req.params.proxyId || ''), res);
      if (!proxyRow) return;

      const resource = String(req.params.resource || '').trim();
      const type = safeDecodeParam(req.params.type).trim();
      const itemId = safeDecodeParam(req.params.id).trim();
      const extra = req.params.extra !== undefined ? safeDecodeParam(req.params.extra) : null;

      if (!ALLOWED_PROXY_RESOURCES.has(resource)) {
        res.status(404).json({ error: 'Nieobsługiwany zasób dodatku.' });
        return;
      }
      if (!isSafePathSegment(type) || !isSafePathSegment(itemId) || (extra !== null && !isSafePathSegment(extra))) {
        res.status(400).json({ error: 'Nieprawidłowe parametry żądania.' });
        return;
      }

      const account = req.addonAccount!;
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);

      // Gate immediately when expired or suspended — never call upstream server
      if (!isAccountActive(account)) {
        const blockedMeta = buildBlockedProxyMeta(account, proxyRow.name, baseUrl, type);
        if (resource === 'catalog') {
          res.json({ metas: [blockedMeta] });
          return;
        }
        if (resource === 'meta') {
          res.json({ meta: blockedMeta });
          return;
        }
        if (resource === 'stream') {
          res.json({
            streams: [
              {
                name: 'NUVIO',
                title:
                  account.status === 'suspended'
                    ? 'Konto zablokowane przez administratora'
                    : `Abonament wygasł (${formatDatePl(account.endDate)}) — odnów dostęp`,
                externalUrl: `${baseUrl}/addon`,
              },
            ],
          });
          return;
        }
        if (resource === 'subtitles') {
          res.json({ subtitles: [] });
          return;
        }
        res.json({ addons: [] });
        return;
      }

      const upstreamCheck = validateUpstreamManifestUrl(proxyRow.upstreamManifestUrl);
      if (!upstreamCheck.valid || !upstreamCheck.upstreamBaseUrl) {
        res.status(502).json({ error: 'Konfiguracja adresu źródłowego jest nieprawidłowa.' });
        return;
      }

      const encodedParts = [
        encodeStremioPathSegment(resource),
        encodeStremioPathSegment(type),
        encodeStremioPathSegment(itemId),
      ];
      if (extra !== null) {
        encodedParts.push(encodeStremioPathSegment(extra));
      }
      const upstreamSearch = upstreamCheck.upstreamSearch || '';
      const targetUrl = `${upstreamCheck.upstreamBaseUrl}/${encodedParts.join('/')}.json${upstreamSearch}`;

      if (!targetUrl.startsWith(`${upstreamCheck.upstreamBaseUrl}/`)) {
        res.status(400).json({ error: 'Nieprawidłowa ścieżka źródłowa.' });
        return;
      }

      const timeoutMs = resource === 'stream' ? 25_000 : 12_000;
      const upstream = await fetchUpstreamJson(targetUrl, timeoutMs);
      if (!upstream.ok || upstream.data === undefined) {
        console.warn(
          `[Proxy ${resource}] ${safeUpstreamHost(upstreamCheck.upstreamBaseUrl)} -> HTTP ${upstream.status ?? 502} (${upstream.latencyMs}ms): ${upstream.error || 'błąd'}`,
        );
        res
          .status(upstream.status || 502)
          .json({ error: upstream.error || 'Błąd komunikacji z dodatkiem źródłowym.' });
        return;
      }
      res.json(upstream.data);
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/p/:proxyId/:resource/:type/:id.json', resolveAddonToken, handleProxiedResource);
  router.get('/:token/p/:proxyId/:resource/:type/:id/:extra.json', resolveAddonToken, handleProxiedResource);

  // =========================================================
  // Subscription-gated IPTV Addon for Nuvio TV / Stremio v3
  // =========================================================
  async function applyGroupPrefs(scope: 'iptv' | 'vod_movie' | 'vod_series', rawGroups: string[]) {
    const prefs = await db
      .select()
      .from(channelGroupPrefs)
      .where(eq(channelGroupPrefs.scope, scope));
    const prefMap = new Map(prefs.map((p) => [p.groupName, p]));
    const hiddenSet = new Set(prefs.filter((p) => p.isHidden).map((p) => p.groupName));

    const visibleGroups = rawGroups
      .filter((g) => !hiddenSet.has(g))
      .sort((a, b) => {
        const pa = prefMap.get(a)?.sortOrder ?? 9999;
        const pb = prefMap.get(b)?.sortOrder ?? 9999;
        if (pa !== pb) return pa - pb;
        return a.localeCompare(b, 'pl');
      });

    return { visibleGroups, hiddenSet };
  }

  async function getEnabledIptvGroupsAndCount(): Promise<{
    groups: string[];
    hiddenGroups: Set<string>;
    totalChannels: number;
    favoritesCount: number;
    epgUrl: string | null;
    epgUrls: string[];
  }> {
    const [groupRows, epgRows, favAgg] = await Promise.all([
      db
        .select({
          groupTitle: iptvChannels.groupTitle,
          cnt: sql<number>`count(*)::int`,
        })
        .from(iptvChannels)
        .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
        .where(and(eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)))
        .groupBy(iptvChannels.groupTitle)
        .orderBy(asc(iptvChannels.groupTitle)),
      db
        .select({ epgUrl: iptvPlaylists.epgUrl })
        .from(iptvPlaylists)
        .where(eq(iptvPlaylists.isEnabled, true))
        .orderBy(asc(iptvPlaylists.createdAt)),
      db.select({ cnt: sql<number>`count(*)::int` }).from(iptvFavorites),
    ]);

    const rawGroups = groupRows.map((r) => r.groupTitle).filter(Boolean);
    const { visibleGroups, hiddenSet } = await applyGroupPrefs('iptv', rawGroups);
    const totalChannels = groupRows
      .filter((r) => !hiddenSet.has(r.groupTitle))
      .reduce((acc, r) => acc + Number(r.cnt || 0), 0);
    const epgUrls = Array.from(new Set(epgRows.map((r) => (r.epgUrl || '').trim()).filter(Boolean)));
    const epgUrl = epgUrls[0] ?? null;
    return {
      groups: visibleGroups,
      hiddenGroups: hiddenSet,
      totalChannels,
      favoritesCount: Number(favAgg[0]?.cnt || 0),
      epgUrl,
      epgUrls,
    };
  }

  router.get('/:token/iptv/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      const [savedPublicUrl, summary] = await Promise.all([
        resolveSavedAddonPublicUrl(db),
        getEnabledIptvGroupsAndCount(),
      ]);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      res.json(
        buildIptvManifest(
          req.addonAccount!,
          baseUrl,
          req.addonToken!.tokenPrefix,
          summary.groups,
          summary.totalChannels,
          summary.favoritesCount,
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  async function handleIptvCatalog(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      if (req.params.type !== 'tv') {
        res.json({ metas: [] });
        return;
      }

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        const blockedMeta = buildBlockedProxyMeta(account, 'Nuvio IPTV', baseUrl, 'tv');
        res.json({ metas: [blockedMeta] });
        return;
      }

      const usage = await recordAddonUsageAndCheckLimit(
        db,
        account.id,
        req.addonToken!.tokenPrefix,
        'iptv',
        req,
      );
      if (!usage.allowed) {
        res.json({
          metas: [
            {
              id: 'niptv:limit',
              type: 'tv',
              name: `Przekroczono limit urządzeń (${usage.activeDevices}/${usage.maxDevices})`,
              poster: `${baseUrl}/addon/poster-blocked.png`,
              description: 'Zbyt wiele urządzeń korzysta jednocześnie z tego konta.',
            },
          ],
        });
        return;
      }

      const catalogId = String(req.params.id || '');
      const extra = parseStremioExtra(String(req.params.extra || ''));
      const pageSize = 100;
      const summary = await getEnabledIptvGroupsAndCount();

      if (catalogId === 'niptv-fav') {
        const favConditions = [eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)];
        if (extra.search) {
          favConditions.push(ilike(iptvChannels.name, `%${extra.search}%`));
        }
        const favRows = await db
          .select({
            id: iptvChannels.id,
            name: iptvChannels.name,
            groupTitle: iptvChannels.groupTitle,
            logoUrl: iptvChannels.logoUrl,
            tvgId: iptvChannels.tvgId,
          })
          .from(iptvFavorites)
          .innerJoin(iptvChannels, eq(iptvFavorites.channelId, iptvChannels.id))
          .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
          .where(and(...favConditions))
          .orderBy(asc(iptvFavorites.sortOrder), asc(iptvChannels.name))
          .limit(pageSize)
          .offset(extra.skip);

        const epgMap = await getEpgScheduleMap(summary.epgUrls, favRows, false);
        res.json({
          metas: favRows.map((ch) => buildIptvChannelMeta(ch, baseUrl, false, epgMap.get(ch.id))),
        });
        return;
      }

      let targetGroup = extra.genre;
      if (catalogId.startsWith('niptv-g-')) {
        const idx = Number.parseInt(catalogId.slice('niptv-g-'.length), 10);
        if (!Number.isFinite(idx) || idx < 0 || idx >= summary.groups.length) {
          res.json({ metas: [] });
          return;
        }
        targetGroup = summary.groups[idx]!;
      } else if (catalogId !== 'niptv-all') {
        res.json({ metas: [] });
        return;
      }

      const conditions = [eq(iptvPlaylists.isEnabled, true), eq(iptvChannels.isEnabled, true)];
      if (targetGroup) {
        if (summary.hiddenGroups.has(targetGroup)) {
          res.json({ metas: [] });
          return;
        }
        conditions.push(eq(iptvChannels.groupTitle, targetGroup));
      }
      if (extra.search) {
        conditions.push(ilike(iptvChannels.name, `%${extra.search}%`));
      }

      const rawRows = await db
        .select({
          id: iptvChannels.id,
          name: iptvChannels.name,
          groupTitle: iptvChannels.groupTitle,
          logoUrl: iptvChannels.logoUrl,
          tvgId: iptvChannels.tvgId,
        })
        .from(iptvChannels)
        .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
        .where(and(...conditions))
        .orderBy(asc(iptvPlaylists.createdAt), asc(iptvChannels.sortOrder), asc(iptvChannels.name))
        .limit(pageSize)
        .offset(extra.skip);

      const rows = targetGroup
        ? rawRows
        : rawRows.filter((ch) => !summary.hiddenGroups.has(ch.groupTitle));

      const epgMap = await getEpgScheduleMap(summary.epgUrls, rows, false);

      res.json({
        metas: rows.map((ch) => buildIptvChannelMeta(ch, baseUrl, false, epgMap.get(ch.id))),
      });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/iptv/catalog/:type/:id.json', resolveAddonToken, handleIptvCatalog);
  router.get('/:token/iptv/catalog/:type/:id/:extra.json', resolveAddonToken, handleIptvCatalog);

  async function handleIptvMeta(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      if (req.params.type !== 'tv') {
        res.status(404).json({ meta: null });
        return;
      }

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({ meta: buildBlockedProxyMeta(account, 'Nuvio IPTV', baseUrl, 'tv') });
        return;
      }

      const rawId = String(req.params.id || '');
      if (!rawId.startsWith('niptv:')) {
        res.status(404).json({ meta: null });
        return;
      }
      const channelId = rawId.slice('niptv:'.length);
      const rows = await db
        .select({
          id: iptvChannels.id,
          name: iptvChannels.name,
          groupTitle: iptvChannels.groupTitle,
          logoUrl: iptvChannels.logoUrl,
          tvgId: iptvChannels.tvgId,
        })
        .from(iptvChannels)
        .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
        .where(
          and(
            eq(iptvChannels.id, channelId),
            eq(iptvChannels.isEnabled, true),
            eq(iptvPlaylists.isEnabled, true),
          ),
        )
        .limit(1);

      const channel = rows[0];
      if (!channel) {
        res.status(404).json({ meta: null });
        return;
      }

      const summary = await getEnabledIptvGroupsAndCount();
      const epgMap = await getEpgScheduleMap(summary.epgUrls, [channel], false);

      res.json({ meta: buildIptvChannelMeta(channel, baseUrl, true, epgMap.get(channel.id)) });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/iptv/meta/:type/:id.json', resolveAddonToken, handleIptvMeta);

  async function handleIptvStream(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      if (req.params.type !== 'tv') {
        res.json({ streams: [] });
        return;
      }

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({
          streams: [
            {
              name: 'NUVIO IPTV',
              title:
                account.status === 'suspended'
                  ? 'Konto zablokowane przez administratora'
                  : `Abonament wygasł (${formatDatePl(account.endDate)}) — odnów dostęp`,
              externalUrl: `${baseUrl}/addon`,
            },
          ],
        });
        return;
      }

      const rawId = String(req.params.id || '');
      if (!rawId.startsWith('niptv:')) {
        res.json({ streams: [] });
        return;
      }
      const channelId = rawId.slice('niptv:'.length);
      const rows = await db
        .select({
          id: iptvChannels.id,
          name: iptvChannels.name,
          groupTitle: iptvChannels.groupTitle,
          streamUrl: iptvChannels.streamUrl,
        })
        .from(iptvChannels)
        .innerJoin(iptvPlaylists, eq(iptvChannels.playlistId, iptvPlaylists.id))
        .where(
          and(
            eq(iptvChannels.id, channelId),
            eq(iptvChannels.isEnabled, true),
            eq(iptvPlaylists.isEnabled, true),
          ),
        )
        .limit(1);

      const channel = rows[0];
      if (!channel) {
        res.json({ streams: [] });
        return;
      }

      const channelRowsFull = await db
        .select({
          id: iptvChannels.id,
          name: iptvChannels.name,
          tvgId: iptvChannels.tvgId,
        })
        .from(iptvChannels)
        .where(eq(iptvChannels.id, channel.id))
        .limit(1);
      const summary = await getEnabledIptvGroupsAndCount();
      const epgMap = await getEpgScheduleMap(summary.epgUrls, channelRowsFull, false);
      const sched = epgMap.get(channel.id);
      const nowLine = sched?.current
        ? `Teraz (${sched.current.startLabel}–${sched.current.stopLabel}): ${sched.current.title}`
        : '';
      const streamTitle = nowLine
        ? `${channel.name} · ${nowLine}`
        : `${channel.name} · ${channel.groupTitle || 'Na żywo'}`;
      const streamDescription = [
        `${channel.name} · ${channel.groupTitle || 'Na żywo'}`,
        ...(nowLine ? [nowLine] : []),
        ...(sched?.next ? [`Za chwilę (${sched.next.startLabel}): ${sched.next.title}`] : []),
      ].join('\n');

      res.json({
        streams: [
          {
            name: 'NUVIO IPTV',
            title: streamTitle,
            description: streamDescription,
            url: channel.streamUrl,
            behaviorHints: {
              notWebReady: true,
              bingeGroup: `nuvio-iptv-${channel.id}`,
            },
          },
        ],
      });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/iptv/stream/:type/:id.json', resolveAddonToken, handleIptvStream);

  // Subscription-gated M3U export for TiviMate / VLC / IPTV Smarters
  router.get('/:token/iptv/playlist.m3u', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.status(403).type('text/plain; charset=utf-8').send('#EXTM3U\n# Abonament wygasl lub konto jest zablokowane.\n');
        return;
      }

      const [rows, summary] = await Promise.all([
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
        getEnabledIptvGroupsAndCount(),
      ]);

      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      const rawToken = String(req.params.token || '').trim();
      const exportEpgUrl = summary.epgUrl
        ? `${baseUrl}/addon/${rawToken}/iptv/epg.xml`
        : null;

      res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline; filename="nuvio-iptv.m3u"');
      res.send(buildM3uExport(rows, exportEpgUrl));
    } catch (err) {
      next(err);
    }
  });

  // Subscription-gated XMLTV EPG feed for TiviMate / VLC / IPTV Smarters
  router.get('/:token/iptv/epg.xml', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.status(403).type('text/plain; charset=utf-8').send('Abonament wygasł lub konto jest zablokowane.');
        return;
      }

      const summary = await getEnabledIptvGroupsAndCount();
      if (!summary.epgUrl) {
        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.send('<?xml version="1.0" encoding="UTF-8"?><tv></tv>');
        return;
      }

      const raw = await getRawXmltv(summary.epgUrl);
      if (!raw.ok || !raw.xml) {
        res.status(502).type('text/plain; charset=utf-8').send(raw.error || 'Nie udało się pobrać pliku EPG.');
        return;
      }

      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline; filename="nuvio-epg.xml"');
      res.send(raw.xml);
    } catch (err) {
      next(err);
    }
  });

  // =========================================================
  // Subscription-gated VOD Addon (Movies & Series) for Nuvio
  // =========================================================
  async function getEnabledVodSummary() {
    const rows = await db
      .select({
        type: vodItems.type,
        groupTitle: vodItems.groupTitle,
        cnt: sql<number>`count(*)::int`,
      })
      .from(vodItems)
      .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
      .where(and(eq(vodLibraries.isEnabled, true), eq(vodItems.isEnabled, true)))
      .groupBy(vodItems.type, vodItems.groupTitle)
      .orderBy(asc(vodItems.groupTitle));

    const rawMovieGenres: string[] = [];
    const rawSeriesGenres: string[] = [];
    const movieCounts = new Map<string, number>();
    const seriesCounts = new Map<string, number>();

    for (const r of rows) {
      const cnt = Number(r.cnt || 0);
      if (r.type === 'movie') {
        if (r.groupTitle) {
          rawMovieGenres.push(r.groupTitle);
          movieCounts.set(r.groupTitle, (movieCounts.get(r.groupTitle) || 0) + cnt);
        }
      } else if (r.type === 'series') {
        if (r.groupTitle) {
          rawSeriesGenres.push(r.groupTitle);
          seriesCounts.set(r.groupTitle, (seriesCounts.get(r.groupTitle) || 0) + cnt);
        }
      }
    }

    const [moviePrefs, seriesPrefs] = await Promise.all([
      applyGroupPrefs('vod_movie', rawMovieGenres),
      applyGroupPrefs('vod_series', rawSeriesGenres),
    ]);

    const movieCount = moviePrefs.visibleGroups.reduce((sum, g) => sum + (movieCounts.get(g) || 0), 0);
    const seriesCount = seriesPrefs.visibleGroups.reduce((sum, g) => sum + (seriesCounts.get(g) || 0), 0);

    return {
      movieGenres: moviePrefs.visibleGroups,
      seriesGenres: seriesPrefs.visibleGroups,
      hiddenMovieGroups: moviePrefs.hiddenSet,
      hiddenSeriesGroups: seriesPrefs.hiddenSet,
      movieCount,
      seriesCount,
    };
  }

  router.get('/:token/vod/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      const [savedPublicUrl, summary] = await Promise.all([
        resolveSavedAddonPublicUrl(db),
        getEnabledVodSummary(),
      ]);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      res.json(
        buildVodManifest(
          req.addonAccount!,
          baseUrl,
          req.addonToken!.tokenPrefix,
          summary.movieGenres,
          summary.seriesGenres,
          summary.movieCount,
          summary.seriesCount,
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  async function handleVodCatalog(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      const type = String(req.params.type || '');
      const catalogId = String(req.params.id || '');
      if (type !== 'movie' && type !== 'series') {
        res.json({ metas: [] });
        return;
      }

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({ metas: [buildBlockedProxyMeta(account, 'Nuvio VOD', baseUrl, type)] });
        return;
      }

      const usage = await recordAddonUsageAndCheckLimit(
        db,
        account.id,
        req.addonToken!.tokenPrefix,
        'vod',
        req,
      );
      if (!usage.allowed) {
        res.json({ metas: [] });
        return;
      }

      if ((type === 'movie' && catalogId !== 'nvod-movies') || (type === 'series' && catalogId !== 'nvod-series')) {
        res.json({ metas: [] });
        return;
      }

      const summary = await getEnabledVodSummary();
      const hiddenSet = type === 'movie' ? summary.hiddenMovieGroups : summary.hiddenSeriesGroups;
      const extra = parseStremioExtra(String(req.params.extra || ''));
      if (extra.genre && hiddenSet.has(extra.genre)) {
        res.json({ metas: [] });
        return;
      }

      const pageSize = 60;
      const conditions = [
        eq(vodLibraries.isEnabled, true),
        eq(vodItems.isEnabled, true),
        eq(vodItems.type, type),
      ];
      if (extra.genre) {
        conditions.push(eq(vodItems.groupTitle, extra.genre));
      }
      if (extra.search) {
        conditions.push(ilike(vodItems.title, `%${extra.search}%`));
      }

      const rawRows = await db
        .select({
          id: vodItems.id,
          type: vodItems.type,
          title: vodItems.title,
          groupTitle: vodItems.groupTitle,
          genres: vodItems.genres,
          description: vodItems.description,
          posterUrl: vodItems.posterUrl,
          year: vodItems.year,
          rating: vodItems.rating,
          imdbId: vodItems.imdbId,
          director: vodItems.director,
          castList: vodItems.castList,
          audioInfo: vodItems.audioInfo,
          videoInfo: vodItems.videoInfo,
          durationSec: vodItems.durationSec,
        })
        .from(vodItems)
        .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
        .where(and(...conditions))
        .orderBy(desc(vodItems.addedTs), asc(vodItems.title))
        .limit(pageSize)
        .offset(extra.skip);

      const rows = extra.genre ? rawRows : rawRows.filter((row) => !hiddenSet.has(row.groupTitle));

      res.json({
        metas: rows.map((row) => buildVodMetaSummary(row, baseUrl)),
      });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/vod/catalog/:type/:id.json', resolveAddonToken, handleVodCatalog);
  router.get('/:token/vod/catalog/:type/:id/:extra.json', resolveAddonToken, handleVodCatalog);

  async function handleVodMeta(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      const type = String(req.params.type || '');
      const rawId = String(req.params.id || '');
      if (type !== 'movie' && type !== 'series') {
        res.status(404).json({ meta: null });
        return;
      }

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({ meta: buildBlockedProxyMeta(account, 'Nuvio VOD', baseUrl, type) });
        return;
      }

      const expectedPrefix = type === 'series' ? 'nvod:s:' : 'nvod:m:';
      if (!rawId.startsWith(expectedPrefix)) {
        res.status(404).json({ meta: null });
        return;
      }
      const itemId = rawId.slice(expectedPrefix.length);

      const rows = await db
        .select({
          id: vodItems.id,
          type: vodItems.type,
          title: vodItems.title,
          groupTitle: vodItems.groupTitle,
          genres: vodItems.genres,
          description: vodItems.description,
          posterUrl: vodItems.posterUrl,
          year: vodItems.year,
          rating: vodItems.rating,
          imdbId: vodItems.imdbId,
          director: vodItems.director,
          castList: vodItems.castList,
          audioInfo: vodItems.audioInfo,
          videoInfo: vodItems.videoInfo,
          durationSec: vodItems.durationSec,
        })
        .from(vodItems)
        .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
        .where(
          and(
            eq(vodItems.id, itemId),
            eq(vodItems.type, type),
            eq(vodItems.isEnabled, true),
            eq(vodLibraries.isEnabled, true),
          ),
        )
        .limit(1);

      const item = rows[0];
      if (!item) {
        res.status(404).json({ meta: null });
        return;
      }

      const summary = buildVodMetaSummary(item, baseUrl);
      const directors = item.director
        ? item.director.split(',').map((d) => d.trim()).filter(Boolean)
        : undefined;
      const cast = item.castList
        ? item.castList.split(',').map((c) => c.trim()).filter(Boolean).slice(0, 15)
        : undefined;
      const techNotes = [item.audioInfo, item.videoInfo].filter(Boolean).join(' · ');
      const fullDescription = [summary.description, techNotes ? `\nJakość / Audio: ${techNotes}` : '']
        .filter(Boolean)
        .join('');

      if (type === 'movie') {
        res.json({
          meta: {
            ...summary,
            description: fullDescription,
            director: directors,
            cast,
            behaviorHints: { defaultVideoId: summary.id },
          },
        });
        return;
      }

      const episodes = await db
        .select({
          id: vodEpisodes.id,
          season: vodEpisodes.season,
          episode: vodEpisodes.episode,
          title: vodEpisodes.title,
          thumbnailUrl: vodEpisodes.thumbnailUrl,
          durationSec: vodEpisodes.durationSec,
        })
        .from(vodEpisodes)
        .where(eq(vodEpisodes.seriesItemId, item.id))
        .orderBy(asc(vodEpisodes.season), asc(vodEpisodes.episode));

      res.json({
        meta: {
          ...summary,
          description: fullDescription,
          director: directors,
          cast,
          videos: episodes.map((ep) => ({
            id: `nvod:e:${ep.id}`,
            title: ep.title,
            season: ep.season,
            episode: ep.episode,
            thumbnail: ep.thumbnailUrl || summary.poster,
            overview:
              ep.durationSec > 0 ? `Czas trwania: ${Math.round(ep.durationSec / 60)} min` : undefined,
          })),
        },
      });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/vod/meta/:type/:id.json', resolveAddonToken, handleVodMeta);

  async function handleVodStream(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      const type = String(req.params.type || '');
      const rawId = String(req.params.id || '');
      if (type !== 'movie' && type !== 'series') {
        res.json({ streams: [] });
        return;
      }

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({
          streams: [
            {
              name: 'NUVIO VOD',
              title:
                account.status === 'suspended'
                  ? 'Konto zablokowane przez administratora'
                  : `Abonament wygasł (${formatDatePl(account.endDate)}) — odnów dostęp`,
              externalUrl: `${baseUrl}/addon`,
            },
          ],
        });
        return;
      }

      if (rawId.startsWith('nvod:m:')) {
        const movieId = rawId.slice('nvod:m:'.length);
        const rows = await db
          .select({
            id: vodItems.id,
            title: vodItems.title,
            audioInfo: vodItems.audioInfo,
            videoInfo: vodItems.videoInfo,
            streamUrl: vodItems.streamUrl,
          })
          .from(vodItems)
          .innerJoin(vodLibraries, eq(vodItems.libraryId, vodLibraries.id))
          .where(
            and(
              eq(vodItems.id, movieId),
              eq(vodItems.type, 'movie'),
              eq(vodItems.isEnabled, true),
              eq(vodLibraries.isEnabled, true),
            ),
          )
          .limit(1);
        const movie = rows[0];
        if (!movie || !movie.streamUrl) {
          res.json({ streams: [] });
          return;
        }
        const label = [movie.title, movie.videoInfo, movie.audioInfo].filter(Boolean).join('\n');
        res.json({
          streams: [
            {
              name: 'NUVIO VOD',
              title: label,
              description: label,
              url: movie.streamUrl,
              behaviorHints: { notWebReady: true },
            },
          ],
        });
        return;
      }

      if (rawId.startsWith('nvod:e:')) {
        const epId = rawId.slice('nvod:e:'.length);
        const rows = await db
          .select({
            id: vodEpisodes.id,
            season: vodEpisodes.season,
            episode: vodEpisodes.episode,
            epTitle: vodEpisodes.title,
            streamUrl: vodEpisodes.streamUrl,
            seriesTitle: vodItems.title,
            audioInfo: vodItems.audioInfo,
            videoInfo: vodItems.videoInfo,
          })
          .from(vodEpisodes)
          .innerJoin(vodItems, eq(vodEpisodes.seriesItemId, vodItems.id))
          .innerJoin(vodLibraries, eq(vodEpisodes.libraryId, vodLibraries.id))
          .where(
            and(
              eq(vodEpisodes.id, epId),
              eq(vodItems.isEnabled, true),
              eq(vodLibraries.isEnabled, true),
            ),
          )
          .limit(1);
        const ep = rows[0];
        if (!ep || !ep.streamUrl) {
          res.json({ streams: [] });
          return;
        }
        const epCode = `S${String(ep.season).padStart(2, '0')}E${String(ep.episode).padStart(2, '0')}`;
        const label = [`${ep.seriesTitle} ${epCode} · ${ep.epTitle}`, ep.videoInfo, ep.audioInfo]
          .filter(Boolean)
          .join('\n');
        res.json({
          streams: [
            {
              name: 'NUVIO VOD',
              title: label,
              description: label,
              url: ep.streamUrl,
              behaviorHints: { notWebReady: true },
            },
          ],
        });
        return;
      }

      res.json({ streams: [] });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/vod/stream/:type/:id.json', resolveAddonToken, handleVodStream);

  // =========================================================
  // Subscription-gated TMDB (pl-PL) Catalog & Meta Addon
  // =========================================================
  router.get('/:token/tmdb/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      const [savedPublicUrl, customLists] = await Promise.all([
        resolveSavedAddonPublicUrl(db),
        db
          .select()
          .from(tmdbCustomLists)
          .where(eq(tmdbCustomLists.isEnabled, true))
          .orderBy(asc(tmdbCustomLists.sortOrder), asc(tmdbCustomLists.createdAt)),
      ]);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      let movieGenres: string[] = [];
      let seriesGenres: string[] = [];
      if (isTmdbConfigured()) {
        const [mg, sg] = await Promise.all([
          getTmdbGenres('movie').catch(() => []),
          getTmdbGenres('series').catch(() => []),
        ]);
        movieGenres = mg.map((g) => g.name);
        seriesGenres = sg.map((g) => g.name);
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json(
        buildTmdbManifest(
          req.addonAccount!,
          baseUrl,
          req.addonToken!.tokenPrefix,
          movieGenres,
          seriesGenres,
          customLists,
        ),
      );
    } catch (err) {
      next(err);
    }
  });

  async function handleTmdbCatalog(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      const type = String(req.params.type || '');
      if (type !== 'movie' && type !== 'series') {
        res.json({ metas: [] });
        return;
      }

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({ metas: [buildBlockedProxyMeta(account, 'Nuvio TMDB (PL)', baseUrl, type)] });
        return;
      }

      if (!isTmdbConfigured()) {
        res.json({ metas: [] });
        return;
      }

      const catalogId = String(req.params.id || '');
      const extra = parseStremioExtra(String(req.params.extra || ''));

      // Custom user-defined TMDB list
      if (catalogId.startsWith('ntmdb-list-')) {
        const listDbId = catalogId.slice('ntmdb-list-'.length);
        const rows = await db
          .select()
          .from(tmdbCustomLists)
          .where(and(eq(tmdbCustomLists.id, listDbId), eq(tmdbCustomLists.isEnabled, true)))
          .limit(1);
        const listRow = rows[0];
        if (!listRow) {
          res.json({ metas: [] });
          return;
        }
        const filterType = listRow.contentType === 'both' ? type : (listRow.contentType as 'movie' | 'series');
        if (filterType !== type) {
          res.json({ metas: [] });
          return;
        }
        const fetched = await fetchTmdbCustomList(listRow.tmdbListId, type);
        let filtered = fetched.items;
        if (extra.search) {
          const needle = extra.search.toLowerCase();
          filtered = filtered.filter((item) => item.name.toLowerCase().includes(needle));
        }
        const pageItems = filtered.slice(extra.skip, extra.skip + 20);
        res.json({
          metas: pageItems.map((item) => ({
            id: item.id,
            type: item.type,
            name: item.name,
            poster: item.poster || `${baseUrl}/addon/poster-active.png`,
            background: item.background || `${baseUrl}/addon/banner.png`,
            description: item.description,
            releaseInfo: item.releaseInfo || undefined,
            imdbRating: item.imdbRating || undefined,
            genres: item.genres.length > 0 ? item.genres : undefined,
          })),
        });
        return;
      }

      const builtIn = BUILT_IN_TMDB_CATALOGS.find((c) => c.id === catalogId && c.type === type);
      if (!builtIn) {
        res.json({ metas: [] });
        return;
      }

      const items = await fetchTmdbCatalog({
        type,
        kind: builtIn.kind as TmdbCatalogKind,
        skip: extra.skip,
        genreName: extra.genre,
        search: extra.search,
      });

      res.json({
        metas: items.map((item) => ({
          id: item.id,
          type: item.type,
          name: item.name,
          poster: item.poster || `${baseUrl}/addon/poster-active.png`,
          background: item.background || `${baseUrl}/addon/banner.png`,
          description: item.description,
          releaseInfo: item.releaseInfo || undefined,
          imdbRating: item.imdbRating || undefined,
          genres: item.genres.length > 0 ? item.genres : undefined,
        })),
      });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/tmdb/catalog/:type/:id.json', resolveAddonToken, handleTmdbCatalog);
  router.get('/:token/tmdb/catalog/:type/:id/:extra.json', resolveAddonToken, handleTmdbCatalog);

  async function handleTmdbMeta(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      const type = String(req.params.type || '');
      const rawId = String(req.params.id || '');
      if (type !== 'movie' && type !== 'series') {
        res.status(404).json({ meta: null });
        return;
      }

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({ meta: buildBlockedProxyMeta(account, 'Nuvio TMDB (PL)', baseUrl, type) });
        return;
      }

      if (!isTmdbConfigured()) {
        res.status(404).json({ meta: null });
        return;
      }

      const detail = await fetchTmdbMeta(rawId, type);
      if (!detail) {
        res.status(404).json({ meta: null });
        return;
      }

      res.json({
        meta: {
          id: detail.id,
          type: detail.type,
          name: detail.name,
          poster: detail.poster || `${baseUrl}/addon/poster-active.png`,
          background: detail.background || `${baseUrl}/addon/banner.png`,
          description: detail.description,
          releaseInfo: detail.releaseInfo || undefined,
          imdbRating: detail.imdbRating || undefined,
          genres: detail.genres.length > 0 ? detail.genres : undefined,
          ...(detail.runtime ? { runtime: detail.runtime } : {}),
          ...(detail.director ? { director: detail.director } : {}),
          ...(detail.cast ? { cast: detail.cast } : {}),
          ...(detail.trailers ? { trailers: detail.trailers } : {}),
          ...(detail.videos ? { videos: detail.videos } : {}),
          behaviorHints: detail.type === 'movie' ? { defaultVideoId: detail.id } : undefined,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/tmdb/meta/:type/:id.json', resolveAddonToken, handleTmdbMeta);

  // =========================================================
  // Subscription-gated TorBox (PL) Library + External Search Addon
  // =========================================================
  async function enrichMetaWithTmdb(
    meta: Record<string, unknown>,
    rawName: string,
    fallbackFileName?: string,
  ): Promise<Record<string, unknown>> {
    let match = await findTmdbMatchForRelease(rawName).catch(() => null);
    if (!match && fallbackFileName && fallbackFileName !== rawName) {
      match = await findTmdbMatchForRelease(fallbackFileName).catch(() => null);
    }
    if (!match) return meta;
    const existingDesc = typeof meta.description === 'string' ? meta.description : '';
    const existingGenres = Array.isArray(meta.genres) ? (meta.genres as string[]) : [];
    const mergedGenres = Array.from(new Set([...match.genres, ...existingGenres])).slice(0, 6);
    return {
      ...meta,
      name: match.name ? `${match.name}` : meta.name,
      poster: match.poster || meta.poster,
      posterShape: 'poster',
      background: match.background || meta.background,
      releaseInfo: match.releaseInfo || meta.releaseInfo,
      imdbRating: match.imdbRating || meta.imdbRating,
      genres: mergedGenres,
      description: [match.description, existingDesc].filter(Boolean).join('\n\n'),
    };
  }

  function mapTorboxItemToMeta(item: TorboxTorrentItem, baseUrl: string, includeVideos = false) {
    const primaryFile = item.videoFiles[0];
    const sizeText = formatBytesPl(primaryFile?.sizeBytes || item.sizeBytes);
    const metaId = `ntb:${item.id}`;
    const meta: Record<string, unknown> = {
      id: metaId,
      type: 'other',
      name: cleanDisplayTitleWithoutTags(item.name) || item.name,
      poster: `${baseUrl}/addon/poster-active.png`,
      background: `${baseUrl}/addon/banner.png`,
      description: [
        `Źródło: Chmura TorBox · ${item.polishLabel} · ${item.qualityLabel} · ${sizeText}`,
        item.downloadFinished ? 'Status: Gotowy do odtwarzania' : `Status: Pobieranie (${Math.round(item.progress * 100)}%)`,
        item.hasPolishSubtitleFile ? 'Zawiera polskie napisy w paczce.' : '',
        item.videoFiles.length > 1 ? `Liczba plików wideo: ${item.videoFiles.length}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      genres: [item.polishLabel, item.qualityLabel, 'TorBox'].filter(Boolean),
    };

    if (includeVideos) {
      meta.videos = item.videoFiles.map((vf, idx) => ({
        id: `ntb:${item.id}:${vf.id}`,
        title: vf.shortName,
        season: vf.season ?? 1,
        episode: vf.episode ?? idx + 1,
        overview: `${formatBytesPl(vf.sizeBytes)}${vf.isPolishSubtitle ? ' · Polskie napisy' : ''}`,
      }));
    }

    return meta;
  }

  router.get('/:token/torbox/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      res.json(buildTorboxManifest(req.addonAccount!, baseUrl, req.addonToken!.tokenPrefix));
    } catch (err) {
      next(err);
    }
  });

  async function handleTorboxCatalog(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({ metas: [buildBlockedProxyMeta(account, 'Nuvio TorBox (PL)', baseUrl, 'other')] });
        return;
      }

      if (!isTorboxConfigured()) {
        res.json({ metas: [] });
        return;
      }

      const catalogId = String(req.params.id || '');
      const extra = parseStremioExtra(String(req.params.extra || ''));
      const library = await getTorboxLibrary();

      let filtered = library.filter((item) => item.videoFiles.length > 0);
      if (catalogId === 'ntb-pl') {
        filtered = filtered.filter((item) => item.polishTag !== 'none');
      } else if (catalogId !== 'ntb-library') {
        res.json({ metas: [] });
        return;
      }

      if (extra.search) {
        const needle = extra.search.toLowerCase();
        filtered = filtered.filter(
          (item) =>
            item.name.toLowerCase().includes(needle) ||
            item.videoFiles.some((vf) => vf.shortName.toLowerCase().includes(needle)),
        );
      }

      const pageItems = filtered.slice(extra.skip, extra.skip + 20);
      const metas = await Promise.all(
        pageItems.map((item) =>
          enrichMetaWithTmdb(
            mapTorboxItemToMeta(item, baseUrl, false),
            item.name,
            item.videoFiles[0]?.shortName,
          ),
        ),
      );
      res.json({ metas });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/torbox/catalog/:type/:id.json', resolveAddonToken, handleTorboxCatalog);
  router.get('/:token/torbox/catalog/:type/:id/:extra.json', resolveAddonToken, handleTorboxCatalog);

  async function handleTorboxMeta(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({ meta: buildBlockedProxyMeta(account, 'Nuvio TorBox (PL)', baseUrl, 'other') });
        return;
      }

      const rawId = String(req.params.id || '');
      if (!isTorboxConfigured() || !rawId.startsWith('ntb:')) {
        res.status(404).json({ meta: null });
        return;
      }

      const torrentId = Number(rawId.split(':')[1] || 0);
      if (!Number.isInteger(torrentId) || torrentId <= 0) {
        res.status(404).json({ meta: null });
        return;
      }

      const library = await getTorboxLibrary();
      const item = library.find((entry) => entry.id === torrentId);
      if (!item) {
        res.status(404).json({ meta: null });
        return;
      }

      const meta = await enrichMetaWithTmdb(
        mapTorboxItemToMeta(item, baseUrl, true),
        item.name,
        item.videoFiles[0]?.shortName,
      );
      res.json({ meta });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/torbox/meta/:type/:id.json', resolveAddonToken, handleTorboxMeta);

  async function handleTorboxStream(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      const token = req.params.token;
      res.setHeader('Cache-Control', 'no-store');

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({
          streams: [
            {
              name: 'Nuvio TorBox',
              title: 'Abonament wygasł lub konto zostało zablokowane.',
              externalUrl: baseUrl,
            },
          ],
        });
        return;
      }

      if (!isTorboxConfigured()) {
        res.json({ streams: [] });
        return;
      }

      const type = String(req.params.type || 'movie');
      const rawId = decodeURIComponent(String(req.params.id || ''));

      // Direct playback from user's TorBox cloud catalog
      if (rawId.startsWith('ntb:')) {
        const parts = rawId.split(':');
        const torrentId = Number(parts[1] || 0);
        const explicitFileId = parts.length >= 3 ? Number(parts[2]) : null;
        if (!Number.isInteger(torrentId) || torrentId <= 0) {
          res.json({ streams: [] });
          return;
        }
        const library = await getTorboxLibrary();
        const item = library.find((entry) => entry.id === torrentId);
        if (!item) {
          res.json({ streams: [] });
          return;
        }
        const filesToShow =
          explicitFileId !== null && Number.isInteger(explicitFileId)
            ? item.videoFiles.filter((vf) => vf.id === explicitFileId)
            : item.videoFiles;

        const plSubs = item.subtitleFiles
          .filter((sf) => sf.isPolishSubtitle)
          .map((sf) => ({
            id: `ntb-sub-${item.id}-${sf.id}`,
            lang: 'pol',
            url: `${baseUrl}/addon/${encodeURIComponent(token)}/torbox/sub/${item.id}/${sf.id}`,
          }));

        res.json({
          streams: filesToShow.map((vf) => ({
            name: `TorBox Chmura\n${item.qualityLabel} · ${item.polishLabel}`,
            title: `${vf.shortName}\n${formatBytesPl(vf.sizeBytes)}${item.hasPolishSubtitleFile ? ' · Napisy PL w paczce' : ''}`,
            url: `${baseUrl}/addon/${encodeURIComponent(token)}/torbox/play/${item.id}/${vf.id}`,
            ...(plSubs.length > 0 ? { subtitles: plSubs } : {}),
            behaviorHints: {
              notWebReady: false,
              filename: vf.shortName,
            },
          })),
        });
        return;
      }

      // External IMDb / TMDB lookup — searches BOTH TorBox cloud library AND external TorBox Search API
      let imdbId = '';
      let searchTitle = '';
      let season: number | null = null;
      let episode: number | null = null;

      if (rawId.startsWith('tt')) {
        const parts = rawId.split(':');
        imdbId = parts[0] || '';
        if (parts.length >= 3) {
          season = Number(parts[1]) || null;
          episode = Number(parts[2]) || null;
        }
        if (isTmdbConfigured() && (type === 'movie' || type === 'series')) {
          const meta = await fetchTmdbMeta(imdbId, type).catch(() => null);
          if (meta?.name) searchTitle = meta.name;
        }
      } else if (rawId.startsWith('tmdb:')) {
        const parts = rawId.split(':');
        const tmdbNum = parts[1] || '';
        if (parts.length >= 4) {
          season = Number(parts[2]) || null;
          episode = Number(parts[3]) || null;
        }
        if (isTmdbConfigured() && (type === 'movie' || type === 'series')) {
          const meta = await fetchTmdbMeta(`tmdb:${tmdbNum}`, type).catch(() => null);
          if (meta) {
            imdbId = meta.imdbId || '';
            searchTitle = meta.name || '';
          }
        }
      }

      const combined = await searchTorboxCombined({
        query: searchTitle,
        imdbId,
        season,
        episode,
      });

      const streams: Array<Record<string, unknown>> = [];

      for (const lib of combined.libraryMatches) {
        if (!lib.torrentId || lib.fileId === undefined) continue;
        streams.push({
          name: `TorBox Chmura\n${lib.qualityLabel} · ${lib.polishLabel}`,
          title: `[MOJA BIBLIOTEKA] ${lib.fileName}\n${formatBytesPl(lib.sizeBytes)}${lib.hasPolishSubtitleFile ? ' · Napisy PL' : ''}`,
          url: `${baseUrl}/addon/${encodeURIComponent(token)}/torbox/play/${lib.torrentId}/${lib.fileId}`,
          behaviorHints: {
            bingeGroup: `torbox-lib-${lib.torrentId}`,
            filename: lib.fileName,
          },
        });
      }

      for (const ext of combined.externalMatches.slice(0, 25)) {
        const qs = new URLSearchParams();
        if (season) qs.set('season', String(season));
        if (episode) qs.set('episode', String(episode));
        const qsSuffix = qs.toString() ? `?${qs.toString()}` : '';
        const cacheTag = ext.cached ? 'CACHE' : 'SEED';
        const seedText = ext.seeders !== null ? ` · Seed: ${ext.seeders}` : '';
        streams.push({
          name: `TorBox ${cacheTag}\n${ext.qualityLabel} · ${ext.polishLabel}`,
          title: `[ZEWNĘTRZNE] ${ext.title}\n${formatBytesPl(ext.sizeBytes)}${seedText}${ext.tracker ? ` · ${ext.tracker}` : ''}`,
          url: `${baseUrl}/addon/${encodeURIComponent(token)}/torbox/play-hash/${encodeURIComponent(ext.hash)}${qsSuffix}`,
          behaviorHints: {
            bingeGroup: `torbox-ext-${ext.hash.slice(0, 12)}`,
          },
        });
      }

      res.json({ streams });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/torbox/stream/:type/:id.json', resolveAddonToken, handleTorboxStream);

  router.get('/:token/torbox/playlist.m3u', resolveAddonToken, async (req: AddonRequest, res) => {
    try {
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.status(403).type('text/plain; charset=utf-8').send('#EXTM3U\n# Konto wygasło lub zostało zablokowane.\n');
        return;
      }

      const lockStatus = computeTorboxListLockStatus(await loadTorboxListLock(db));
      if (lockStatus.effectivelyLocked) {
        res
          .status(403)
          .type('text/plain; charset=utf-8')
          .send(`#EXTM3U\n# ${lockStatus.message}\n`);
        return;
      }

      if (!isTorboxConfigured()) {
        res.status(503).type('text/plain; charset=utf-8').send('#EXTM3U\n# TorBox API nie jest skonfigurowany na serwerze.\n');
        return;
      }

      const rawCategory = typeof req.query.category === 'string' ? req.query.category.trim() : 'all';
      const category: TorboxM3uCategory | 'all' =
        rawCategory === 'Filmy' || rawCategory === 'Seriale' || rawCategory === 'Inne'
          ? rawCategory
          : 'all';
      const dedupe = req.query.dedupe !== 'false';
      const cleanTitles = req.query.cleanTitles !== 'false';
      const forceRefresh = req.query.refresh === 'true';
      const token = String(req.params.token || '');

      const [savedPublicUrl, items] = await Promise.all([
        resolveSavedAddonPublicUrl(db),
        getTorboxLibrary(forceRefresh),
      ]);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      const {
        posters: postersByTorrentId,
        titles: titlesByTorrentId,
        matchedCount,
      } = await resolveTorboxM3uPosters(
        items,
        `${baseUrl}/addon/poster-active.png`,
      );
      const { m3u, counts } = buildTorboxM3uPlaylist(
        items,
        (torrentId, fileId) =>
          `${baseUrl}/addon/${encodeURIComponent(token)}/torbox/play/${torrentId}/${fileId}`,
        { category, postersByTorrentId, titlesByTorrentId, dedupe, cleanTitles },
      );

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline; filename="torbox-playlist.m3u"');
      res.setHeader('X-Torbox-Counts', JSON.stringify({ ...counts, posterMatchedCount: matchedCount }));
      res.send(m3u);
    } catch (err) {
      res
        .status(502)
        .type('text/plain; charset=utf-8')
        .send(`#EXTM3U\n# Błąd pobierania biblioteki TorBox: ${err instanceof Error ? err.message : 'nieznany'}\n`);
    }
  });

  router.get('/:token/torbox/play/:torrentId/:fileId', resolveAddonToken, async (req: AddonRequest, res) => {
    try {
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.status(403).json({ error: 'Abonament wygasł lub konto zostało zablokowane.' });
        return;
      }
      const lockStatus = computeTorboxListLockStatus(await loadTorboxListLock(db));
      if (lockStatus.effectivelyLocked) {
        res.status(403).json({ error: lockStatus.message });
        return;
      }
      const torrentId = Number(req.params.torrentId);
      const fileId = Number(req.params.fileId);
      const cdnUrl = await getTorboxStreamRedirectUrl(torrentId, fileId);
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(302, cdnUrl);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Nie udało się uruchomić strumienia TorBox.',
      });
    }
  });

  router.get('/:token/torbox/sub/:torrentId/:fileId', resolveAddonToken, async (req: AddonRequest, res) => {
    try {
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.status(403).end();
        return;
      }
      const torrentId = Number(req.params.torrentId);
      const fileId = Number(req.params.fileId);
      const subUrl = await getTorboxStreamRedirectUrl(torrentId, fileId);
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(302, subUrl);
    } catch {
      res.status(404).end();
    }
  });

  // =========================================================
  // Subscription-gated Jellyfin / AIOStreams -> IPTV M3U
  // =========================================================
  router.get('/:token/jellyfin/playlist.m3u', resolveAddonToken, async (req: AddonRequest, res) => {
    try {
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res
          .status(403)
          .type('text/plain; charset=utf-8')
          .send('#EXTM3U\n# Konto wygasło lub zostało zablokowane.\n');
        return;
      }

      const serverIdFilter = typeof req.query.serverId === 'string' ? req.query.serverId.trim() : '';
      const rawScope = typeof req.query.scope === 'string' ? req.query.scope.trim() : 'all';
      const scope: JellyfinM3uScope =
        rawScope === 'live' || rawScope === 'movies' || rawScope === 'series' ? rawScope : 'all';
      const forceRefresh = req.query.refresh === 'true';
      const token = String(req.params.token || '');

      const [savedPublicUrl, allServers] = await Promise.all([
        resolveSavedAddonPublicUrl(db),
        loadJellyfinServers(db),
      ]);
      const targetServers = allServers.filter(
        (s) => s.isEnabled && (!serverIdFilter || s.id === serverIdFilter),
      );

      if (targetServers.length === 0) {
        res
          .status(404)
          .type('text/plain; charset=utf-8')
          .send('#EXTM3U\n# Brak aktywnych serwerów Jellyfin skonfigurowanych w panelu.\n');
        return;
      }

      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      const batches = await Promise.all(
        targetServers.map((srv) => fetchJellyfinServerPreview(srv, forceRefresh)),
      );
      const allEntries: JellyfinMediaEntry[] = [];
      for (const b of batches) {
        if (b.ok) allEntries.push(...b.entries);
      }

      const { m3u, counts } = buildJellyfinM3uPlaylist(
        allEntries,
        (srvId, itemId) =>
          `${baseUrl}/addon/${encodeURIComponent(token)}/jellyfin/play/${encodeURIComponent(srvId)}/${encodeURIComponent(itemId)}`,
        (srvId, itemId) =>
          `${baseUrl}/addon/${encodeURIComponent(token)}/jellyfin/img/${encodeURIComponent(srvId)}/${encodeURIComponent(itemId)}`,
        { scope },
      );

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline; filename="jellyfin-iptv.m3u"');
      res.setHeader('X-Jellyfin-Counts', JSON.stringify(counts));
      res.send(m3u);
    } catch (err) {
      res
        .status(502)
        .type('text/plain; charset=utf-8')
        .send(
          `#EXTM3U\n# Błąd pobierania listy Jellyfin: ${err instanceof Error ? err.message : 'nieznany'}\n`,
        );
    }
  });

  router.get('/:token/jellyfin/play/:serverId/:itemId', resolveAddonToken, async (req: AddonRequest, res) => {
    try {
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.status(403).json({ error: 'Abonament wygasł lub konto zostało zablokowane.' });
        return;
      }
      const serverId = safeDecodeParam(req.params.serverId);
      const itemId = safeDecodeParam(req.params.itemId);
      if (!serverId || !itemId || !isSafePathSegment(itemId)) {
        res.status(400).json({ error: 'Nieprawidłowy identyfikator pozycji Jellyfin.' });
        return;
      }

      const servers = await loadJellyfinServers(db);
      const server = servers.find((s) => s.id === serverId && s.isEnabled);
      if (!server) {
        res.status(404).json({ error: 'Serwer Jellyfin nie został znaleziony lub jest wyłączony.' });
        return;
      }

      const resolved = await resolveJellyfinPlayback(server, itemId);
      if (!resolved.ok) {
        res.status(resolved.status).json({ error: resolved.error });
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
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
      const contentType = upstream.headers.get('content-type');
      if (contentType) res.setHeader('Content-Type', contentType);
      const contentLength = upstream.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      const acceptRanges = upstream.headers.get('accept-ranges');
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

      if (!upstream.body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
      res.on('close', () => {
        nodeStream.destroy();
      });
      nodeStream.pipe(res);
    } catch {
      if (!res.headersSent) {
        res.status(502).json({ error: 'Nie udało się uruchomić strumienia Jellyfin.' });
      }
    }
  });

  router.get('/:token/jellyfin/img/:serverId/:itemId', resolveAddonToken, async (req: AddonRequest, res) => {
    try {
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.status(403).end();
        return;
      }
      const serverId = safeDecodeParam(req.params.serverId);
      const itemId = safeDecodeParam(req.params.itemId);
      if (!serverId || !itemId || !isSafePathSegment(itemId)) {
        res.status(400).end();
        return;
      }
      const servers = await loadJellyfinServers(db);
      const server = servers.find((s) => s.id === serverId && s.isEnabled);
      if (!server) {
        res.status(404).end();
        return;
      }
      const img = await getJellyfinImageAuth(server, itemId);
      if (!img.ok) {
        res.status(404).end();
        return;
      }
      const upstream = await fetch(img.url, {
        method: 'GET',
        headers: img.headers,
        signal: AbortSignal.timeout(8_000),
      });
      if (!upstream.ok || !upstream.body) {
        res.status(404).end();
        return;
      }
      const ct = (upstream.headers.get('content-type') || '').toLowerCase();
      if (!ct.startsWith('image/')) {
        res.status(404).end();
        return;
      }
      res.setHeader('Content-Type', ct);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.send(buf);
    } catch {
      res.status(404).end();
    }
  });

  router.get('/:token/torbox/play-hash/:hash', resolveAddonToken, async (req: AddonRequest, res) => {
    try {
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.status(403).json({ error: 'Abonament wygasł lub konto zostało zablokowane.' });
        return;
      }
      const hash = String(req.params.hash || '').trim();
      if (!isValidInfoHash(hash)) {
        res.status(400).json({ error: 'Nieprawidłowy hash torrenta.' });
        return;
      }
      const season = req.query.season ? Number(req.query.season) || null : null;
      const episode = req.query.episode ? Number(req.query.episode) || null : null;
      const cdnUrl = await resolveAndPlayByHash(hash, season, episode);
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(302, cdnUrl);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Nie udało się pobrać źródła z cache TorBox.',
      });
    }
  });

  // =========================================================
  // Subscription-gated Polish Subtitles Addon (OpenSubtitles)
  // =========================================================
  router.get('/:token/subtitles/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      res.json(buildSubtitlesManifest(req.addonAccount!, baseUrl, req.addonToken!.tokenPrefix));
    } catch (err) {
      next(err);
    }
  });

  async function handleSubtitlesRequest(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      const account = req.addonAccount!;
      if (!isAccountActive(account) || !isOpenSubtitlesConfigured()) {
        res.json({ subtitles: [] });
        return;
      }

      const usage = await recordAddonUsageAndCheckLimit(
        db,
        account.id,
        req.addonToken!.tokenPrefix,
        'subtitles',
        req,
      );
      if (!usage.allowed) {
        res.json({ subtitles: [] });
        return;
      }

      const type = String(req.params.type || 'movie');
      const rawId = decodeURIComponent(String(req.params.id || ''));
      let imdbId = '';
      let season: number | null = null;
      let episode: number | null = null;

      if (rawId.startsWith('tt')) {
        const parts = rawId.split(':');
        imdbId = parts[0] || '';
        if (parts.length >= 3) {
          season = Number(parts[1]) || null;
          episode = Number(parts[2]) || null;
        }
      } else if (rawId.startsWith('tmdb:') && isTmdbConfigured() && (type === 'movie' || type === 'series')) {
        const parts = rawId.split(':');
        if (parts.length >= 4) {
          season = Number(parts[2]) || null;
          episode = Number(parts[3]) || null;
        }
        const meta = await fetchTmdbMeta(`tmdb:${parts[1]}`, type).catch(() => null);
        if (meta?.imdbId) imdbId = meta.imdbId;
      }

      if (!imdbId) {
        res.json({ subtitles: [] });
        return;
      }

      const items = await searchPolishSubtitles({ imdbId, season, episode });
      const token = encodeURIComponent(req.params.token);
      res.json({
        subtitles: items.map((sub) => ({
          id: `os-pl-${sub.fileId}`,
          lang: 'pol',
          url: `${baseUrl}/addon/${token}/subtitles/dl/${sub.fileId}`,
        })),
      });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/subtitles/subtitles/:type/:id.json', resolveAddonToken, handleSubtitlesRequest);
  router.get('/:token/subtitles/subtitles/:type/:id/:extra.json', resolveAddonToken, handleSubtitlesRequest);

  router.get('/:token/subtitles/dl/:fileId', resolveAddonToken, async (req: AddonRequest, res) => {
    try {
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.status(403).end();
        return;
      }
      const fileId = Number(req.params.fileId);
      const link = await getOpenSubtitleDownloadLink(fileId);
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(302, link);
    } catch {
      res.status(404).end();
    }
  });

  // =========================================================
  // Subscription-gated Trakt Sync Addon (Watchlist & History)
  // =========================================================
  router.get('/:token/trakt/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      res.json(buildTraktManifest(req.addonAccount!, baseUrl, req.addonToken!.tokenPrefix));
    } catch (err) {
      next(err);
    }
  });

  async function handleTraktCatalog(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({ metas: [buildBlockedProxyMeta(account, 'Nuvio Trakt', baseUrl, 'movie')] });
        return;
      }

      if (!isTraktConfigured()) {
        res.json({ metas: [] });
        return;
      }

      const usage = await recordAddonUsageAndCheckLimit(
        db,
        account.id,
        req.addonToken!.tokenPrefix,
        'trakt',
        req,
      );
      if (!usage.allowed) {
        res.json({ metas: [] });
        return;
      }

      const type = String(req.params.type || 'movie');
      const catalogId = String(req.params.id || '');
      if (type !== 'movie' && type !== 'series') {
        res.json({ metas: [] });
        return;
      }

      const kind: 'watchlist' | 'history' | null = catalogId.startsWith('ntrakt-watch')
        ? 'watchlist'
        : catalogId.startsWith('ntrakt-hist')
          ? 'history'
          : null;
      if (!kind) {
        res.json({ metas: [] });
        return;
      }

      const extra = parseStremioExtra(String(req.params.extra || ''));
      let items = await fetchTraktList(kind, type);
      if (extra.search) {
        const needle = extra.search.toLowerCase();
        items = items.filter((item) => item.title.toLowerCase().includes(needle));
      }

      res.json({
        metas: items.slice(extra.skip, extra.skip + 20).map((item) => ({
          id: item.id,
          type: item.type,
          name: item.title,
          poster: item.poster || `${baseUrl}/addon/poster-active.png`,
          background: item.background || `${baseUrl}/addon/banner.png`,
          description: item.description || `Zsynchronizowane z Trakt (${kind === 'watchlist' ? 'Do obejrzenia' : 'Historia'}).`,
          releaseInfo: item.year || undefined,
        })),
      });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/trakt/catalog/:type/:id.json', resolveAddonToken, handleTraktCatalog);
  router.get('/:token/trakt/catalog/:type/:id/:extra.json', resolveAddonToken, handleTraktCatalog);

  // =========================================================
  // Subscription-gated Debrid-Link (PL) Cloud Addon
  // =========================================================
  function mapDebridlinkItemToMeta(item: DebridlinkTorrentItem, baseUrl: string, includeVideos = false) {
    const primaryFile = item.videoFiles[0];
    const sizeText = formatBytesPl(primaryFile?.sizeBytes || item.sizeBytes);
    const metaId = `ndl:${item.id}`;
    const meta: Record<string, unknown> = {
      id: metaId,
      type: 'other',
      name: item.name,
      poster: `${baseUrl}/addon/poster-active.png`,
      background: `${baseUrl}/addon/banner.png`,
      description: [
        `Źródło: Chmura Debrid-Link · ${item.polishLabel} · ${item.qualityLabel} · ${sizeText}`,
        item.downloadFinished ? 'Status: Gotowy do odtwarzania' : `Status: Pobieranie (${Math.round(item.progress * 100)}%)`,
        item.hasPolishSubtitleFile ? 'Zawiera polskie napisy w paczce.' : '',
        item.videoFiles.length > 1 ? `Liczba plików wideo: ${item.videoFiles.length}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      genres: [item.polishLabel, item.qualityLabel, 'Debrid-Link'].filter(Boolean),
    };
    if (includeVideos) {
      meta.videos = item.videoFiles.map((vf, idx) => ({
        id: `ndl:${item.id}:${vf.id}`,
        title: vf.shortName,
        season: vf.season ?? 1,
        episode: vf.episode ?? idx + 1,
        overview: `${formatBytesPl(vf.sizeBytes)}${vf.isPolishSubtitle ? ' · Polskie napisy' : ''}`,
      }));
    }
    return meta;
  }

  router.get('/:token/debridlink/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      res.json(buildDebridlinkManifest(req.addonAccount!, baseUrl, req.addonToken!.tokenPrefix));
    } catch (err) {
      next(err);
    }
  });

  async function handleDebridlinkCatalog(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');

      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({ metas: [buildBlockedProxyMeta(account, 'Nuvio Debrid-Link', baseUrl, 'other')] });
        return;
      }
      if (!isDebridlinkConfigured()) {
        res.json({ metas: [] });
        return;
      }

      const catalogId = String(req.params.id || '');
      const extra = parseStremioExtra(String(req.params.extra || ''));
      const library = await getDebridlinkLibrary();
      let filtered = library.filter((item) => item.videoFiles.length > 0);
      if (catalogId === 'ndl-pl') {
        filtered = filtered.filter((item) => item.polishTag !== 'none');
      } else if (catalogId !== 'ndl-library') {
        res.json({ metas: [] });
        return;
      }
      if (extra.search) {
        const needle = extra.search.toLowerCase();
        filtered = filtered.filter(
          (item) =>
            item.name.toLowerCase().includes(needle) ||
            item.videoFiles.some((vf) => vf.shortName.toLowerCase().includes(needle)),
        );
      }
      const pageItems = filtered.slice(extra.skip, extra.skip + 20);
      const metas = await Promise.all(
        pageItems.map((item) => enrichMetaWithTmdb(mapDebridlinkItemToMeta(item, baseUrl, false), item.name)),
      );
      res.json({ metas });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/debridlink/catalog/:type/:id.json', resolveAddonToken, handleDebridlinkCatalog);
  router.get('/:token/debridlink/catalog/:type/:id/:extra.json', resolveAddonToken, handleDebridlinkCatalog);

  async function handleDebridlinkMeta(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      const account = req.addonAccount!;
      if (!isAccountActive(account)) {
        res.json({ meta: buildBlockedProxyMeta(account, 'Nuvio Debrid-Link', baseUrl, 'other') });
        return;
      }
      const rawId = decodeURIComponent(String(req.params.id || ''));
      if (!isDebridlinkConfigured() || !rawId.startsWith('ndl:')) {
        res.status(404).json({ meta: null });
        return;
      }
      const torrentId = rawId.split(':')[1] || '';
      const library = await getDebridlinkLibrary();
      const item = library.find((entry) => entry.id === torrentId);
      if (!item) {
        res.status(404).json({ meta: null });
        return;
      }
      const meta = await enrichMetaWithTmdb(mapDebridlinkItemToMeta(item, baseUrl, true), item.name);
      res.json({ meta });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/debridlink/meta/:type/:id.json', resolveAddonToken, handleDebridlinkMeta);

  async function buildDebridlinkStreamsForRequest(req: AddonRequest, baseUrl: string): Promise<Array<Record<string, unknown>>> {
    if (!isDebridlinkConfigured()) return [];
    const token = encodeURIComponent(req.params.token);
    const type = String(req.params.type || 'movie');
    const rawId = decodeURIComponent(String(req.params.id || ''));

    if (rawId.startsWith('ndl:')) {
      const parts = rawId.split(':');
      const torrentId = parts[1] || '';
      const explicitFileId = parts.length >= 3 ? parts[2] : null;
      const library = await getDebridlinkLibrary();
      const item = library.find((entry) => entry.id === torrentId);
      if (!item) return [];
      const filesToShow = explicitFileId ? item.videoFiles.filter((vf) => vf.id === explicitFileId) : item.videoFiles;
      return filesToShow.map((vf) => ({
        name: `Debrid-Link\n${item.qualityLabel} · ${item.polishLabel}`,
        title: `${vf.shortName}\n${formatBytesPl(vf.sizeBytes)}${item.hasPolishSubtitleFile ? ' · Napisy PL w paczce' : ''}`,
        url: `${baseUrl}/addon/${token}/debridlink/play/${encodeURIComponent(item.id)}/${encodeURIComponent(vf.id)}`,
        behaviorHints: { notWebReady: false, filename: vf.shortName },
      }));
    }

    let searchTitle = '';
    let season: number | null = null;
    let episode: number | null = null;
    if ((rawId.startsWith('tt') || rawId.startsWith('tmdb:')) && isTmdbConfigured() && (type === 'movie' || type === 'series')) {
      const parts = rawId.split(':');
      if (rawId.startsWith('tt')) {
        if (parts.length >= 3) {
          season = Number(parts[1]) || null;
          episode = Number(parts[2]) || null;
        }
        const meta = await fetchTmdbMeta(parts[0] || '', type).catch(() => null);
        if (meta?.name) searchTitle = meta.name;
      } else {
        if (parts.length >= 4) {
          season = Number(parts[2]) || null;
          episode = Number(parts[3]) || null;
        }
        const meta = await fetchTmdbMeta(`tmdb:${parts[1]}`, type).catch(() => null);
        if (meta?.name) searchTitle = meta.name;
      }
    }
    if (!searchTitle) return [];

    const matches = await searchDebridlinkLibrary({ query: searchTitle, season, episode });
    return matches.map((lib) => ({
      name: `Debrid-Link\n${lib.qualityLabel} · ${lib.polishLabel}`,
      title: `[DEBRID-LINK] ${lib.fileName}\n${formatBytesPl(lib.sizeBytes)}${lib.hasPolishSubtitleFile ? ' · Napisy PL' : ''}`,
      url: `${baseUrl}/addon/${token}/debridlink/play/${encodeURIComponent(lib.torrentId)}/${encodeURIComponent(lib.fileId)}`,
      behaviorHints: { bingeGroup: `dl-${lib.torrentId}`, filename: lib.fileName },
    }));
  }

  async function handleDebridlinkStream(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      if (!isAccountActive(req.addonAccount!)) {
        res.json({
          streams: [
            {
              name: 'Nuvio Debrid-Link',
              title: 'Abonament wygasł lub konto zostało zablokowane.',
              externalUrl: baseUrl,
            },
          ],
        });
        return;
      }
      const streams = await buildDebridlinkStreamsForRequest(req, baseUrl);
      res.json({ streams });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/debridlink/stream/:type/:id.json', resolveAddonToken, handleDebridlinkStream);

  router.get('/:token/debridlink/play/:torrentId/:fileId', resolveAddonToken, async (req: AddonRequest, res) => {
    try {
      if (!isAccountActive(req.addonAccount!)) {
        res.status(403).json({ error: 'Abonament wygasł lub konto zostało zablokowane.' });
        return;
      }
      const streamUrl = await getDebridlinkStreamUrl(String(req.params.torrentId || ''), String(req.params.fileId || ''));
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(302, streamUrl);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Nie udało się uruchomić strumienia Debrid-Link.',
      });
    }
  });

  // =========================================================
  // Unified All-in-One Addon (Single stable AIO & Stream URL)
  // Serves Account Status + enabled external addons (AIOStreams, AIOMetadata, etc.)
  // with bounded caching to keep responses fast and avoid upstream rate limits.
  // =========================================================
  const proxyManifestCache = new Map<
    string,
    { expiresAt: number; manifest: Record<string, unknown> | null; upstreamBaseUrl: string }
  >();
  const proxyResourceCache = new Map<string, { expiresAt: number; value: unknown }>();
  const MAX_PROXY_RESOURCE_CACHE = 400;

  function getCachedProxyResource<T>(key: string): T | null {
    const entry = proxyResourceCache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      proxyResourceCache.delete(key);
      return null;
    }
    return entry.value as T;
  }

  function setCachedProxyResource(key: string, value: unknown, ttlMs: number) {
    if (proxyResourceCache.size >= MAX_PROXY_RESOURCE_CACHE) {
      const now = Date.now();
      for (const [k, v] of proxyResourceCache.entries()) {
        if (v.expiresAt <= now) proxyResourceCache.delete(k);
      }
      if (proxyResourceCache.size >= MAX_PROXY_RESOURCE_CACHE) {
        const oldest = proxyResourceCache.keys().next().value;
        if (oldest !== undefined) proxyResourceCache.delete(oldest);
      }
    }
    proxyResourceCache.set(key, { expiresAt: Date.now() + ttlMs, value });
  }

  async function loadEnabledProxyManifests(): Promise<
    Array<{
      proxy: ProxiedAddonRecord;
      upstreamBaseUrl: string;
      upstreamSearch: string;
      manifest: Record<string, unknown> | null;
      resources: Set<string>;
    }>
  > {
    const enabledProxies = await db
      .select()
      .from(proxiedAddons)
      .where(eq(proxiedAddons.isEnabled, true))
      .orderBy(asc(proxiedAddons.sortOrder), asc(proxiedAddons.createdAt));

    return Promise.all(
      enabledProxies.map(async (proxy) => {
        const validated = validateUpstreamManifestUrl(proxy.upstreamManifestUrl);
        if (!validated.valid || !validated.manifestUrl || !validated.upstreamBaseUrl) {
          return {
            proxy,
            upstreamBaseUrl: '',
            upstreamSearch: '',
            manifest: null,
            resources: new Set<string>(),
          };
        }
        const upstreamSearch = validated.upstreamSearch || '';
        const cached = proxyManifestCache.get(proxy.id);
        let manifest: Record<string, unknown> | null = null;
        if (cached && cached.expiresAt > Date.now() && cached.upstreamBaseUrl === validated.upstreamBaseUrl) {
          manifest = cached.manifest;
        } else {
          const fetched = await fetchUpstreamJson(validated.manifestUrl, 10_000);
          manifest =
            fetched.ok && fetched.data && typeof fetched.data === 'object'
              ? (fetched.data as Record<string, unknown>)
              : null;
          if (!manifest) {
            console.warn(
              `[Proxy manifest] ${safeUpstreamHost(validated.upstreamBaseUrl)} -> HTTP ${fetched.status ?? 502} (${fetched.latencyMs}ms): ${fetched.error || 'błąd'}`,
            );
          }
          proxyManifestCache.set(proxy.id, {
            expiresAt: Date.now() + (manifest ? 5 * 60 * 1000 : 15 * 1000),
            manifest,
            upstreamBaseUrl: validated.upstreamBaseUrl,
          });
        }
        const resources = new Set<string>();
        const rawResources = Array.isArray(manifest?.resources) ? manifest!.resources : [];
        for (const r of rawResources) {
          if (typeof r === 'string') {
            resources.add(r);
          } else if (r && typeof r === 'object' && typeof (r as { name?: unknown }).name === 'string') {
            resources.add((r as { name: string }).name);
          }
        }
        return { proxy, upstreamBaseUrl: validated.upstreamBaseUrl, upstreamSearch, manifest, resources };
      }),
    );
  }

  async function fetchMergedExternalStreams(
    type: string,
    rawId: string,
  ): Promise<Array<Record<string, unknown>>> {
    const loaded = await loadEnabledProxyManifests();
    const streamProxies = loaded.filter(
      (entry) => entry.upstreamBaseUrl && (entry.resources.size === 0 || entry.resources.has('stream')),
    );
    if (streamProxies.length === 0) return [];

    const proxySignature = streamProxies.map((entry) => entry.proxy.id).join(',');
    const cacheKey = `stream:${proxySignature}:${type}:${rawId}`;
    const cached = getCachedProxyResource<Array<Record<string, unknown>>>(cacheKey);
    if (cached) return cached;

    let allSucceeded = true;
    const results = await Promise.all(
      streamProxies.map(async (entry) => {
        const targetUrl = `${entry.upstreamBaseUrl}/stream/${encodeStremioPathSegment(type)}/${encodeStremioPathSegment(rawId)}.json${entry.upstreamSearch}`;
        const fetched = await fetchUpstreamJson(targetUrl, 25_000);
        if (!fetched.ok || !fetched.data || typeof fetched.data !== 'object') {
          allSucceeded = false;
          console.warn(
            `[AIO stream] ${safeUpstreamHost(entry.upstreamBaseUrl)} -> HTTP ${fetched.status ?? 502} (${fetched.latencyMs}ms): ${fetched.error || 'błąd'}`,
          );
          return [];
        }
        const streams = (fetched.data as { streams?: unknown }).streams;
        return Array.isArray(streams) ? (streams as Array<Record<string, unknown>>) : [];
      }),
    );
    const merged = results.flat();
    // Only cache when every upstream succeeded so a slow/failing scraper never locks in partial results
    if (allSucceeded && merged.length > 0) {
      setCachedProxyResource(cacheKey, merged, 30 * 1000);
    }
    return merged;
  }

  async function fetchExternalMetaFallback(
    type: string,
    rawId: string,
  ): Promise<Record<string, unknown> | null> {
    const cacheKey = `meta:${type}:${rawId}`;
    const cached = getCachedProxyResource<Record<string, unknown>>(cacheKey);
    if (cached) return cached;

    const loaded = await loadEnabledProxyManifests();
    const metaProxies = loaded.filter(
      (entry) => entry.upstreamBaseUrl && (entry.resources.size === 0 || entry.resources.has('meta')),
    );
    for (const entry of metaProxies) {
      const targetUrl = `${entry.upstreamBaseUrl}/meta/${encodeURIComponent(type)}/${encodeURIComponent(rawId)}.json`;
      const fetched = await fetchUpstreamJson(targetUrl, 6000);
      if (fetched.ok && fetched.data && typeof fetched.data === 'object') {
        const meta = (fetched.data as { meta?: unknown }).meta;
        if (meta && typeof meta === 'object') {
          const obj = meta as Record<string, unknown>;
          setCachedProxyResource(cacheKey, obj, 10 * 60 * 1000);
          return obj;
        }
      }
    }
    return null;
  }

  router.get('/:token/all/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      const [savedPublicUrl, loadedProxies, webdavServers] = await Promise.all([
        resolveSavedAddonPublicUrl(db),
        loadEnabledProxyManifests().catch(() => []),
        loadWebdavServers(db).catch(() => []),
      ]);
      const enabledWebdav = webdavServers.filter((s) => s.isEnabled);
      const externalCatalogs: Array<Record<string, unknown>> = [];
      const externalNames: string[] = [];
      const extraIdPrefixes = new Set<string>();
      for (const entry of loadedProxies) {
        if (!entry.upstreamBaseUrl) continue;
        externalNames.push(entry.proxy.name);
        const manifest = entry.manifest;
        if (Array.isArray(manifest?.idPrefixes)) {
          for (const p of manifest!.idPrefixes) {
            if (typeof p === 'string' && p.trim()) extraIdPrefixes.add(p.trim());
          }
        }
        const rawCatalogs = Array.isArray(manifest?.catalogs) ? manifest!.catalogs : [];
        for (const cat of rawCatalogs.slice(0, 30)) {
          if (!cat || typeof cat !== 'object') continue;
          const c = cat as Record<string, unknown>;
          const catType = typeof c.type === 'string' ? c.type : 'movie';
          const catId = typeof c.id === 'string' ? c.id : '';
          if (!catId) continue;
          externalCatalogs.push({
            ...c,
            type: catType,
            id: `npx:${entry.proxy.id}:${catId}`,
            name: typeof c.name === 'string' && c.name.trim() ? c.name : `${entry.proxy.name}`,
          });
        }
      }
      if (enabledWebdav.length > 0) {
        extraIdPrefixes.add('nwd:');
        for (const srv of enabledWebdav) {
          externalNames.push(`WebDAV: ${srv.name}`);
          externalCatalogs.push({
            type: 'other',
            id: `nwd:${srv.id}`,
            name: `WebDAV — ${srv.name}`,
            extra: [
              { name: 'search', isRequired: false },
              { name: 'skip', isRequired: false },
            ],
          });
        }
      }
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      res.setHeader('Cache-Control', 'no-store');
      res.json(
        buildAllInOneManifest({
          account: req.addonAccount!,
          baseUrl,
          tokenPrefix: req.addonToken!.tokenPrefix,
          externalAddonNames: externalNames,
          externalCatalogs,
          extraIdPrefixes: Array.from(extraIdPrefixes),
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  async function handleWebdavCatalog(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      if (!isAccountActive(req.addonAccount!)) {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ metas: [buildBlockedProxyMeta(req.addonAccount!, 'Nuvio WebDAV', baseUrl, 'other')] });
        return;
      }
      const usage = await recordAddonUsageAndCheckLimit(
        db,
        req.addonAccount!.id,
        req.addonToken!.tokenPrefix,
        'webdav',
        req,
      );
      if (!usage.allowed) {
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          metas: [
            {
              id: 'nwd:limit',
              type: 'other',
              name: `Przekroczono limit urządzeń (${usage.activeDevices}/${usage.maxDevices})`,
              poster: `${baseUrl}/addon/poster-blocked.png`,
              description: 'Zbyt wiele urządzeń korzysta jednocześnie z tego konta.',
            },
          ],
        });
        return;
      }
      const catalogId = safeDecodeParam(req.params.id);
      const serverId = catalogId.startsWith('nwd:') ? catalogId.slice(4) : '';
      const servers = await loadWebdavServers(db);
      const server = servers.find((s) => s.id === serverId && s.isEnabled);
      if (!server) {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ metas: [] });
        return;
      }
      const extra = parseStremioExtra(req.params.extra ? String(req.params.extra) : '');
      const listed = await listWebdavVideosRecursive(server, 2, 200);
      if (!listed.ok) {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ metas: [] });
        return;
      }
      let filtered = listed.videos;
      if (extra.search) {
        const needle = extra.search.toLowerCase();
        filtered = filtered.filter(
          (v) => v.name.toLowerCase().includes(needle) || v.path.toLowerCase().includes(needle),
        );
      }
      const page = filtered.slice(extra.skip, extra.skip + 20);
      const metas = await Promise.all(
        page.map((video) => {
          const id = encodeWebdavPathId(server.id, video.path);
          const cleanName = video.name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[._]+/g, ' ').trim() || video.name;
          const sizeLabel = formatWebdavBytes(video.size);
          const folder = video.path.slice(0, video.path.lastIndexOf('/')) || '/';
          const baseMeta: Record<string, unknown> = {
            id,
            type: 'other',
            name: cleanName,
            poster: `${baseUrl}/addon/poster-active.png`,
            posterShape: 'poster',
            background: `${baseUrl}/addon/banner.png`,
            description: [
              `Serwer WebDAV: ${server.name}`,
              `Folder: ${folder}`,
              ...(sizeLabel ? [`Rozmiar: ${sizeLabel}`] : []),
              `Plik: ${video.name}`,
            ].join('\n'),
          };
          return enrichMetaWithTmdb(baseMeta, video.name);
        }),
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({ metas });
    } catch (err) {
      next(err);
    }
  }

  async function handleWebdavMeta(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      if (!isAccountActive(req.addonAccount!)) {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ meta: buildBlockedProxyMeta(req.addonAccount!, 'Nuvio WebDAV', baseUrl, 'other') });
        return;
      }
      const rawId = safeDecodeParam(req.params.id);
      const decoded = decodeWebdavPathId(rawId);
      if (!decoded) {
        res.status(404).json({ meta: null });
        return;
      }
      const servers = await loadWebdavServers(db);
      const server = servers.find((s) => s.id === decoded.serverId && s.isEnabled);
      if (!server) {
        res.status(404).json({ meta: null });
        return;
      }
      const filename = decoded.relativePath.split('/').pop() || 'Wideo WebDAV';
      const cleanName = filename.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[._]+/g, ' ').trim() || filename;
      const folder = decoded.relativePath.slice(0, decoded.relativePath.lastIndexOf('/')) || '/';
      const baseMeta: Record<string, unknown> = {
        id: rawId,
        type: 'other',
        name: cleanName,
        poster: `${baseUrl}/addon/poster-active.png`,
        posterShape: 'poster',
        background: `${baseUrl}/addon/banner.png`,
        description: `Serwer WebDAV: ${server.name}\nFolder: ${folder}\nPlik: ${filename}`,
      };
      const meta = await enrichMetaWithTmdb(baseMeta, filename);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ meta });
    } catch (err) {
      next(err);
    }
  }

  async function handleWebdavStream(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      if (!isAccountActive(req.addonAccount!)) {
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          streams: [
            {
              name: 'Nuvio WebDAV',
              title: 'Abonament wygasł lub konto zostało zablokowane.',
              externalUrl: baseUrl,
            },
          ],
        });
        return;
      }
      const usage = await recordAddonUsageAndCheckLimit(
        db,
        req.addonAccount!.id,
        req.addonToken!.tokenPrefix,
        'webdav',
        req,
      );
      if (!usage.allowed) {
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          streams: [
            {
              name: 'Nuvio WebDAV',
              title: `Przekroczono limit urządzeń (${usage.activeDevices}/${usage.maxDevices}).`,
              externalUrl: baseUrl,
            },
          ],
        });
        return;
      }
      const rawId = safeDecodeParam(req.params.id);
      const decoded = decodeWebdavPathId(rawId);
      if (!decoded) {
        res.json({ streams: [] });
        return;
      }
      const servers = await loadWebdavServers(db);
      const server = servers.find((s) => s.id === decoded.serverId && s.isEnabled);
      if (!server) {
        res.json({ streams: [] });
        return;
      }
      const rawToken = String(req.params.token || '').trim();
      const b64Path = Buffer.from(decoded.relativePath, 'utf8').toString('base64url');
      const filename = decoded.relativePath.split('/').pop() || 'Wideo';
      const cleanName = filename.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[._]+/g, ' ').trim() || filename;
      void recordAccountWatchEvent(db, {
        accountRefId: req.addonAccount!.id,
        rawType: 'other',
        contentId: rawId,
        sourceKind: 'webdav',
        req,
        explicitTitle: cleanName,
      });
      const playUrl = `${baseUrl}/addon/${encodeURIComponent(rawToken)}/webdav/play/${encodeURIComponent(server.id)}/${b64Path}`;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        streams: [
          {
            name: `WebDAV • ${server.name}`,
            title: filename,
            url: playUrl,
          },
        ],
      });
    } catch (err) {
      next(err);
    }
  }

  // Range-capable authenticated WebDAV stream proxy (keeps credentials strictly server-side)
  router.get('/:token/webdav/play/:serverId/:encodedPath', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      if (!isAccountActive(req.addonAccount!)) {
        res.status(403).send('Abonament wygasł lub konto zostało zablokowane.');
        return;
      }
      const usage = await recordAddonUsageAndCheckLimit(
        db,
        req.addonAccount!.id,
        req.addonToken!.tokenPrefix,
        'webdav',
        req,
      );
      if (!usage.allowed) {
        res.status(429).send(`Przekroczono limit urządzeń (${usage.activeDevices}/${usage.maxDevices}).`);
        return;
      }
      const serverId = String(req.params.serverId || '').trim();
      const encodedPath = String(req.params.encodedPath || '').trim();
      if (!encodedPath || encodedPath.length > 2048) {
        res.status(400).send('Nieprawidłowy identyfikator pliku.');
        return;
      }
      let relativePath = '';
      try {
        relativePath = Buffer.from(encodedPath, 'base64url').toString('utf8');
      } catch {
        res.status(400).send('Nieprawidłowy identyfikator pliku.');
        return;
      }
      if (!relativePath.startsWith('/')) {
        res.status(400).send('Nieprawidłowa ścieżka pliku.');
        return;
      }
      const servers = await loadWebdavServers(db);
      const server = servers.find((s) => s.id === serverId && s.isEnabled);
      if (!server) {
        res.status(404).send('Nie znaleziono aktywnego serwera WebDAV.');
        return;
      }
      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      if (!rangeHeader || /^bytes=0-/i.test(rangeHeader.trim())) {
        const filename = relativePath.split('/').pop() || 'Wideo';
        const cleanName = filename.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[._]+/g, ' ').trim() || filename;
        void recordAccountWatchEvent(db, {
          accountRefId: req.addonAccount!.id,
          rawType: 'other',
          contentId: `nwd:${server.id}:${relativePath}`,
          sourceKind: 'webdav',
          req,
          explicitTitle: cleanName,
        });
      }
      const upstream = await fetchWebdavStreamResponse(server, relativePath, rangeHeader);
      if (!upstream.ok || !upstream.response) {
        res.status(upstream.status || 502).send(upstream.error || 'Błąd strumienia WebDAV.');
        return;
      }
      const upRes = upstream.response;
      res.status(upRes.status);
      const safeFilename = upstream.filename || 'video.mp4';
      const contentType = sanitizeSafeMediaContentType(upRes.headers.get('content-type'), safeFilename);
      res.setHeader('Content-Type', contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `inline; filename="${sanitizeDispositionFilename(safeFilename)}"`);
      res.setHeader('Accept-Ranges', upRes.headers.get('accept-ranges') || 'bytes');
      const contentLength = upRes.headers.get('content-length');
      if (contentLength) res.setHeader('Content-Length', contentLength);
      const contentRange = upRes.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      res.setHeader('Cache-Control', 'no-store');

      if (!upRes.body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(upRes.body as unknown as import('node:stream/web').ReadableStream);
      req.on('close', () => {
        if (!nodeStream.destroyed) nodeStream.destroy();
      });
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.end();
      });
      nodeStream.pipe(res);
    } catch (err) {
      next(err);
    }
  });

  // Standalone WebDAV addon endpoints
  router.get('/:token/webdav/manifest.json', resolveAddonToken, async (req: AddonRequest, res, next) => {
    try {
      const [savedPublicUrl, servers] = await Promise.all([
        resolveSavedAddonPublicUrl(db),
        loadWebdavServers(db).catch(() => []),
      ]);
      const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
      const enabled = servers.filter((s) => s.isEnabled);
      const account = req.addonAccount!;
      const isActive = isAccountActive(account);
      const safeSuffix = req.addonToken!.tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'webdav';
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        id: isActive ? `pro.nuvio.webdav.${safeSuffix}` : `pro.nuvio.webdav.${safeSuffix}.blocked`,
        version: '1.0.0',
        name: isActive
          ? `Nuvio WebDAV • ${formatRemainingShortPl(account.endDate, account.status)}`
          : account.status === 'suspended'
            ? '[ZABLOKOWANE] Nuvio WebDAV'
            : '[WYGASŁO] Nuvio WebDAV',
        description: isActive
          ? `Biblioteka plików wideo z podłączonych serwerów WebDAV (${enabled.map((s) => s.name).join(', ') || 'brak aktywnych serwerów'}).`
          : 'Abonament wygasł lub konto zostało zablokowane.',
        logo: `${baseUrl}/addon/logo.png`,
        background: `${baseUrl}/addon/banner.png`,
        resources: ['catalog', 'meta', 'stream'],
        types: ['other'],
        idPrefixes: ['nwd:'],
        catalogs: enabled.map((srv) => ({
          type: 'other',
          id: `nwd:${srv.id}`,
          name: `WebDAV — ${srv.name}`,
          extra: [
            { name: 'search', isRequired: false },
            { name: 'skip', isRequired: false },
          ],
        })),
        behaviorHints: { configurable: false, configurationRequired: false },
      });
    } catch (err) {
      next(err);
    }
  });
  router.get('/:token/webdav/catalog/:type/:id.json', resolveAddonToken, handleWebdavCatalog);
  router.get('/:token/webdav/catalog/:type/:id/:extra.json', resolveAddonToken, handleWebdavCatalog);
  router.get('/:token/webdav/meta/:type/:id.json', resolveAddonToken, handleWebdavMeta);
  router.get('/:token/webdav/stream/:type/:id.json', resolveAddonToken, handleWebdavStream);

  async function handleUnifiedCatalog(req: AddonRequest, res: Response, next: NextFunction) {
    const catalogId = safeDecodeParam(req.params.id);
    if (catalogId === 'nmp-status') return handleCatalog(req, res, next);
    if (catalogId.startsWith('nwd:')) return handleWebdavCatalog(req, res, next);
    if (catalogId.startsWith('npx:')) {
      try {
        if (!isAccountActive(req.addonAccount!)) {
          const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
          const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
          res.setHeader('Cache-Control', 'no-store');
          res.json({ metas: [buildBlockedProxyMeta(req.addonAccount!, 'Nuvio All-in-One', baseUrl, 'movie')] });
          return;
        }
        const usage = await recordAddonUsageAndCheckLimit(
          db,
          req.addonAccount!.id,
          req.addonToken!.tokenPrefix,
          'account',
          req,
        );
        if (!usage.allowed) {
          const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
          const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
          res.setHeader('Cache-Control', 'no-store');
          res.json({
            metas: [
              {
                id: 'nmp:limit',
                type: 'movie',
                name: `Przekroczono limit urządzeń (${usage.activeDevices}/${usage.maxDevices})`,
                poster: `${baseUrl}/addon/poster-blocked.png`,
                description: 'Zbyt wiele urządzeń korzysta jednocześnie z tego konta.',
              },
            ],
          });
          return;
        }
        const firstSep = catalogId.indexOf(':');
        const secondSep = catalogId.indexOf(':', firstSep + 1);
        if (secondSep <= firstSep) {
          res.json({ metas: [] });
          return;
        }
        const proxyId = catalogId.slice(firstSep + 1, secondSep);
        const upstreamCatalogId = catalogId.slice(secondSep + 1);
        const type = String(req.params.type || 'movie');
        const extraParam = req.params.extra ? String(req.params.extra) : '';
        const cacheKey = `cat:${proxyId}:${type}:${upstreamCatalogId}:${extraParam}`;
        const cached = getCachedProxyResource<Record<string, unknown>>(cacheKey);
        if (cached) {
          res.setHeader('Cache-Control', 'no-store');
          res.json(cached);
          return;
        }

        const [proxyRow] = await db
          .select()
          .from(proxiedAddons)
          .where(and(eq(proxiedAddons.id, proxyId), eq(proxiedAddons.isEnabled, true)))
          .limit(1);
        if (!proxyRow) {
          res.json({ metas: [] });
          return;
        }
        const validated = validateUpstreamManifestUrl(proxyRow.upstreamManifestUrl);
        if (!validated.valid || !validated.upstreamBaseUrl) {
          res.json({ metas: [] });
          return;
        }
        const extraRaw = extraParam ? `/${encodeURIComponent(extraParam)}` : '';
        const targetUrl = `${validated.upstreamBaseUrl}/catalog/${encodeURIComponent(type)}/${encodeURIComponent(upstreamCatalogId)}${extraRaw}.json`;
        const fetched = await fetchUpstreamJson(targetUrl, 8000);
        res.setHeader('Cache-Control', 'no-store');
        if (fetched.ok && fetched.data && typeof fetched.data === 'object') {
          setCachedProxyResource(cacheKey, fetched.data, 2 * 60 * 1000);
          res.json(fetched.data);
          return;
        }
        res.json({ metas: [] });
      } catch (err) {
        next(err);
      }
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ metas: [] });
  }

  router.get('/:token/all/catalog/:type/:id.json', resolveAddonToken, handleUnifiedCatalog);
  router.get('/:token/all/catalog/:type/:id/:extra.json', resolveAddonToken, handleUnifiedCatalog);

  async function handleUnifiedMeta(req: AddonRequest, res: Response, next: NextFunction) {
    const rawId = safeDecodeParam(req.params.id);
    const type = String(req.params.type || 'movie');
    if (rawId.startsWith('nmp:')) return handleStatusMeta(req, res, next);
    if (rawId.startsWith('nwd:')) return handleWebdavMeta(req, res, next);
    try {
      if (!isAccountActive(req.addonAccount!)) {
        const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
        const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ meta: buildBlockedProxyMeta(req.addonAccount!, 'Nuvio All-in-One', baseUrl, type) });
        return;
      }
      const usage = await recordAddonUsageAndCheckLimit(
        db,
        req.addonAccount!.id,
        req.addonToken!.tokenPrefix,
        'account',
        req,
      );
      if (!usage.allowed) {
        const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
        const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          meta: {
            id: rawId,
            type,
            name: `Przekroczono limit urządzeń (${usage.activeDevices}/${usage.maxDevices})`,
            poster: `${baseUrl}/addon/poster-blocked.png`,
            description: 'Zbyt wiele urządzeń korzysta jednocześnie z tego konta.',
          },
        });
        return;
      }
      const extMeta = await fetchExternalMetaFallback(type, rawId);
      res.setHeader('Cache-Control', 'no-store');
      if (extMeta) {
        res.json({ meta: extMeta });
        return;
      }
      res.status(404).json({ meta: null });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/all/meta/:type/:id.json', resolveAddonToken, handleUnifiedMeta);

  async function handleUnifiedStream(req: AddonRequest, res: Response, next: NextFunction) {
    const rawId = safeDecodeParam(req.params.id);
    const type = String(req.params.type || 'movie');
    if (rawId.startsWith('nwd:')) return handleWebdavStream(req, res, next);
    try {
      if (!isAccountActive(req.addonAccount!)) {
        const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
        const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          streams: [
            {
              name: 'Nuvio All-in-One',
              title: 'Abonament wygasł lub konto zostało zablokowane.',
              externalUrl: baseUrl,
            },
          ],
        });
        return;
      }
      const usage = await recordAddonUsageAndCheckLimit(
        db,
        req.addonAccount!.id,
        req.addonToken!.tokenPrefix,
        'account',
        req,
      );
      if (!usage.allowed) {
        const savedPublicUrl = await resolveSavedAddonPublicUrl(db);
        const baseUrl = buildAddonBaseUrl(req, null, savedPublicUrl);
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          streams: [
            {
              name: 'Nuvio All-in-One',
              title: `Przekroczono limit urządzeń (${usage.activeDevices}/${usage.maxDevices}).`,
              externalUrl: baseUrl,
            },
          ],
        });
        return;
      }
      void recordAccountWatchEvent(db, {
        accountRefId: req.addonAccount!.id,
        rawType: type,
        contentId: rawId,
        sourceKind: 'aio',
        req,
        resolveTitle: async (mediaType, baseId) => {
          const extMeta = await fetchExternalMetaFallback(mediaType, baseId).catch(() => null);
          if (extMeta && typeof extMeta.name === 'string' && extMeta.name.trim()) {
            return extMeta.name.trim();
          }
          if (baseId.startsWith('tt') && (mediaType === 'movie' || mediaType === 'series')) {
            const cinemeta = await fetchUpstreamJson(
              `https://v3-cinemeta.strem.io/meta/${encodeURIComponent(mediaType)}/${encodeURIComponent(baseId)}.json`,
              4000,
            ).catch(() => null);
            const metaObj =
              cinemeta && cinemeta.ok && cinemeta.data && typeof cinemeta.data === 'object'
                ? (cinemeta.data as { meta?: { name?: unknown } }).meta
                : null;
            if (metaObj && typeof metaObj.name === 'string' && metaObj.name.trim()) {
              return metaObj.name.trim();
            }
          }
          if (baseId.startsWith('tmdb:') && isTmdbConfigured()) {
            const tmdbMeta = await fetchTmdbMeta(
              baseId,
              mediaType === 'series' ? 'series' : 'movie',
            ).catch(() => null);
            if (tmdbMeta && typeof tmdbMeta.name === 'string' && tmdbMeta.name.trim()) {
              return tmdbMeta.name.trim();
            }
          }
          return null;
        },
      });
      const externalStreams = await fetchMergedExternalStreams(type, rawId).catch(() => []);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ streams: externalStreams });
    } catch (err) {
      next(err);
    }
  }

  router.get('/:token/all/stream/:type/:id.json', resolveAddonToken, handleUnifiedStream);
  router.get('/:token/all/stream/:type/:id/:extra.json', resolveAddonToken, handleUnifiedStream);

  router.get('/:token/all/subtitles/:type/:id.json', resolveAddonToken, handleSubtitlesRequest);
  router.get('/:token/all/subtitles/:type/:id/:extra.json', resolveAddonToken, handleSubtitlesRequest);

  return router;
}

export function buildTmdbManifest(
  account: Pick<AccountRecord, 'login' | 'status' | 'endDate'> | null,
  baseUrl: string,
  tokenPrefix: string,
  movieGenres: string[] = [],
  seriesGenres: string[] = [],
  customLists: Array<Pick<TmdbCustomListRecord, 'id' | 'name' | 'description' | 'contentType'>> = [],
) {
  const safeIdSuffix = tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'tmdb';

  if (account) {
    const isSuspended = account.status === 'suspended';
    const isActive = account.status === 'active' && Date.parse(account.endDate) > Date.now();
    if (!isActive) {
      return {
        id: `pro.nuvio.tmdb.${safeIdSuffix}.blocked`,
        version: '1.0.0',
        name: isSuspended ? '[ZABLOKOWANE] Nuvio TMDB' : '[WYGASŁO] Nuvio TMDB',
        description: isSuspended
          ? 'Dostęp do katalogu TMDB został zablokowany przez administratora.'
          : `Abonament konta ${account.login} wygasł (${formatDatePl(account.endDate)}).`,
        logo: `${baseUrl}/addon/logo.png`,
        background: `${baseUrl}/addon/banner.png`,
        resources: ['catalog', 'meta'],
        types: ['movie', 'series'],
        idPrefixes: ['tmdb:', 'tt'],
        catalogs: [
          {
            type: 'movie',
            id: 'ntmdb-trending-movie',
            name: isSuspended ? 'TMDB zablokowane' : 'TMDB wygasłe',
          },
        ],
      };
    }
  }

  const shortRemaining = account ? formatRemainingShortPl(account.endDate, account.status) : 'Podgląd';
  const fullRemaining = account ? formatRemainingPl(account.endDate, account.status) : 'Aktywny podgląd';
  const movieExtra = [
    { name: 'search', isRequired: false },
    { name: 'skip', isRequired: false },
    ...(movieGenres.length > 0 ? [{ name: 'genre', isRequired: false, options: movieGenres.slice(0, 30) }] : []),
  ];
  const seriesExtra = [
    { name: 'search', isRequired: false },
    { name: 'skip', isRequired: false },
    ...(seriesGenres.length > 0 ? [{ name: 'genre', isRequired: false, options: seriesGenres.slice(0, 30) }] : []),
  ];

  const builtInCatalogs = BUILT_IN_TMDB_CATALOGS.map((cat) => ({
    type: cat.type,
    id: cat.id,
    name: cat.name,
    description: cat.description,
    extra: cat.supportsGenre
      ? cat.type === 'series'
        ? seriesExtra
        : movieExtra
      : [{ name: 'skip', isRequired: false }],
  }));

  const customCatalogs: Array<Record<string, unknown>> = [];
  for (const list of customLists) {
    const desc =
      list.description.trim() ||
      `Własna lista TMDB „${list.name}” — tytuły, plakaty, opisy i oceny po polsku.`;
    const extra = [
      { name: 'search', isRequired: false },
      { name: 'skip', isRequired: false },
    ];
    if (list.contentType === 'movie' || list.contentType === 'both') {
      const needsSuffix = list.contentType === 'both' && !/film/i.test(list.name);
      customCatalogs.push({
        type: 'movie',
        id: `ntmdb-list-${list.id}`,
        name: needsSuffix ? `${list.name} (Filmy)` : list.name,
        description: desc,
        extra,
      });
    }
    if (list.contentType === 'series' || list.contentType === 'both') {
      const needsSuffix = list.contentType === 'both' && !/serial/i.test(list.name);
      customCatalogs.push({
        type: 'series',
        id: `ntmdb-list-${list.id}`,
        name: needsSuffix ? `${list.name} (Seriale)` : list.name,
        description: desc,
        extra,
      });
    }
  }

  const catalogLines = [
    ...BUILT_IN_TMDB_CATALOGS.map((c) => `• ${c.name}: ${c.description}`),
    ...(customLists.length > 0
      ? customLists.map((l) => `• ${l.name}: ${l.description || 'Własna lista TMDB po polsku.'}`)
      : []),
  ];

  return {
    id: `pro.nuvio.tmdb.${safeIdSuffix}`,
    version: '1.1.0',
    name: `Nuvio TMDB PL • ${shortRemaining}`,
    description: [
      account
        ? `Polskie katalogi filmów i seriali z TMDB (pl-PL). Pozostało: ${fullRemaining} (do ${formatDatePl(account.endDate)}).`
        : 'Polskie katalogi filmów i seriali z TMDB (pl-PL) dla aplikacji Nuvio TV.',
      '',
      'Dostępne katalogi:',
      ...catalogLines,
    ].join('\n'),
    logo: `${baseUrl}/addon/logo.png`,
    background: `${baseUrl}/addon/banner.png`,
    resources: ['catalog', 'meta'],
    types: ['movie', 'series'],
    idPrefixes: ['tmdb:', 'tt'],
    catalogs: [...builtInCatalogs, ...customCatalogs],
    behaviorHints: {
      configurable: false,
      configurationRequired: false,
    },
  };
}

export function buildTorboxManifest(
  account: Pick<AccountRecord, 'login' | 'status' | 'endDate'> | null,
  baseUrl: string,
  tokenPrefix: string,
) {
  const safeIdSuffix = tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'torbox';

  if (account) {
    const isSuspended = account.status === 'suspended';
    const isActive = account.status === 'active' && Date.parse(account.endDate) > Date.now();
    if (!isActive) {
      return {
        id: `pro.nuvio.torbox.${safeIdSuffix}.blocked`,
        version: '1.0.0',
        name: isSuspended ? '[ZABLOKOWANE] Nuvio TorBox' : '[WYGASŁO] Nuvio TorBox',
        description: isSuspended
          ? 'Dostęp do dodatku TorBox został zablokowany przez administratora.'
          : `Abonament konta ${account.login} wygasł (${formatDatePl(account.endDate)}).`,
        logo: `${baseUrl}/addon/logo.png`,
        background: `${baseUrl}/addon/banner.png`,
        resources: ['catalog', 'meta', 'stream'],
        types: ['movie', 'series', 'other'],
        idPrefixes: ['ntb:', 'tt', 'tmdb:'],
        catalogs: [
          {
            type: 'other',
            id: 'ntb-library',
            name: isSuspended ? 'TorBox zablokowany' : 'TorBox wygasły',
          },
        ],
      };
    }
  }

  const shortRemaining = account ? formatRemainingShortPl(account.endDate, account.status) : 'Podgląd';
  const fullRemaining = account ? formatRemainingPl(account.endDate, account.status) : 'Aktywny podgląd';

  return {
    id: `pro.nuvio.torbox.${safeIdSuffix}`,
    version: '1.0.0',
    name: `Nuvio TorBox PL • ${shortRemaining}`,
    description: [
      account
        ? `Chmura TorBox oraz wyszukiwarka źródeł filmów i seriali z priorytetem na Lektor PL, Dubbing PL i Napisy PL. Pozostało: ${fullRemaining} (do ${formatDatePl(account.endDate)}).`
        : 'Chmura TorBox oraz wyszukiwarka źródeł filmów i seriali z priorytetem na Lektor PL, Dubbing PL i Napisy PL dla aplikacji Nuvio TV.',
      '',
      'Dostępne katalogi:',
      '• Chmura TorBox — Moje pliki: Wszystkie filmy i seriale zapisane na Twoim koncie TorBox.',
      '• Chmura TorBox — Lektor i napisy PL: Pozycje z Twojej chmury z wykrytym polskim lektorem, dubbingiem lub napisami.',
      '• Strumienie (IMDb/TMDB): Automatyczne wyszukiwanie źródeł w Twojej bibliotece oraz poza nią (TorBox Search API) z sortowaniem Lektor PL > Dubbing PL > Napisy PL.',
    ].join('\n'),
    logo: `${baseUrl}/addon/logo.png`,
    background: `${baseUrl}/addon/banner.png`,
    resources: ['catalog', 'meta', 'stream'],
    types: ['movie', 'series', 'other'],
    idPrefixes: ['ntb:', 'tt', 'tmdb:'],
    catalogs: [
      {
        type: 'other',
        id: 'ntb-library',
        name: 'Chmura TorBox — Moje pliki',
        description: 'Wszystkie filmy i seriale zapisane na koncie TorBox z wyszukiwarką i bezpośrednim odtwarzaniem.',
        extra: [
          { name: 'search', isRequired: false },
          { name: 'skip', isRequired: false },
        ],
      },
      {
        type: 'other',
        id: 'ntb-pl',
        name: 'Chmura TorBox — Lektor i napisy PL',
        description: 'Wyłącznie pozycje z konta TorBox z wykrytym polskim lektorem, dubbingiem lub napisami PL.',
        extra: [
          { name: 'search', isRequired: false },
          { name: 'skip', isRequired: false },
        ],
      },
    ],
    behaviorHints: {
      configurable: false,
      configurationRequired: false,
    },
  };
}

export function buildSubtitlesManifest(
  account: Pick<AccountRecord, 'login' | 'status' | 'endDate'> | null,
  baseUrl: string,
  tokenPrefix: string,
) {
  const safeIdSuffix = tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'subs';
  const shortRemaining = account ? formatRemainingShortPl(account.endDate, account.status) : 'Podgląd';
  return {
    id: `pro.nuvio.subtitles.${safeIdSuffix}`,
    version: '1.0.0',
    name: `Nuvio Napisy PL • ${shortRemaining}`,
    description:
      'Automatyczne polskie napisy (OpenSubtitles) dopasowywane do filmów i seriali z TorBox, VOD, TMDB oraz Cinemeta.',
    logo: `${baseUrl}/addon/logo.png`,
    background: `${baseUrl}/addon/banner.png`,
    resources: ['subtitles'],
    types: ['movie', 'series'],
    idPrefixes: ['tt', 'tmdb:'],
    catalogs: [],
    behaviorHints: {
      configurable: false,
      configurationRequired: false,
    },
  };
}

export function buildTraktManifest(
  account: Pick<AccountRecord, 'login' | 'status' | 'endDate'> | null,
  baseUrl: string,
  tokenPrefix: string,
) {
  const safeIdSuffix = tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'trakt';
  const shortRemaining = account ? formatRemainingShortPl(account.endDate, account.status) : 'Podgląd';
  const extra = [
    { name: 'search', isRequired: false },
    { name: 'skip', isRequired: false },
  ];
  return {
    id: `pro.nuvio.trakt.${safeIdSuffix}`,
    version: '1.0.0',
    name: `Nuvio Trakt PL • ${shortRemaining}`,
    description:
      'Twoja lista „Do obejrzenia” oraz historia obejrzanych filmów i seriali z konta Trakt (wzbogacona o polskie plakaty TMDB).',
    logo: `${baseUrl}/addon/logo.png`,
    background: `${baseUrl}/addon/banner.png`,
    resources: ['catalog'],
    types: ['movie', 'series'],
    idPrefixes: ['tt', 'tmdb:'],
    catalogs: [
      { type: 'movie', id: 'ntrakt-watch-movie', name: 'Trakt: Filmy do obejrzenia', extra },
      { type: 'series', id: 'ntrakt-watch-series', name: 'Trakt: Seriale do obejrzenia', extra },
      { type: 'movie', id: 'ntrakt-hist-movie', name: 'Trakt: Obejrzane filmy', extra },
      { type: 'series', id: 'ntrakt-hist-series', name: 'Trakt: Obejrzane seriale', extra },
    ],
    behaviorHints: {
      configurable: false,
      configurationRequired: false,
    },
  };
}

export function buildDebridlinkManifest(
  account: Pick<AccountRecord, 'login' | 'status' | 'endDate'> | null,
  baseUrl: string,
  tokenPrefix: string,
) {
  const safeIdSuffix = tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'dl';
  if (account) {
    const isSuspended = account.status === 'suspended';
    const isActive = account.status === 'active' && Date.parse(account.endDate) > Date.now();
    if (!isActive) {
      return {
        id: `pro.nuvio.debridlink.${safeIdSuffix}.blocked`,
        version: '1.0.0',
        name: isSuspended ? '[ZABLOKOWANE] Nuvio Debrid-Link' : '[WYGASŁO] Nuvio Debrid-Link',
        description: isSuspended
          ? 'Dostęp do dodatku Debrid-Link został zablokowany przez administratora.'
          : `Abonament konta ${account.login} wygasł (${formatDatePl(account.endDate)}).`,
        logo: `${baseUrl}/addon/logo.png`,
        background: `${baseUrl}/addon/banner.png`,
        resources: ['catalog', 'meta', 'stream'],
        types: ['movie', 'series', 'other'],
        idPrefixes: ['ndl:', 'tt', 'tmdb:'],
        catalogs: [
          {
            type: 'other',
            id: 'ndl-library',
            name: isSuspended ? 'Debrid-Link zablokowany' : 'Debrid-Link wygasły',
          },
        ],
      };
    }
  }
  const shortRemaining = account ? formatRemainingShortPl(account.endDate, account.status) : 'Podgląd';
  const extra = [
    { name: 'search', isRequired: false },
    { name: 'skip', isRequired: false },
  ];
  return {
    id: `pro.nuvio.debridlink.${safeIdSuffix}`,
    version: '1.0.0',
    name: `Nuvio Debrid-Link PL • ${shortRemaining}`,
    description:
      'Chmura (Seedbox) Debrid-Link z priorytetem na Lektor PL, Dubbing PL i Napisy PL oraz bezpośrednim odtwarzaniem w Nuvio.',
    logo: `${baseUrl}/addon/logo.png`,
    background: `${baseUrl}/addon/banner.png`,
    resources: ['catalog', 'meta', 'stream'],
    types: ['movie', 'series', 'other'],
    idPrefixes: ['ndl:', 'tt', 'tmdb:'],
    catalogs: [
      { type: 'other', id: 'ndl-library', name: 'Debrid-Link — Moje pliki', extra },
      { type: 'other', id: 'ndl-pl', name: 'Debrid-Link — Lektor i napisy PL', extra },
    ],
    behaviorHints: { configurable: false, configurationRequired: false },
  };
}

export function buildAllInOneManifest(opts: {
  account: Pick<AccountRecord, 'login' | 'status' | 'endDate'>;
  baseUrl: string;
  tokenPrefix: string;
  iptvGroups?: string[];
  iptvTotalChannels?: number;
  iptvFavoritesCount?: number;
  vodMovieGenres?: string[];
  vodSeriesGenres?: string[];
  vodMovieCount?: number;
  vodSeriesCount?: number;
  tmdbConfigured?: boolean;
  tmdbMovieGenres?: string[];
  tmdbSeriesGenres?: string[];
  tmdbCustomLists?: Array<Pick<TmdbCustomListRecord, 'id' | 'name' | 'description' | 'contentType'>>;
  torboxConfigured?: boolean;
  debridlinkConfigured?: boolean;
  subtitlesConfigured?: boolean;
  traktConfigured?: boolean;
  externalAddonNames?: string[];
  externalCatalogs?: Array<Record<string, unknown>>;
  extraIdPrefixes?: string[];
}) {
  const { account, baseUrl, tokenPrefix } = opts;
  const safeIdSuffix = tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'all';
  const isSuspended = account.status === 'suspended';
  const isActive = account.status === 'active' && Date.parse(account.endDate) > Date.now();

  if (!isActive) {
    return {
      id: `pro.nuvio.all.${safeIdSuffix}.blocked`,
      version: '2.0.0',
      name: isSuspended ? '[ZABLOKOWANE] Nuvio AIO & Stream' : '[WYGASŁO] Nuvio AIO & Stream',
      description: isSuspended
        ? 'Dostęp do połączonych dodatków AIO i Stream został zablokowany przez administratora.'
        : `Abonament konta ${account.login} wygasł (${formatDatePl(account.endDate)}). Odnów dostęp, aby przywrócić listę AIO i Stream.`,
      logo: `${baseUrl}/addon/logo.png`,
      background: `${baseUrl}/addon/banner.png`,
      resources: ['catalog', 'meta', 'stream'],
      types: ['movie', 'series', 'other'],
      idPrefixes: ['nmp:', 'tt', 'tmdb:'],
      catalogs: [
        {
          type: 'movie',
          id: 'nmp-status',
          name: isSuspended ? 'Konto zablokowane' : 'Abonament wygasł',
        },
      ],
    };
  }

  const shortRemaining = formatRemainingShortPl(account.endDate, account.status);
  const fullRemaining = formatRemainingPl(account.endDate, account.status);
  const catalogs: Array<Record<string, unknown>> = [];
  const activeModules: string[] = ['Status konta'];

  // 1) Status abonamentu (lekka karta informacyjna bez zapytań zewnętrznych)
  catalogs.push({
    type: 'movie',
    id: 'nmp-status',
    name: `Pozostały czas: ${shortRemaining}`,
  });

  // 2) Połączone dodatki zewnętrzne (AIOStreams, AIOMetadata i inne aktywne dodatki Stream)
  const externalTypes = new Set<string>(['movie', 'series', 'other']);
  if (opts.externalCatalogs && opts.externalCatalogs.length > 0) {
    for (const cat of opts.externalCatalogs) {
      if (typeof cat.type === 'string' && cat.type.trim()) externalTypes.add(cat.type.trim());
    }
    catalogs.push(...opts.externalCatalogs);
  }
  if (opts.externalAddonNames && opts.externalAddonNames.length > 0) {
    activeModules.push(...opts.externalAddonNames);
  }

  const idPrefixes = Array.from(
    new Set([
      'nmp:',
      'tmdb:',
      'tt',
      ...(opts.extraIdPrefixes || []),
    ]),
  );

  return {
    id: `pro.nuvio.all.${safeIdSuffix}`,
    version: '2.0.0',
    name: `Nuvio AIO & Stream • ${shortRemaining}`,
    description: [
      `Stabilny połączony link dla konta ${account.login}. Pozostało: ${fullRemaining} (do ${formatDatePl(account.endDate)}).`,
      `Aktywne dodatki: ${activeModules.join(' · ')}.`,
      'Zawiera wyłącznie podłączone dodatki zewnętrzne (np. AIOStreams, AIOMetadata) dla maksymalnej stabilności.',
    ].join('\n'),
    logo: `${baseUrl}/addon/logo.png`,
    background: `${baseUrl}/addon/banner.png`,
    resources: ['catalog', 'meta', 'stream'],
    types: Array.from(externalTypes),
    idPrefixes,
    catalogs,
    behaviorHints: {
      configurable: false,
      configurationRequired: false,
    },
  };
}
