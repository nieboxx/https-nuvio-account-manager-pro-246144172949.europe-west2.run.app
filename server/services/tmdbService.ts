export interface TmdbMetaSummary {
  id: string;
  tmdbId: number;
  imdbId: string | null;
  type: 'movie' | 'series';
  name: string;
  poster: string;
  background: string;
  description: string;
  releaseInfo: string;
  imdbRating: string;
  genres: string[];
}

export interface TmdbVideoEpisode {
  id: string;
  title: string;
  season: number;
  episode: number;
  overview: string;
  thumbnail: string;
  released: string;
}

export interface TmdbMetaDetail extends TmdbMetaSummary {
  runtime?: string;
  director?: string[];
  cast?: string[];
  videos?: TmdbVideoEpisode[];
  trailers?: Array<{ source: string; type: 'Trailer' }>;
}

export type TmdbCatalogKind = 'trending' | 'top_rated' | 'now_playing' | 'popular';

interface TmdbListResponse {
  results?: Array<Record<string, unknown>>;
}

interface TmdbGenreResponse {
  genres?: Array<{ id: number; name: string }>;
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const TMDB_API_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMAGE_POSTER = 'https://image.tmdb.org/t/p/w500';
const TMDB_IMAGE_BACKDROP = 'https://image.tmdb.org/t/p/w1280';
const TMDB_IMAGE_STILL = 'https://image.tmdb.org/t/p/w500';

const LIST_TTL_MS = 15 * 60 * 1000;
const META_TTL_MS = 60 * 60 * 1000;
const GENRE_TTL_MS = 12 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8_000;

const cache = new Map<string, CacheEntry<unknown>>();
const inflightCustomLists = new Map<string, Promise<TmdbCustomListResult>>();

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
  if (cache.size > 800) {
    const now = Date.now();
    for (const [k, entry] of cache.entries()) {
      if (entry.expiresAt <= now) cache.delete(k);
    }
    if (cache.size > 800) cache.clear();
  }
  cache.set(key, { expiresAt: Date.now() + ttlMs, value });
}

export function getTmdbApiKey(): string {
  return (process.env.TMDB_API_KEY || '').trim();
}

export function isTmdbConfigured(): boolean {
  return getTmdbApiKey().length >= 16;
}

function buildAuthHeadersAndParams(apiKey: string, params: Record<string, string | number | undefined>) {
  const searchParams = new URLSearchParams();
  // TMDB supports both v3 api_key (32-char hex) and v4 Bearer Read Access Token (JWT)
  const isBearer = apiKey.length > 60 && apiKey.includes('.');
  if (!isBearer) {
    searchParams.set('api_key', apiKey);
  }
  searchParams.set('language', 'pl-PL');
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      searchParams.set(k, String(v));
    }
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'Nuvio-TMDB-Addon/1.0',
  };
  if (isBearer) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return { query: searchParams.toString(), headers };
}

async function tmdbFetchJson<T>(
  pathname: string,
  params: Record<string, string | number | undefined> = {},
): Promise<T> {
  const apiKey = getTmdbApiKey();
  if (!apiKey) {
    throw new Error('Brak skonfigurowanego klucza TMDB_API_KEY po stronie serwera.');
  }

  const { query, headers } = buildAuthHeadersAndParams(apiKey, params);
  const url = `${TMDB_API_BASE}${pathname}?${query}`;

  let response: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    response = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status !== 429 || attempt === 1) break;
    const retryAfterSec = Number.parseFloat(response.headers.get('retry-after') || '0.5');
    const waitMs = Math.min(Math.max(Number.isFinite(retryAfterSec) ? retryAfterSec * 1000 : 500, 200), 1500);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  if (!response) {
    throw new Error('Brak odpowiedzi z TMDB API.');
  }
  if (response.status === 401) {
    throw new Error('Nieprawidłowy klucz TMDB_API_KEY — sprawdź wartość w zmiennych środowiskowych.');
  }
  if (response.status === 404) {
    throw new Error('NOT_FOUND');
  }
  if (!response.ok) {
    throw new Error(`TMDB API odpowiedziało kodem HTTP ${response.status}.`);
  }
  return (await response.json()) as T;
}

export async function getTmdbGenres(type: 'movie' | 'series'): Promise<Array<{ id: number; name: string }>> {
  const cacheKey = `genres:${type}`;
  const cached = getCached<Array<{ id: number; name: string }>>(cacheKey);
  if (cached) return cached;

  const mediaPath = type === 'series' ? 'tv' : 'movie';
  const data = await tmdbFetchJson<TmdbGenreResponse>(`/genre/${mediaPath}/list`);
  const list = (data.genres || [])
    .filter((g) => g && typeof g.id === 'number' && typeof g.name === 'string')
    .map((g) => ({ id: g.id, name: g.name.trim() }));
  setCached(cacheKey, list, GENRE_TTL_MS);
  return list;
}

function mapRawItemToSummary(
  item: Record<string, unknown>,
  type: 'movie' | 'series',
  genreMap: Map<number, string>,
): TmdbMetaSummary | null {
  const idNum = Number(item.id);
  if (!Number.isFinite(idNum) || idNum <= 0) return null;

  const name = String(type === 'series' ? item.name || item.original_name || '' : item.title || item.original_title || '').trim();
  if (!name) return null;

  const posterPath = typeof item.poster_path === 'string' && item.poster_path ? item.poster_path : '';
  const backdropPath = typeof item.backdrop_path === 'string' && item.backdrop_path ? item.backdrop_path : '';
  const dateRaw = String(type === 'series' ? item.first_air_date || '' : item.release_date || '');
  const releaseInfo = dateRaw ? dateRaw.slice(0, 4) : '';
  const voteAvg = Number(item.vote_average || 0);
  const imdbRating = Number.isFinite(voteAvg) && voteAvg > 0 ? voteAvg.toFixed(1) : '';
  const genreIds = Array.isArray(item.genre_ids) ? item.genre_ids : [];
  const genres = genreIds
    .map((gid) => genreMap.get(Number(gid)))
    .filter((g): g is string => Boolean(g));

  return {
    id: `tmdb:${idNum}`,
    tmdbId: idNum,
    imdbId: null,
    type,
    name,
    poster: posterPath ? `${TMDB_IMAGE_POSTER}${posterPath}` : '',
    background: backdropPath ? `${TMDB_IMAGE_BACKDROP}${backdropPath}` : '',
    description: typeof item.overview === 'string' ? item.overview.trim() : '',
    releaseInfo,
    imdbRating,
    genres,
  };
}

export async function fetchTmdbCatalog(options: {
  type: 'movie' | 'series';
  kind: TmdbCatalogKind;
  skip?: number;
  genreName?: string;
  search?: string;
}): Promise<TmdbMetaSummary[]> {
  const { type, kind, genreName, search } = options;
  const page = Math.max(1, Math.min(50, Math.floor((options.skip || 0) / 20) + 1));
  const cleanSearch = (search || '').trim();
  const cleanGenre = (genreName || '').trim();

  const cacheKey = `cat:${type}:${kind}:${page}:${cleanGenre.toLowerCase()}:${cleanSearch.toLowerCase()}`;
  const cached = getCached<TmdbMetaSummary[]>(cacheKey);
  if (cached) return cached;

  const genres = await getTmdbGenres(type);
  const genreMap = new Map(genres.map((g) => [g.id, g.name]));
  const mediaPath = type === 'series' ? 'tv' : 'movie';

  let pathname: string;
  const params: Record<string, string | number | undefined> = { page };

  if (cleanSearch) {
    pathname = `/search/${mediaPath}`;
    params.query = cleanSearch;
    params.include_adult = 'false';
  } else if (cleanGenre) {
    const foundGenre = genres.find((g) => g.name.toLowerCase() === cleanGenre.toLowerCase());
    pathname = `/discover/${mediaPath}`;
    params.sort_by = kind === 'top_rated' ? 'vote_average.desc' : 'popularity.desc';
    params.include_adult = 'false';
    if (kind === 'top_rated') {
      params['vote_count.gte'] = type === 'series' ? 150 : 250;
    }
    if (foundGenre) {
      params.with_genres = foundGenre.id;
    }
  } else if (kind === 'trending') {
    pathname = `/trending/${mediaPath}/week`;
  } else if (kind === 'top_rated') {
    pathname = `/${mediaPath}/top_rated`;
  } else if (kind === 'now_playing') {
    pathname = type === 'series' ? '/tv/on_the_air' : '/movie/now_playing';
    params.region = 'PL';
  } else {
    pathname = `/${mediaPath}/popular`;
    params.region = 'PL';
  }

  const data = await tmdbFetchJson<TmdbListResponse>(pathname, params);
  const items = (data.results || [])
    .map((item) => mapRawItemToSummary(item, type, genreMap))
    .filter((item): item is TmdbMetaSummary => Boolean(item));

  setCached(cacheKey, items, LIST_TTL_MS);
  return items;
}

export async function resolveTmdbIdFromImdb(
  imdbId: string,
  type: 'movie' | 'series',
): Promise<number | null> {
  const clean = imdbId.trim();
  if (!/^tt\d{5,12}$/i.test(clean)) return null;

  const cacheKey = `find:${type}:${clean}`;
  const cached = getCached<number | null>(cacheKey);
  if (cached !== null) return cached;

  const data = await tmdbFetchJson<{
    movie_results?: Array<{ id?: number }>;
    tv_results?: Array<{ id?: number }>;
  }>(`/find/${encodeURIComponent(clean)}`, { external_source: 'imdb_id' });

  const candidates = type === 'series' ? data.tv_results || [] : data.movie_results || [];
  const tmdbId = Number(candidates[0]?.id || 0);
  const resolved = Number.isFinite(tmdbId) && tmdbId > 0 ? tmdbId : null;
  setCached(cacheKey, resolved, META_TTL_MS);
  return resolved;
}

export async function fetchTmdbMeta(
  rawId: string,
  type: 'movie' | 'series',
): Promise<TmdbMetaDetail | null> {
  let tmdbId: number | null = null;
  let requestedImdbId: string | null = null;

  if (rawId.startsWith('tmdb:')) {
    const parsed = Number.parseInt(rawId.slice('tmdb:'.length), 10);
    if (Number.isFinite(parsed) && parsed > 0) tmdbId = parsed;
  } else if (/^tt\d{5,12}$/i.test(rawId)) {
    requestedImdbId = rawId;
    tmdbId = await resolveTmdbIdFromImdb(rawId, type);
  }

  if (!tmdbId) return null;

  const cacheKey = `meta:${type}:${tmdbId}`;
  const cached = getCached<TmdbMetaDetail>(cacheKey);
  if (cached) {
    return requestedImdbId ? { ...cached, id: requestedImdbId } : cached;
  }

  const mediaPath = type === 'series' ? 'tv' : 'movie';
  let data: Record<string, unknown>;
  try {
    data = await tmdbFetchJson<Record<string, unknown>>(`/${mediaPath}/${tmdbId}`, {
      append_to_response: 'credits,external_ids,videos',
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'NOT_FOUND') return null;
    throw err;
  }

  const externalIds = (data.external_ids || {}) as { imdb_id?: string };
  const imdbId = typeof externalIds.imdb_id === 'string' && externalIds.imdb_id.startsWith('tt')
    ? externalIds.imdb_id
    : null;
  const posterPath = typeof data.poster_path === 'string' && data.poster_path ? data.poster_path : '';
  const backdropPath = typeof data.backdrop_path === 'string' && data.backdrop_path ? data.backdrop_path : '';
  const genresRaw = Array.isArray(data.genres) ? data.genres : [];
  const genres = genresRaw
    .map((g) => (g && typeof g === 'object' && 'name' in g ? String((g as { name: unknown }).name) : ''))
    .filter(Boolean);
  const voteAvg = Number(data.vote_average || 0);
  const dateRaw = String(type === 'series' ? data.first_air_date || '' : data.release_date || '');
  const releaseInfo = dateRaw ? dateRaw.slice(0, 4) : '';
  const credits = (data.credits || {}) as {
    cast?: Array<{ name?: string }>;
    crew?: Array<{ name?: string; job?: string }>;
  };
  const director = (credits.crew || [])
    .filter((c) => c.job === 'Director' && c.name)
    .map((c) => String(c.name))
    .slice(0, 3);
  const cast = (credits.cast || [])
    .filter((c) => c.name)
    .map((c) => String(c.name))
    .slice(0, 12);

  const videosRaw = ((data.videos as { results?: Array<Record<string, unknown>> } | undefined)?.results || []);
  const trailers = videosRaw
    .filter((v) => v.site === 'YouTube' && v.type === 'Trailer' && typeof v.key === 'string')
    .slice(0, 2)
    .map((v) => ({ source: String(v.key), type: 'Trailer' as const }));

  const runtimeRaw = type === 'movie' ? Number(data.runtime || 0) : 0;
  const detail: TmdbMetaDetail = {
    id: imdbId || `tmdb:${tmdbId}`,
    tmdbId,
    imdbId,
    type,
    name: String(type === 'series' ? data.name || data.original_name || '' : data.title || data.original_title || '').trim(),
    poster: posterPath ? `${TMDB_IMAGE_POSTER}${posterPath}` : '',
    background: backdropPath ? `${TMDB_IMAGE_BACKDROP}${backdropPath}` : '',
    description: typeof data.overview === 'string' ? data.overview.trim() : '',
    releaseInfo,
    imdbRating: Number.isFinite(voteAvg) && voteAvg > 0 ? voteAvg.toFixed(1) : '',
    genres,
    ...(runtimeRaw > 0 ? { runtime: `${runtimeRaw} min` } : {}),
    ...(director.length > 0 ? { director } : {}),
    ...(cast.length > 0 ? { cast } : {}),
    ...(trailers.length > 0 ? { trailers } : {}),
  };

  if (type === 'series') {
    const seasonsRaw = Array.isArray(data.seasons) ? data.seasons : [];
    const regularSeasons = seasonsRaw
      .map((s) => Number((s as { season_number?: number }).season_number || 0))
      .filter((num) => Number.isFinite(num) && num >= 1)
      .sort((a, b) => a - b)
      .slice(0, 12);

    const videoIdPrefix = imdbId || `tmdb:${tmdbId}`;
    const episodes: TmdbVideoEpisode[] = [];
    const seasonResults = await Promise.all(
      regularSeasons.map(async (seasonNum) => {
        try {
          return await tmdbFetchJson<{
            episodes?: Array<Record<string, unknown>>;
          }>(`/tv/${tmdbId}/season/${seasonNum}`);
        } catch {
          return { episodes: [] };
        }
      }),
    );

    seasonResults.forEach((seasonData, idx) => {
      const seasonNum = regularSeasons[idx]!;
      for (const ep of seasonData.episodes || []) {
        const epNum = Number(ep.episode_number || 0);
        if (!Number.isFinite(epNum) || epNum <= 0) continue;
        const stillPath = typeof ep.still_path === 'string' && ep.still_path ? ep.still_path : '';
        episodes.push({
          id: `${videoIdPrefix}:${seasonNum}:${epNum}`,
          title: String(ep.name || `Odcinek ${epNum}`),
          season: seasonNum,
          episode: epNum,
          overview: typeof ep.overview === 'string' ? ep.overview.trim() : '',
          thumbnail: stillPath ? `${TMDB_IMAGE_STILL}${stillPath}` : detail.background || detail.poster,
          released: typeof ep.air_date === 'string' && ep.air_date ? `${ep.air_date}T00:00:00.000Z` : '',
        });
      }
    });

    if (episodes.length > 0) {
      detail.videos = episodes;
    }
  }

  setCached(cacheKey, detail, META_TTL_MS);
  return requestedImdbId ? { ...detail, id: requestedImdbId } : detail;
}

export interface BuiltInTmdbCatalog {
  id: string;
  type: 'movie' | 'series';
  kind: TmdbCatalogKind;
  name: string;
  description: string;
  supportsGenre: boolean;
  supportsSearch: boolean;
}

export const BUILT_IN_TMDB_CATALOGS: BuiltInTmdbCatalog[] = [
  {
    id: 'ntmdb-trending-movie',
    type: 'movie',
    kind: 'trending',
    name: 'Filmy na topie (tydzień)',
    description: 'Najpopularniejsze filmy ostatnich 7 dni według społeczności TMDB — polskie tytuły, plakaty, opisy i oceny.',
    supportsGenre: true,
    supportsSearch: true,
  },
  {
    id: 'ntmdb-now-movie',
    type: 'movie',
    kind: 'now_playing',
    name: 'Teraz w kinach (PL)',
    description: 'Aktualne premiery filmowe wyświetlane w polskich kinach wraz z opisami, ocenami i zwiastunami.',
    supportsGenre: false,
    supportsSearch: false,
  },
  {
    id: 'ntmdb-top-movie',
    type: 'movie',
    kind: 'top_rated',
    name: 'Najlepiej oceniane filmy',
    description: 'Najwyżej oceniane produkcje filmowe na TMDB z możliwością filtrowania według gatunków i wyszukiwania.',
    supportsGenre: true,
    supportsSearch: true,
  },
  {
    id: 'ntmdb-trending-series',
    type: 'series',
    kind: 'trending',
    name: 'Seriale na topie (tydzień)',
    description: 'Najpopularniejsze seriale ostatnich 7 dni z pełnymi listami sezonów, odcinków i opisami po polsku.',
    supportsGenre: true,
    supportsSearch: true,
  },
  {
    id: 'ntmdb-top-series',
    type: 'series',
    kind: 'top_rated',
    name: 'Najlepiej oceniane seriale',
    description: 'Klasyki i nowości serialowe z najwyższymi ocenami widzów TMDB, obsadą oraz datami emisji odcinków.',
    supportsGenre: true,
    supportsSearch: true,
  },
];

export interface TmdbCustomListResult {
  listId: string;
  name: string;
  description: string;
  itemCount: number;
  items: TmdbMetaSummary[];
}

export function parseTmdbListId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{1,12}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    if (!u.hostname.toLowerCase().endsWith('themoviedb.org')) return null;
    const m = u.pathname.match(/\/list\/(\d{1,12})(?:[-/]|$)/i);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

export async function fetchTmdbCustomList(
  listId: string,
  filterType?: 'movie' | 'series',
  forceRefresh = false,
): Promise<TmdbCustomListResult> {
  const cleanId = parseTmdbListId(listId);
  if (!cleanId) {
    throw new Error('Nieprawidłowy identyfikator lub link listy TMDB.');
  }

  const cacheKey = `list:${cleanId}`;
  let base = forceRefresh ? null : getCached<TmdbCustomListResult>(cacheKey);

  if (!base) {
    let pending = inflightCustomLists.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        const [movieGenres, seriesGenres, data] = await Promise.all([
          getTmdbGenres('movie').catch(() => []),
          getTmdbGenres('series').catch(() => []),
          tmdbFetchJson<{
            name?: string;
            description?: string;
            item_count?: number;
            items?: Array<Record<string, unknown>>;
          }>(`/list/${encodeURIComponent(cleanId)}`),
        ]);

        const movieGenreMap = new Map(movieGenres.map((g) => [g.id, g.name]));
        const seriesGenreMap = new Map(seriesGenres.map((g) => [g.id, g.name]));
        const mappedItems: TmdbMetaSummary[] = [];

        for (const rawItem of data.items || []) {
          const mediaType = rawItem.media_type === 'tv' || (!rawItem.title && Boolean(rawItem.name))
            ? 'series'
            : 'movie';
          const mapped = mapRawItemToSummary(
            rawItem,
            mediaType,
            mediaType === 'series' ? seriesGenreMap : movieGenreMap,
          );
          if (mapped) mappedItems.push(mapped);
        }

        const result: TmdbCustomListResult = {
          listId: cleanId,
          name: String(data.name || `Lista TMDB #${cleanId}`).trim(),
          description: String(data.description || '').trim(),
          itemCount: Number(data.item_count || mappedItems.length),
          items: mappedItems,
        };
        setCached(cacheKey, result, LIST_TTL_MS);
        return result;
      })();
      inflightCustomLists.set(cacheKey, pending);
    }

    try {
      base = await pending;
    } finally {
      inflightCustomLists.delete(cacheKey);
    }
  }

  if (filterType) {
    return {
      ...base,
      items: base.items.filter((item) => item.type === filterType),
    };
  }
  return base;
}

export async function testTmdbConnection(): Promise<{
  configured: boolean;
  reachable: boolean;
  message: string;
  sampleCount: number;
}> {
  if (!isTmdbConfigured()) {
    return {
      configured: false,
      reachable: false,
      message: 'Brak klucza TMDB_API_KEY w zmiennych środowiskowych serwera.',
      sampleCount: 0,
    };
  }
  try {
    const trending = await fetchTmdbCatalog({ type: 'movie', kind: 'trending' });
    return {
      configured: true,
      reachable: true,
      message: `Połączenie z TMDB API (pl-PL) działa poprawnie.`,
      sampleCount: trending.length,
    };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      message: err instanceof Error ? err.message : 'Nie udało się połączyć z TMDB API.',
      sampleCount: 0,
    };
  }
}

const HARD_RELEASE_STOP_TOKEN_RE =
  /^(?:2160p|1080p|720p|480p|576p|360p|4k|uhd|fhd|bluray|blu-ray|bdrip|brrip|web-dl|webdl|webrip|web|hdtv|hdrip|dvdrip|dvdscr|remux|hdr|hdr10|hdr10\+|dv|dovi|dolby|atmos|x264|x265|h264|h265|hevc|av1|xvid|divx|aac|ac3|eac3|dts|dtshd|truehd|flac|mp3|ddp|ddp5|dd5|5\.1|7\.1|2\.0|10bit|8bit|multi|dual|pol|polish|lektor|dubbing|dub|napisy|sub|subs|subbed|amzn|amazon|dsnp|disney|hmax|atvp|pcok|proper|repack|internal|limited|readnfo|complete|season|sezon|odcinek|odc|pldub|plsub|pl|nf|hbo|s\d{1,2}|s\d{1,2}e\d{1,3}|e\d{1,3})$/i;

const SOFT_RELEASE_STOP_TOKEN_RE = /^(?:hd|sd|max|sky|cut|eng|vision|apple|player|canal|tvp|extended|unrated|directors|imax)$/i;

const LEADING_NOISE_TOKEN_RE =
  /^(?:pl|pol|polish|eng|lektor|dubbing|dub|napisy|sub|subbed|multi|dual|4k|uhd|fhd|hd|1080p|720p|2160p|dvdrip|webrip|web-dl|bluray|film|serial|bajka|pldub|plsub)$/i;

function stripDiacritics(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replaceAll('ł', 'l')
    .replaceAll('Ł', 'L');
}

function cleanSingleSegmentTitle(segment: string): string {
  const tokens = segment
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[._]+/g, ' ')
    .replace(/[()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  // Drop leading language/quality noise tokens like "[PL] Lektor Incepcja"
  while (tokens.length > 1 && LEADING_NOISE_TOKEN_RE.test(tokens[0]!)) {
    tokens.shift();
  }

  const kept: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (/^(?:19|20)\d{2}$/.test(tok) && kept.length > 0) break;
    if (/^s\d{1,2}(?:e\d{1,3})?$/i.test(tok) && kept.length > 0) break;
    if (/^\d{1,2}x\d{1,2}$/i.test(tok) && kept.length > 0) break;
    if (/^(?:sezon|season|odcinek)\s*\d*/i.test(tok) && kept.length > 0) break;
    if (kept.length > 0 && HARD_RELEASE_STOP_TOKEN_RE.test(tok)) break;
    if (
      kept.length > 0 &&
      SOFT_RELEASE_STOP_TOKEN_RE.test(tok) &&
      i + 1 < tokens.length &&
      (HARD_RELEASE_STOP_TOKEN_RE.test(tokens[i + 1]!) || /^(?:19|20)\d{2}$/.test(tokens[i + 1]!))
    ) {
      break;
    }
    if (
      kept.length > 0 &&
      (tok === '-' || tok === '–' || tok === '—') &&
      i + 1 < tokens.length &&
      (HARD_RELEASE_STOP_TOKEN_RE.test(tokens[i + 1]!) ||
        SOFT_RELEASE_STOP_TOKEN_RE.test(tokens[i + 1]!) ||
        /^(?:19|20)\d{2}$/.test(tokens[i + 1]!))
    ) {
      break;
    }
    if (tok === '-' || tok === '–' || tok === '—') {
      if (kept.length > 0 && /^[a-z0-9]{2,}$/i.test(tokens[i + 1] || '') && i === tokens.length - 2) {
        // Likely "-GROUP" release tag at end
        break;
      }
      continue;
    }
    kept.push(tok);
    if (kept.length >= 10) break;
  }

  return kept.join(' ').replace(/\s*[-–—:,]+\s*$/, '').trim();
}

export function buildReleaseTitleCandidates(rawName: string): {
  candidates: string[];
  year?: string;
  isSeries: boolean;
} {
  const withoutExt = rawName
    .replace(/\.(mp4|mkv|avi|mov|wmv|webm|m4v|ts|m2ts|mpg|mpeg)$/i, '')
    .replace(/^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.[a-z]{2,6}\s*[-–—_:]\s*/i, '')
    .trim();

  const isSeries =
    /(?:^|[\s._\-[])(?:s\d{1,2}\s*e\d{1,3}|s\d{1,2}(?:[\s._\-]|$)|sezon\s*\d{1,2}|season\s*\d{1,2}|\d{1,2}x\d{1,2}|complete[\s._-]+series)(?:[\s._\-\]]|$)/i.test(
      withoutExt,
    );

  const yearMatch = withoutExt.match(/(?:^|[\s._\-(\[])((?:19|20)\d{2})(?:[\s._\-)\]]|$)/);
  const year = yearMatch?.[1];

  const seen = new Set<string>();
  const candidates: string[] = [];
  const push = (val: string) => {
    const clean = val.replace(/\s+/g, ' ').trim();
    if (clean.length < 2) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(clean);
    }
  };

  // Full name cleaned
  const mainTitle = cleanSingleSegmentTitle(withoutExt);
  push(mainTitle);

  // Split dual titles like "Król Lew / The Lion King (1994)" or "Incepcja - Inception (2010)"
  const splitParts = withoutExt.split(/\s*(?:\/|\||\s-\s)\s*/);
  if (splitParts.length >= 2) {
    for (const part of splitParts.slice(0, 3)) {
      push(cleanSingleSegmentTitle(part));
    }
  }

  // Diacritics-free fallback for Polish titles
  if (mainTitle) {
    push(stripDiacritics(mainTitle));
  }

  // First 3 words fallback if title is unusually long (e.g. appended torrent group junk)
  const words = mainTitle.split(/\s+/).filter(Boolean);
  if (words.length >= 5) {
    push(words.slice(0, 4).join(' '));
    push(words.slice(0, 3).join(' '));
  }

  return {
    candidates: candidates.length > 0 ? candidates : [withoutExt.slice(0, 60).trim()].filter(Boolean),
    year,
    isSeries,
  };
}

export function parseReleaseTitleForTmdb(rawName: string): {
  title: string;
  year?: string;
  isSeries: boolean;
} {
  const { candidates, year, isSeries } = buildReleaseTitleCandidates(rawName);
  return { title: candidates[0] || '', year, isSeries };
}

export function clearReleaseMatchCache(): void {
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith('match:') || key.startsWith('cinemeta:')) {
      cache.delete(key);
    }
  }
}

function normalizeComparableTitle(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isTitleMatchReasonable(query: string, candidate: string): boolean {
  const qNorm = normalizeComparableTitle(query);
  const cNorm = normalizeComparableTitle(candidate);
  if (!qNorm || !cNorm) return false;
  if (qNorm === cNorm) return true;
  if (qNorm.length >= 4 && (cNorm.startsWith(qNorm) || qNorm.startsWith(cNorm))) return true;

  const stop = new Set(['the', 'and', 'for', 'of', 'in', 'on', 'to', 'a', 'an', 'de', 'la', 'le']);
  const qTokens = qNorm.split(' ').filter((t) => t.length >= 2 && !stop.has(t));
  const cTokens = new Set(cNorm.split(' ').filter((t) => t.length >= 2 && !stop.has(t)));
  if (qTokens.length === 0) return qNorm === cNorm;
  const overlap = qTokens.filter((t) => cTokens.has(t)).length;
  // Require strong overlap so short/foreign titles don't match random cartoons
  if (qTokens.length === 1) {
    return overlap === 1 && cNorm.length <= qNorm.length + 12;
  }
  return overlap / qTokens.length >= 0.6;
}

async function fetchCinemetaPosterMatch(
  query: string,
  primaryType: 'movie' | 'series',
  year?: string,
  strictType = false,
): Promise<TmdbMetaSummary | null> {
  const cacheKey = `cinemeta:${strictType ? 's:' : ''}${primaryType}:${year || ''}:${query.toLowerCase()}`;
  const cached = getCached<{ item: TmdbMetaSummary | null }>(cacheKey);
  if (cached) return cached.item;

  const typesToTry: Array<'movie' | 'series'> = strictType
    ? [primaryType]
    : primaryType === 'series'
      ? ['series', 'movie']
      : ['movie', 'series'];

  for (const mediaType of typesToTry) {
    try {
      const url = `https://v3-cinemeta.strem.io/catalog/${mediaType}/top/search=${encodeURIComponent(query)}.json`;
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (compatible; Stremio/4.4)',
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) continue;
      const json = (await response.json()) as {
        metas?: Array<{
          id?: string;
          type?: string;
          name?: string;
          poster?: string;
          background?: string;
          releaseInfo?: string;
          imdbRating?: string;
          description?: string;
          genres?: string[];
        }>;
      };
      const metas = Array.isArray(json.metas) ? json.metas : [];
      const matched = metas.filter(
        (m) =>
          typeof m?.poster === 'string' &&
          m.poster.startsWith('http') &&
          typeof m.name === 'string' &&
          isTitleMatchReasonable(query, m.name),
      );
      if (matched.length === 0) continue;

      let chosen = matched[0]!;
      if (year) {
        const yearHit = matched.find(
          (m) => typeof m.releaseInfo === 'string' && m.releaseInfo.includes(year),
        );
        if (yearHit) chosen = yearHit;
      }

      const summary: TmdbMetaSummary = {
        id: chosen.id || `cm:${mediaType}:${query}`,
        tmdbId: 0,
        imdbId: typeof chosen.id === 'string' && chosen.id.startsWith('tt') ? chosen.id : null,
        type: mediaType,
        name: chosen.name || query,
        poster: chosen.poster!,
        background: chosen.background || chosen.poster!,
        description: chosen.description || '',
        releaseInfo: chosen.releaseInfo || year || '',
        imdbRating: chosen.imdbRating || '',
        genres: Array.isArray(chosen.genres) ? chosen.genres.slice(0, 6) : [],
      };
      setCached(cacheKey, { item: summary }, 24 * 60 * 60 * 1000);
      return summary;
    } catch {
      // Try next type silently
    }
  }

  setCached(cacheKey, { item: null }, 5 * 60 * 1000);
  return null;
}

export async function findTmdbMatchForRelease(
  rawName: string,
  options?: { preferredType?: 'movie' | 'series' },
): Promise<TmdbMetaSummary | null> {
  const { candidates, year, isSeries } = buildReleaseTitleCandidates(rawName);
  const primaryTitle = candidates[0];
  if (!primaryTitle || primaryTitle.length < 2) return null;

  const strictType = Boolean(options?.preferredType);
  const primaryType: 'movie' | 'series' =
    options?.preferredType || (isSeries ? 'series' : 'movie');
  const cacheKey = `match:${strictType ? 's:' : ''}${primaryType}:${year || ''}:${primaryTitle.toLowerCase()}`;
  const cached = getCached<{ item: TmdbMetaSummary | null }>(cacheKey);
  if (cached) return cached.item;

  // 1) Try TMDB API first if configured (multi-candidate, pl-PL then en-US)
  if (isTmdbConfigured()) {
    try {
      const mediaPath = primaryType === 'series' ? 'tv' : 'movie';
      const genres = await getTmdbGenres(primaryType).catch(() => []);

      const searchOne = async (
        query: string,
        language: string,
        withYear: boolean,
        useMulti: boolean,
      ): Promise<{ raw: Record<string, unknown>; type: 'movie' | 'series' } | null> => {
        const params: Record<string, string | number | undefined> = {
          query,
          include_adult: 'false',
          page: 1,
          language,
        };
        if (withYear && year && !useMulti) {
          params[primaryType === 'series' ? 'first_air_date_year' : 'year'] = year;
        }
        const path = useMulti ? '/search/multi' : `/search/${mediaPath}`;
        const res = await tmdbFetchJson<TmdbListResponse>(path, params).catch(() => ({ results: [] }));
        const list = (res.results || []).filter((r) =>
          useMulti ? (r?.media_type === 'movie' || r?.media_type === 'tv') && r?.id : Boolean(r?.id),
        );
        const picked = list.find((r) => {
          if (typeof r?.poster_path !== 'string' || !r.poster_path) return false;
          const label = String(r.title || r.name || '');
          const origLabel = String(r.original_title || r.original_name || '');
          return (
            isTitleMatchReasonable(query, label) ||
            (Boolean(origLabel) && isTitleMatchReasonable(query, origLabel))
          );
        });
        if (!picked) return null;
        const resolvedType: 'movie' | 'series' = useMulti
          ? picked.media_type === 'tv'
            ? 'series'
            : 'movie'
          : primaryType;
        return { raw: picked, type: resolvedType };
      };

      let found: { raw: Record<string, unknown>; type: 'movie' | 'series' } | null = null;
      for (const cand of candidates.slice(0, 4)) {
        if (year) {
          found = await searchOne(cand, 'pl-PL', true, false);
          if (found) break;
        }
        found = await searchOne(cand, 'pl-PL', false, false);
        if (found) break;
        found = await searchOne(cand, 'en-US', false, false);
        if (found) break;
        if (!strictType) {
          found = await searchOne(cand, 'pl-PL', false, true);
          if (found) break;
        }
      }

      if (found) {
        const finalGenres =
          found.type === primaryType ? genres : await getTmdbGenres(found.type).catch(() => []);
        const genreMap = new Map(finalGenres.map((g) => [g.id, g.name]));
        const summary = mapRawItemToSummary(found.raw, found.type, genreMap);
        if (summary?.poster) {
          setCached(cacheKey, { item: summary }, 24 * 60 * 60 * 1000);
          return summary;
        }
      }
    } catch {
      // Fall through to Cinemeta fallback
    }
  }

  // 2) Free Cinemeta (IMDb/Metahub) poster fallback — works even without TMDB_API_KEY
  for (const cand of candidates.slice(0, 3)) {
    const cm = await fetchCinemetaPosterMatch(cand, primaryType, year, strictType);
    if (cm?.poster) {
      setCached(cacheKey, { item: cm }, 24 * 60 * 60 * 1000);
      return cm;
    }
  }

  setCached(cacheKey, { item: null }, 5 * 60 * 1000);
  return null;
}
