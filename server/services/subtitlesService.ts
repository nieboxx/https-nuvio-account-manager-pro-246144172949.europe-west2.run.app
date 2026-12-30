export interface PolishSubtitleItem {
  id: string;
  fileId: number;
  release: string;
  language: string;
  downloadCount: number;
  hearingImpaired: boolean;
  fps: number | null;
  fromTrusted: boolean;
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const OPENSUB_BASE = 'https://api.opensubtitles.com/api/v1';
const CACHE_TTL_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8_000;
const cache = new Map<string, CacheEntry<PolishSubtitleItem[]>>();

export function getOpenSubtitlesApiKey(): string {
  return (process.env.OPENSUBTITLES_API_KEY || '').trim();
}

export function isOpenSubtitlesConfigured(): boolean {
  return getOpenSubtitlesApiKey().length >= 8;
}

export async function searchPolishSubtitles(params: {
  imdbId?: string;
  query?: string;
  season?: number | null;
  episode?: number | null;
}): Promise<PolishSubtitleItem[]> {
  const apiKey = getOpenSubtitlesApiKey();
  if (!apiKey) return [];

  const imdbNum = params.imdbId?.trim().replace(/^tt/i, '') || '';
  const query = params.query?.trim() || '';
  if (!imdbNum && !query) return [];

  const cacheKey = `${imdbNum}|${query.toLowerCase()}|${params.season ?? ''}|${params.episode ?? ''}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const url = new URL(`${OPENSUB_BASE}/subtitles`);
  url.searchParams.set('languages', 'pl');
  if (imdbNum && /^\d{5,12}$/.test(imdbNum)) {
    url.searchParams.set('imdb_id', imdbNum);
  } else if (query) {
    url.searchParams.set('query', query.slice(0, 100));
  }
  if (params.season && params.season > 0) {
    url.searchParams.set('season_number', String(params.season));
  }
  if (params.episode && params.episode > 0) {
    url.searchParams.set('episode_number', String(params.episode));
  }
  url.searchParams.set('order_by', 'download_count');
  url.searchParams.set('order_direction', 'desc');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url.toString(), {
      headers: {
        'Api-Key': apiKey,
        'User-Agent': 'NuvioAccountManagerPRO/1.0',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`OpenSubtitles HTTP ${res.status}`);
    }
    const json = (await res.json()) as { data?: Array<Record<string, unknown>> };
    const items: PolishSubtitleItem[] = [];

    for (const row of json.data || []) {
      const attrs = (row.attributes as Record<string, unknown>) || {};
      const files = Array.isArray(attrs.files) ? (attrs.files as Array<Record<string, unknown>>) : [];
      const firstFile = files[0];
      const fileId = Number(firstFile?.file_id || 0);
      if (!Number.isInteger(fileId) || fileId <= 0) continue;

      items.push({
        id: String(row.id || fileId),
        fileId,
        release: String(attrs.release || firstFile?.file_name || `Napisy PL #${fileId}`).trim(),
        language: 'pl',
        downloadCount: Number(attrs.download_count || 0),
        hearingImpaired: Boolean(attrs.hearing_impaired),
        fps: typeof attrs.fps === 'number' ? attrs.fps : null,
        fromTrusted: Boolean(attrs.from_trusted),
      });
    }

    if (cache.size > 300) cache.clear();
    cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, value: items.slice(0, 20) });
    return items.slice(0, 20);
  } finally {
    clearTimeout(timer);
  }
}

export async function getOpenSubtitleDownloadLink(fileId: number): Promise<string> {
  if (!Number.isInteger(fileId) || fileId <= 0) {
    throw new Error('Nieprawidłowy identyfikator pliku napisów.');
  }
  const apiKey = getOpenSubtitlesApiKey();
  if (!apiKey) {
    throw new Error('Brak klucza OPENSUBTITLES_API_KEY po stronie serwera.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${OPENSUB_BASE}/download`, {
      method: 'POST',
      headers: {
        'Api-Key': apiKey,
        'Content-Type': 'application/json',
        'User-Agent': 'NuvioAccountManagerPRO/1.0',
        Accept: 'application/json',
      },
      body: JSON.stringify({ file_id: fileId }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`OpenSubtitles download HTTP ${res.status}`);
    }
    const json = (await res.json()) as { link?: string };
    const link = typeof json.link === 'string' ? json.link.trim() : '';
    const parsed = new URL(link);
    if (parsed.protocol !== 'https:') {
      throw new Error('Odrzucono niezabezpieczony adres pliku napisów.');
    }
    return parsed.toString();
  } finally {
    clearTimeout(timer);
  }
}
