import { fetchTmdbMeta, isTmdbConfigured } from './tmdbService.ts';

export interface TraktMediaItem {
  id: string;
  imdbId: string | null;
  tmdbId: number | null;
  type: 'movie' | 'series';
  title: string;
  year: string;
  watchedAt?: string;
  listedAt?: string;
  poster?: string;
  background?: string;
  description?: string;
}

export interface TraktSyncStatus {
  configured: boolean;
  reachable: boolean;
  username: string | null;
  message: string;
  watchlistCount: number;
  historyCount: number;
}

const TRAKT_API_BASE = 'https://api.trakt.tv';
const REQUEST_TIMEOUT_MS = 8_000;
const CACHE_TTL_MS = 5 * 60 * 1000;

const cache = new Map<string, { expiresAt: number; value: TraktMediaItem[] }>();

export function getTraktCredentials(): { clientId: string; accessToken: string } {
  return {
    clientId: (process.env.TRAKT_CLIENT_ID || '').trim(),
    accessToken: (process.env.TRAKT_ACCESS_TOKEN || '').trim(),
  };
}

export function isTraktConfigured(): boolean {
  const { clientId, accessToken } = getTraktCredentials();
  return clientId.length >= 16 && accessToken.length >= 16;
}

async function traktGet<T>(pathname: string): Promise<T> {
  const { clientId, accessToken } = getTraktCredentials();
  if (!clientId || !accessToken) {
    throw new Error('Brak zmiennych TRAKT_CLIENT_ID lub TRAKT_ACCESS_TOKEN na serwerze.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${TRAKT_API_BASE}${pathname}`, {
      headers: {
        'Content-Type': 'application/json',
        'trakt-api-version': '2',
        'trakt-api-key': clientId,
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'NuvioAccountManagerPRO/1.0',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Trakt HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

function mapRawTraktEntry(raw: Record<string, unknown>): TraktMediaItem | null {
  const isMovie = Boolean(raw.movie);
  const media = (isMovie ? raw.movie : raw.show) as Record<string, unknown> | undefined;
  if (!media) return null;

  const ids = (media.ids as Record<string, unknown>) || {};
  const imdbId = typeof ids.imdb === 'string' && ids.imdb.startsWith('tt') ? ids.imdb : null;
  const tmdbId = typeof ids.tmdb === 'number' && Number.isFinite(ids.tmdb) ? ids.tmdb : null;
  const id = imdbId || (tmdbId ? `tmdb:${tmdbId}` : '');
  if (!id) return null;

  return {
    id,
    imdbId,
    tmdbId,
    type: isMovie ? 'movie' : 'series',
    title: String(media.title || id).trim(),
    year: media.year ? String(media.year) : '',
    watchedAt: typeof raw.watched_at === 'string' ? raw.watched_at : undefined,
    listedAt: typeof raw.listed_at === 'string' ? raw.listed_at : undefined,
  };
}

async function enrichWithTmdbPosters(items: TraktMediaItem[]): Promise<TraktMediaItem[]> {
  if (!isTmdbConfigured() || items.length === 0) return items;
  const subset = items.slice(0, 20);
  const enriched = await Promise.all(
    subset.map(async (item) => {
      try {
        const lookupId = item.imdbId || (item.tmdbId ? `tmdb:${item.tmdbId}` : '');
        if (!lookupId) return item;
        const meta = await fetchTmdbMeta(lookupId, item.type);
        if (!meta) return item;
        return {
          ...item,
          title: meta.name || item.title,
          poster: meta.poster || undefined,
          background: meta.background || undefined,
          description: meta.description || undefined,
        };
      } catch {
        return item;
      }
    }),
  );
  return [...enriched, ...items.slice(20)];
}

export async function fetchTraktList(
  kind: 'watchlist' | 'history',
  typeFilter?: 'movie' | 'series',
  bypassCache = false,
): Promise<TraktMediaItem[]> {
  if (!isTraktConfigured()) return [];

  const cacheKey = `${kind}:${typeFilter || 'all'}`;
  if (!bypassCache) {
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  const endpoint =
    kind === 'watchlist'
      ? `/sync/watchlist/${typeFilter === 'movie' ? 'movies' : typeFilter === 'series' ? 'shows' : 'all'}`
      : `/sync/history/${typeFilter === 'movie' ? 'movies' : typeFilter === 'series' ? 'shows' : 'all'}?limit=40`;

  const rawRows = await traktGet<Array<Record<string, unknown>>>(endpoint);
  const seen = new Set<string>();
  const mapped: TraktMediaItem[] = [];

  for (const row of rawRows || []) {
    const item = mapRawTraktEntry(row);
    if (!item) continue;
    if (typeFilter && item.type !== typeFilter) continue;
    const dedupKey = `${item.type}:${item.id}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    mapped.push(item);
  }

  const enriched = await enrichWithTmdbPosters(mapped);
  cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, value: enriched });
  return enriched;
}

export async function getTraktStatus(): Promise<TraktSyncStatus> {
  if (!isTraktConfigured()) {
    return {
      configured: false,
      reachable: false,
      username: null,
      message: 'Brak zmiennych TRAKT_CLIENT_ID / TRAKT_ACCESS_TOKEN po stronie serwera.',
      watchlistCount: 0,
      historyCount: 0,
    };
  }

  try {
    const [profile, watchlist, history] = await Promise.all([
      traktGet<{ user?: { username?: string } }>('/users/settings'),
      fetchTraktList('watchlist', undefined, false).catch(() => []),
      fetchTraktList('history', undefined, false).catch(() => []),
    ]);
    return {
      configured: true,
      reachable: true,
      username: profile.user?.username || null,
      message: 'Połączenie z kontem Trakt działa poprawnie.',
      watchlistCount: watchlist.length,
      historyCount: history.length,
    };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      username: null,
      message: err instanceof Error ? err.message : 'Nie udało się połączyć z API Trakt.',
      watchlistCount: 0,
      historyCount: 0,
    };
  }
}
