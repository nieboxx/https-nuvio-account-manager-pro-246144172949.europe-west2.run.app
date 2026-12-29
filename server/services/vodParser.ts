import { validateExternalMediaUrl } from '../security.ts';

export interface ParsedVodMovie {
  externalKey: string;
  title: string;
  groupTitle: string;
  genres: string;
  description: string;
  posterUrl: string;
  year: string;
  rating: string;
  imdbId: string;
  tmdbId: string;
  director: string;
  castList: string;
  audioInfo: string;
  videoInfo: string;
  durationSec: number;
  addedTs: number;
  streamUrl: string;
}

export interface ParsedVodEpisode {
  season: number;
  episode: number;
  title: string;
  thumbnailUrl: string;
  durationSec: number;
  streamUrl: string;
}

export interface ParsedVodSeries {
  externalKey: string;
  title: string;
  groupTitle: string;
  genres: string;
  description: string;
  posterUrl: string;
  year: string;
  rating: string;
  imdbId: string;
  tmdbId: string;
  director: string;
  castList: string;
  audioInfo: string;
  videoInfo: string;
  addedTs: number;
  episodes: ParsedVodEpisode[];
}

export interface ParsedVodLibrary {
  movies: ParsedVodMovie[];
  series: ParsedVodSeries[];
  totalEpisodes: number;
}

const MAX_VOD_BYTES = 30 * 1024 * 1024;
const MAX_VOD_ENTRIES = 25_000;
const MAX_REDIRECTS = 3;

function parseExtinfAttributes(header: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(header)) !== null) {
    const key = match[1]!.toLowerCase();
    const val = (match[2] ?? match[3] ?? match[4] ?? '').trim();
    if (val) attrs[key] = val;
  }
  return attrs;
}

function extractExtinfTitle(extinfLine: string): string {
  let inDouble = false;
  let inSingle = false;
  let lastComma = -1;
  for (let i = 0; i < extinfLine.length; i++) {
    const ch = extinfLine[i];
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === ',' && !inDouble && !inSingle) lastComma = i;
  }
  if (lastComma === -1) return '';
  return extinfLine.slice(lastComma + 1).trim();
}

function extractExtinfDuration(extinfLine: string): number {
  const m = extinfLine.match(/^#EXTINF:\s*(-?\d+)/i);
  if (!m) return 0;
  const n = Number.parseInt(m[1]!, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function safeMediaUrl(raw: string | undefined): string {
  if (!raw) return '';
  const check = validateExternalMediaUrl(raw);
  return check.valid && check.url ? check.url.toString() : '';
}

function parseIntSafe(raw: string | undefined, fallback = 0): number {
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function normalizeRating(raw: string | undefined): string {
  if (!raw) return '';
  const n = Number.parseFloat(raw.replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0 || n > 10) return '';
  return n.toFixed(1);
}

function normalizeTitleKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9ąćęłńóśźż]+/g, ' ').trim();
}

export function parseVodM3u(rawContent: string): ParsedVodLibrary {
  const lines = rawContent.replace(/^\uFEFF/, '').split(/\r?\n/);
  const movies: ParsedVodMovie[] = [];
  const seriesMap = new Map<string, ParsedVodSeries>();
  let totalEpisodes = 0;
  let seenEntries = 0;

  let pendingLine = '';
  let pendingAttrs: Record<string, string> | null = null;
  let pendingTitle = '';
  let pendingDuration = 0;

  for (const rawLine of lines) {
    if (seenEntries >= MAX_VOD_ENTRIES) break;
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF')) {
      pendingLine = line;
      pendingAttrs = parseExtinfAttributes(line);
      pendingTitle = extractExtinfTitle(line);
      pendingDuration = extractExtinfDuration(line);
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    const streamUrl = safeMediaUrl(line);
    if (!streamUrl || !pendingAttrs) {
      pendingAttrs = null;
      pendingLine = '';
      continue;
    }

    seenEntries += 1;
    const attrs = pendingAttrs;
    const rawTitle = (pendingTitle || attrs['tvg-name'] || 'Tytuł VOD').trim().slice(0, 200);
    const vodType = (attrs['vod-type'] || '').toLowerCase();
    const itemType = (attrs['type'] || '').toLowerCase();

    const sxeMatch = rawTitle.match(/\bS(\d{1,2})\s*E(\d{1,3})\b/i);
    const isEpisode =
      vodType === 'episode' ||
      itemType === 'series' ||
      Boolean(attrs['series-id']) ||
      Boolean(attrs['series-name']) ||
      Boolean(attrs['tvg-episode']) ||
      Boolean(sxeMatch);

    const groupTitle = (attrs['group-title'] || attrs['media-dir']?.split('/')[0] || 'Inne').trim().slice(0, 80) || 'Inne';
    const genres = (attrs['tvg-genre'] || groupTitle).trim().slice(0, 300);
    const description = (attrs['description'] || '').trim().slice(0, 2000);
    const posterUrl = safeMediaUrl(attrs['tvg-logo']);
    const year = (attrs['tvg-year'] || (attrs['release_date'] || '').slice(0, 4)).replace(/[^0-9]/g, '').slice(0, 4);
    const rating = normalizeRating(attrs['imdb-rating'] || attrs['tvg-rating']);
    const imdbId = (attrs['tvg-imdb'] || '').trim().slice(0, 32);
    const tmdbId = (attrs['tvg-tmdb'] || '').trim().slice(0, 32);
    const director = (attrs['tvg-director'] || '').trim().slice(0, 240);
    const castList = (attrs['tvg-cast'] || '').trim().slice(0, 600);
    const audioInfo = (attrs['audio_info'] || '').trim().slice(0, 120);
    const videoInfo = (attrs['video_info'] || '').trim().slice(0, 120);
    const addedTs = parseIntSafe(attrs['tvg-added'], 0);

    if (isEpisode) {
      const seriesTitle = (
        attrs['series-name'] ||
        attrs['serie-title'] ||
        (sxeMatch ? rawTitle.slice(0, sxeMatch.index).trim() : '') ||
        rawTitle
      )
        .replace(/[-:–\s]+$/, '')
        .trim()
        .slice(0, 200) || rawTitle;

      const seriesKey = attrs['series-id']
        ? `sid:${attrs['series-id']}`
        : `sname:${normalizeTitleKey(seriesTitle) || seriesTitle}`;

      const season = parseIntSafe(attrs['tvg-season'], sxeMatch ? Number.parseInt(sxeMatch[1]!, 10) : 1) || 1;
      const episode = parseIntSafe(attrs['tvg-episode'], sxeMatch ? Number.parseInt(sxeMatch[2]!, 10) : 1) || 1;
      const epTitle = (attrs['episode-title'] || `Odcinek ${episode}`).trim().slice(0, 200);
      const thumbnailUrl = safeMediaUrl(attrs['episode-image']);

      let series = seriesMap.get(seriesKey);
      if (!series) {
        series = {
          externalKey: seriesKey.slice(0, 120),
          title: seriesTitle,
          groupTitle,
          genres,
          description,
          posterUrl,
          year,
          rating,
          imdbId,
          tmdbId,
          director,
          castList,
          audioInfo,
          videoInfo,
          addedTs,
          episodes: [],
        };
        seriesMap.set(seriesKey, series);
      } else {
        if (!series.posterUrl && posterUrl) series.posterUrl = posterUrl;
        if (!series.description && description) series.description = description;
        if (!series.rating && rating) series.rating = rating;
        if (!series.year && year) series.year = year;
        if (addedTs > series.addedTs) series.addedTs = addedTs;
      }

      series.episodes.push({
        season,
        episode,
        title: epTitle,
        thumbnailUrl,
        durationSec: pendingDuration,
        streamUrl,
      });
      totalEpisodes += 1;
    } else {
      const movieKey = attrs['vod-id']
        ? `mid:${attrs['vod-id']}`
        : `m:${normalizeTitleKey(rawTitle)}:${year || pendingLine.length}`;
      movies.push({
        externalKey: movieKey.slice(0, 120),
        title: rawTitle,
        groupTitle,
        genres,
        description,
        posterUrl,
        year,
        rating,
        imdbId,
        tmdbId,
        director,
        castList,
        audioInfo,
        videoInfo,
        durationSec: pendingDuration,
        addedTs,
        streamUrl,
      });
    }

    pendingAttrs = null;
    pendingLine = '';
  }

  const series = Array.from(seriesMap.values()).map((s) => {
    s.episodes.sort((a, b) => (a.season !== b.season ? a.season - b.season : a.episode - b.episode));
    return s;
  });

  return { movies, series, totalEpisodes };
}

export async function fetchVodM3uContent(
  initialUrl: string,
  timeoutMs = 30_000,
): Promise<{
  ok: boolean;
  content?: string;
  error?: string;
  latencyMs: number;
}> {
  const started = Date.now();
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = validateExternalMediaUrl(currentUrl);
    if (!check.valid || !check.url) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: check.reason || 'Nieprawidłowy adres biblioteki VOD.',
      };
    }

    let response: Response;
    try {
      response = await fetch(check.url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'audio/x-mpegurl, application/vnd.apple.mpegurl, text/plain, */*',
          'User-Agent': 'Nuvio-VOD-Manager/1.0',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          error: 'Przekroczono limit czasu pobierania biblioteki VOD.',
        };
      }
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: 'Nie udało się połączyć z serwerem biblioteki VOD.',
      };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          error: 'Zbyt wiele przekierowań podczas pobierania VOD.',
        };
      }
      try {
        currentUrl = new URL(location, check.url).toString();
      } catch {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          error: 'Nieprawidłowe przekierowanie z serwera VOD.',
        };
      }
      continue;
    }

    if (!response.ok) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: `Serwer VOD odpowiedział kodem HTTP ${response.status}.`,
      };
    }

    const contentLength = Number.parseInt(response.headers.get('content-length') || '0', 10);
    if (Number.isFinite(contentLength) && contentLength > MAX_VOD_BYTES) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: 'Biblioteka VOD przekracza maksymalny rozmiar 30 MB.',
      };
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return { ok: false, latencyMs: Date.now() - started, error: 'Serwer VOD zwrócił pustą odpowiedź.' };
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_VOD_BYTES) {
          await reader.cancel();
          return {
            ok: false,
            latencyMs: Date.now() - started,
            error: 'Biblioteka VOD przekracza maksymalny rozmiar 30 MB.',
          };
        }
        chunks.push(value);
      }
    }

    return {
      ok: true,
      content: Buffer.concat(chunks).toString('utf8'),
      latencyMs: Date.now() - started,
    };
  }

  return { ok: false, latencyMs: Date.now() - started, error: 'Nie udało się pobrać biblioteki VOD.' };
}

export async function detectVodLibraryFromIptvUrl(iptvUrl: string): Promise<string | null> {
  const check = validateExternalMediaUrl(iptvUrl);
  if (!check.valid || !check.url) return null;

  try {
    const response = await fetch(check.url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'audio/x-mpegurl, text/plain, */*',
        'User-Agent': 'Nuvio-IPTV-Manager/1.0',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || !response.body) return null;

    const reader = response.body.getReader();
    let sample = '';
    const decoder = new TextDecoder('utf8');
    while (sample.length < 4096) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) sample += decoder.decode(value, { stream: true });
    }
    await reader.cancel().catch(() => {});

    const firstLine = sample.replace(/^\uFEFF/, '').split(/\r?\n/)[0] || '';
    const match = firstLine.match(/vod_library="([^"]+)"/i) || firstLine.match(/vod_library='([^']+)'/i);
    if (!match?.[1]) return null;
    const vodCheck = validateExternalMediaUrl(match[1].trim());
    return vodCheck.valid && vodCheck.url ? vodCheck.url.toString() : null;
  } catch {
    return null;
  }
}
