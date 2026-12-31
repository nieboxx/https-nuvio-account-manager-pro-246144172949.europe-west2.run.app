import { validateExternalMediaUrl } from '../security.ts';
import { fetchM3uContent, parseM3uPlaylist, sanitizeLogoUrl, type ParsedIptvChannel } from './iptvParser.ts';

export type XtreamOutputFormat = 'ts' | 'm3u8';

export interface XtreamCredentials {
  serverUrl: string;
  username: string;
  password: string;
  output: XtreamOutputFormat;
}

const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_CHANNELS = 5000;
const MAX_REDIRECTS = 3;
const REDACTED_SENTINEL = '***';

/**
 * Masks sensitive query parameters (password/pass/pwd) before sending URLs to the browser.
 */
export function redactUrlPassword(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    let mutated = false;
    for (const key of ['password', 'pass', 'pwd']) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, REDACTED_SENTINEL);
        mutated = true;
      }
    }
    if (!mutated) return rawUrl;
    // Keep '***' readable instead of '%2A%2A%2A'
    return parsed.toString().replaceAll('%2A%2A%2A', REDACTED_SENTINEL);
  } catch {
    return rawUrl;
  }
}

export function redactXtreamPathPassword(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    const match = parsed.pathname.match(/^(\/(?:live|movie|series)\/[^/]+\/)([^/]+)(\/.*)$/);
    if (!match) return rawUrl;
    parsed.pathname = `${match[1]}${REDACTED_SENTINEL}${match[3]}`;
    return parsed.toString().replaceAll('%2A%2A%2A', REDACTED_SENTINEL);
  } catch {
    return rawUrl;
  }
}

export function isRedactedUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  if (/([?&](?:password|pass|pwd)=)(\*\*\*|%2A%2A%2A)(?:&|$)/i.test(rawUrl)) return true;
  if (/\/(?:live|movie|series)\/[^/]+\/(?:\*\*\*|%2A%2A%2A)\//i.test(rawUrl)) return true;
  return false;
}

/**
 * Validates and normalizes an Xtream Codes server base URL (blocks private/loopback hosts).
 */
export function normalizeXtreamServerUrl(raw: string): { valid: boolean; baseUrl?: string; reason?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Podaj adres serwera Xtream Codes (np. http://tv.dostawca.pl:8080).' };
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const check = validateExternalMediaUrl(withScheme);
  if (!check.valid || !check.url) {
    return { valid: false, reason: check.reason || 'Nieprawidłowy adres serwera Xtream Codes.' };
  }

  const url = check.url;
  url.hash = '';
  url.search = '';
  url.username = '';
  url.password = '';

  let pathname = url.pathname.replace(/\/+$/, '');
  pathname = pathname.replace(/\/(?:player_api|get|xmltv|panel_api)\.php$/i, '');
  pathname = pathname.replace(/\/(?:live|movie|series)\/.*$/i, '');
  url.pathname = pathname;

  const baseUrl = url.toString().replace(/\/+$/, '');
  return { valid: true, baseUrl };
}

export function buildXtreamM3uUrl(creds: XtreamCredentials): string {
  const url = new URL(`${creds.serverUrl}/get.php`);
  url.searchParams.set('username', creds.username);
  url.searchParams.set('password', creds.password);
  url.searchParams.set('type', 'm3u_plus');
  url.searchParams.set('output', creds.output);
  return url.toString();
}

export function buildXtreamEpgUrl(creds: Pick<XtreamCredentials, 'serverUrl' | 'username' | 'password'>): string {
  const url = new URL(`${creds.serverUrl}/xmltv.php`);
  url.searchParams.set('username', creds.username);
  url.searchParams.set('password', creds.password);
  return url.toString();
}

function buildXtreamApiUrl(
  creds: Pick<XtreamCredentials, 'serverUrl' | 'username' | 'password'>,
  action?: string,
): string {
  const url = new URL(`${creds.serverUrl}/player_api.php`);
  url.searchParams.set('username', creds.username);
  url.searchParams.set('password', creds.password);
  if (action) url.searchParams.set('action', action);
  return url.toString();
}

/**
 * Extracts Xtream credentials back from a stored get.php playlist URL (used during sync).
 */
export function parseXtreamCredentialsFromUrl(rawUrl: string): XtreamCredentials | null {
  try {
    const parsed = new URL(rawUrl);
    const username = parsed.searchParams.get('username')?.trim() || '';
    const password = parsed.searchParams.get('password') || '';
    if (!username || !password) return null;
    const norm = normalizeXtreamServerUrl(rawUrl);
    if (!norm.valid || !norm.baseUrl) return null;
    const rawOut = (parsed.searchParams.get('output') || '').toLowerCase();
    const output: XtreamOutputFormat = rawOut === 'm3u8' || rawOut === 'hls' ? 'm3u8' : 'ts';
    return {
      serverUrl: norm.baseUrl,
      username,
      password,
      output,
    };
  } catch {
    return null;
  }
}

async function fetchJsonSafe(
  initialUrl: string,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; data?: unknown; error?: string; notJson?: boolean }> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = validateExternalMediaUrl(currentUrl);
    if (!check.valid || !check.url) {
      return { ok: false, status: 0, error: check.reason || 'Nieprawidłowy adres serwera Xtream Codes.' };
    }

    let response: Response;
    try {
      response = await fetch(check.url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/json, text/plain, */*',
          'User-Agent': 'Nuvio-IPTV-Manager/1.0',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        return { ok: false, status: 0, error: 'Przekroczono limit czasu połączenia z serwerem Xtream Codes.' };
      }
      return { ok: false, status: 0, error: 'Nie udało się połączyć z serwerem Xtream Codes.' };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) {
        return { ok: false, status: response.status, error: 'Zbyt wiele przekierowań z serwera Xtream Codes.' };
      }
      try {
        currentUrl = new URL(location, check.url).toString();
      } catch {
        return { ok: false, status: response.status, error: 'Nieprawidłowe przekierowanie z serwera Xtream Codes.' };
      }
      continue;
    }

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: `Serwer Xtream Codes odpowiedział kodem HTTP ${response.status}.`,
      };
    }

    const contentLength = Number.parseInt(response.headers.get('content-length') || '0', 10);
    if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
      return { ok: false, status: response.status, error: 'Odpowiedź serwera Xtream Codes przekracza limit 10 MB.' };
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return { ok: false, status: response.status, error: 'Serwer Xtream Codes zwrócił pustą odpowiedź.' };
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          return { ok: false, status: response.status, error: 'Odpowiedź serwera Xtream Codes przekracza limit 10 MB.' };
        }
        chunks.push(value);
      }
    }

    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text) {
      return { ok: false, status: response.status, notJson: true, error: 'Serwer zwrócił pustą odpowiedź.' };
    }

    try {
      const data = JSON.parse(text) as unknown;
      return { ok: true, status: response.status, data };
    } catch {
      return {
        ok: false,
        status: response.status,
        notJson: true,
        error: 'Serwer nie zwrócił poprawnego JSON z API Xtream Codes.',
      };
    }
  }

  return { ok: false, status: 0, error: 'Nie udało się pobrać danych z serwera Xtream Codes.' };
}

interface XtreamAuthResponse {
  user_info?: {
    auth?: number | string | boolean;
    status?: string;
    message?: string;
  };
}

interface XtreamCategory {
  category_id?: string | number;
  category_name?: string;
}

interface XtreamLiveStream {
  stream_id?: string | number;
  name?: string;
  stream_icon?: string;
  epg_channel_id?: string | null;
  category_id?: string | number;
  direct_source?: string;
}

export async function fetchXtreamLiveChannels(
  rawCreds: XtreamCredentials,
  timeoutMs = 15_000,
): Promise<{
  ok: boolean;
  channels?: ParsedIptvChannel[];
  normalizedServerUrl?: string;
  usedFallbackM3u?: boolean;
  error?: string;
  latencyMs: number;
}> {
  const started = Date.now();
  const norm = normalizeXtreamServerUrl(rawCreds.serverUrl);
  if (!norm.valid || !norm.baseUrl) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: norm.reason || 'Nieprawidłowy adres serwera Xtream Codes.',
    };
  }

  const creds: XtreamCredentials = {
    serverUrl: norm.baseUrl,
    username: rawCreds.username.trim(),
    password: rawCreds.password,
    output: rawCreds.output === 'm3u8' ? 'm3u8' : 'ts',
  };

  if (!creds.username || !creds.password) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: 'Podaj login i hasło do konta Xtream Codes.',
    };
  }

  // 1) Try native Xtream Codes JSON API (player_api.php)
  const authRes = await fetchJsonSafe(buildXtreamApiUrl(creds), timeoutMs);
  if (authRes.ok && authRes.data && typeof authRes.data === 'object') {
    const userInfo = (authRes.data as XtreamAuthResponse).user_info;
    if (userInfo) {
      const authVal = userInfo.auth;
      const isAuthenticated = authVal === 1 || authVal === '1' || authVal === true;
      if (!isAuthenticated) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          error: 'Nieprawidłowy login lub hasło Xtream Codes.',
        };
      }
      const status = typeof userInfo.status === 'string' ? userInfo.status.trim().toLowerCase() : '';
      if (status && status !== 'active') {
        const label = status === 'expired' ? 'wygasło' : status === 'banned' ? 'zostało zablokowane' : `ma status „${userInfo.status}”`;
        return {
          ok: false,
          latencyMs: Date.now() - started,
          error: `Konto Xtream Codes ${label}.`,
        };
      }
    }

    const [catRes, streamsRes] = await Promise.all([
      fetchJsonSafe(buildXtreamApiUrl(creds, 'get_live_categories'), timeoutMs),
      fetchJsonSafe(buildXtreamApiUrl(creds, 'get_live_streams'), timeoutMs),
    ]);

    if (streamsRes.ok && Array.isArray(streamsRes.data)) {
      const categoryMap = new Map<string, string>();
      if (catRes.ok && Array.isArray(catRes.data)) {
        for (const cat of catRes.data as XtreamCategory[]) {
          const cid = cat.category_id !== undefined ? String(cat.category_id).trim() : '';
          const cname = typeof cat.category_name === 'string' ? cat.category_name.trim() : '';
          if (cid && cname) categoryMap.set(cid, cname.slice(0, 80));
        }
      }

      const encodedUser = encodeURIComponent(creds.username);
      const encodedPass = encodeURIComponent(creds.password);
      const ext = creds.output === 'm3u8' ? 'm3u8' : 'ts';

      const channels: ParsedIptvChannel[] = [];
      for (const item of streamsRes.data as XtreamLiveStream[]) {
        if (channels.length >= MAX_CHANNELS) break;
        const streamId = item.stream_id !== undefined ? String(item.stream_id).trim() : '';
        if (!streamId || !/^[a-zA-Z0-9_-]+$/.test(streamId)) continue;

        const name = (typeof item.name === 'string' ? item.name.trim() : '').slice(0, 120) || `Kanał ${streamId}`;
        const cid = item.category_id !== undefined ? String(item.category_id).trim() : '';
        const groupTitle = categoryMap.get(cid) || 'Ogólne';
        const logoUrl = sanitizeLogoUrl(typeof item.stream_icon === 'string' ? item.stream_icon : '');
        const tvgId = (typeof item.epg_channel_id === 'string' ? item.epg_channel_id.trim() : '').slice(0, 120);

        const candidateStreamUrl = `${creds.serverUrl}/live/${encodedUser}/${encodedPass}/${streamId}.${ext}`;
        const streamCheck = validateExternalMediaUrl(candidateStreamUrl);
        if (!streamCheck.valid || !streamCheck.url) continue;

        channels.push({
          name,
          groupTitle,
          logoUrl,
          tvgId,
          streamUrl: streamCheck.url.toString(),
          sortOrder: channels.length,
        });
      }

      if (channels.length === 0) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          error: 'Konto Xtream Codes nie zwróciło żadnych kanałów TV na żywo.',
        };
      }

      return {
        ok: true,
        channels,
        normalizedServerUrl: creds.serverUrl,
        usedFallbackM3u: false,
        latencyMs: Date.now() - started,
      };
    }
  }

  // 2) Fallback to M3U export (get.php) for panels where player_api.php is unavailable/non-JSON
  if (authRes.notJson || authRes.status === 404 || authRes.status === 405 || authRes.status === 501) {
    const m3uUrl = buildXtreamM3uUrl(creds);
    const fetched = await fetchM3uContent(m3uUrl, timeoutMs);
    if (!fetched.ok || !fetched.content) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: fetched.error || authRes.error || 'Nie udało się pobrać listy kanałów z serwera Xtream Codes.',
      };
    }
    const channels = parseM3uPlaylist(fetched.content);
    if (channels.length === 0) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: 'Serwer Xtream Codes nie zwrócił żadnych prawidłowych kanałów.',
      };
    }
    return {
      ok: true,
      channels,
      normalizedServerUrl: creds.serverUrl,
      usedFallbackM3u: true,
      latencyMs: Date.now() - started,
    };
  }

  return {
    ok: false,
    latencyMs: Date.now() - started,
    error: authRes.error || 'Nie udało się połączyć z serwerem Xtream Codes.',
  };
}
