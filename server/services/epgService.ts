import zlib from 'node:zlib';
import { validateExternalMediaUrl } from '../security.ts';

export interface EpgProgrammeItem {
  startMs: number;
  stopMs: number;
  startLabel: string;
  stopLabel: string;
  title: string;
  subtitle: string;
  description: string;
  category: string;
}

export interface ChannelEpgSchedule {
  current: EpgProgrammeItem | null;
  next: EpgProgrammeItem | null;
  upcoming: EpgProgrammeItem[];
}

export interface EpgCacheStatus {
  epgUrl: string;
  loaded: boolean;
  lastUpdatedAt: string | null;
  lastError: string | null;
  channelCount: number;
  programmeCount: number;
  fetching: boolean;
}

interface InternalProgramme {
  startMs: number;
  stopMs: number;
  title: string;
  subtitle: string;
  description: string;
  category: string;
}

interface CachedEpg {
  epgUrl: string;
  fetchedAtMs: number;
  lastUpdatedAt: string | null;
  lastError: string | null;
  channelCount: number;
  programmeCount: number;
  rawXml: string;
  byChannelId: Map<string, InternalProgramme[]>;
  byNormalizedId: Map<string, string>;
  byNormalizedName: Map<string, string>;
}

const MAX_COMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_DECOMPRESSED_BYTES = 80 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const CACHE_TTL_MS = 20 * 60 * 1000;
const ERROR_RETRY_MS = 2 * 60 * 1000;
const WINDOW_PAST_MS = 2 * 60 * 60 * 1000;
const WINDOW_FUTURE_MS = 24 * 60 * 60 * 1000;

const epgCache = new Map<string, CachedEpg>();
const inFlight = new Map<string, Promise<CachedEpg>>();

const timeFormatterPl = new Intl.DateTimeFormat('pl-PL', {
  timeZone: 'Europe/Warsaw',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatTimePl(ms: number): string {
  return timeFormatterPl.format(new Date(ms));
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .trim();
}

function normalizeKey(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\.(pl|hd|fhd|uhd|4k|tv)$/i, '')
    .replace(/[^a-z0-9]/g, '');
}

function parseXmltvTimestamp(raw: string): number | null {
  const m = raw.trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\s*([+-])(\d{2})(\d{2}))?/);
  if (!m) return null;
  const year = Number.parseInt(m[1]!, 10);
  const month = Number.parseInt(m[2]!, 10) - 1;
  const day = Number.parseInt(m[3]!, 10);
  const hour = Number.parseInt(m[4]!, 10);
  const min = Number.parseInt(m[5]!, 10);
  const sec = m[6] ? Number.parseInt(m[6], 10) : 0;

  let ms = Date.UTC(year, month, day, hour, min, sec);
  if (!Number.isFinite(ms)) return null;

  if (m[7] && m[8] && m[9]) {
    const sign = m[7] === '+' ? 1 : -1;
    const offH = Number.parseInt(m[8], 10);
    const offM = Number.parseInt(m[9], 10);
    ms -= sign * (offH * 60 + offM) * 60 * 1000;
  }
  return ms;
}

function extractXmlAttr(tagAttrs: string, attrName: string): string {
  const re = new RegExp(`${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(tagAttrs);
  return decodeXmlEntities(m?.[1] ?? m?.[2] ?? '');
}

function extractFirstTagText(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = re.exec(block);
  if (!m?.[1]) return '';
  return decodeXmlEntities(m[1]).replace(/\s+/g, ' ').trim();
}

function parseXmltvContent(xml: string, nowMs = Date.now()) {
  const windowStart = nowMs - WINDOW_PAST_MS;
  const windowEnd = nowMs + WINDOW_FUTURE_MS;

  const byChannelId = new Map<string, InternalProgramme[]>();
  const byNormalizedId = new Map<string, string>();
  const byNormalizedName = new Map<string, string>();
  let channelCount = 0;
  let programmeCount = 0;

  // 1. Parse <channel id="..."> display names for fallback matching
  const channelRegex = /<channel\s+([^>]*)>([\s\S]*?)<\/channel>/gi;
  let chMatch: RegExpExecArray | null;
  while ((chMatch = channelRegex.exec(xml)) !== null) {
    const id = extractXmlAttr(chMatch[1] || '', 'id');
    if (!id) continue;
    channelCount++;
    const lowerId = id.toLowerCase();
    const normId = normalizeKey(id);
    if (normId && !byNormalizedId.has(normId)) {
      byNormalizedId.set(normId, lowerId);
    }

    const body = chMatch[2] || '';
    const dnRegex = /<display-name(?:\s[^>]*)?>([\s\S]*?)<\/display-name>/gi;
    let dnMatch: RegExpExecArray | null;
    while ((dnMatch = dnRegex.exec(body)) !== null) {
      const name = decodeXmlEntities(dnMatch[1] || '');
      const normName = normalizeKey(name);
      if (normName && !byNormalizedName.has(normName)) {
        byNormalizedName.set(normName, lowerId);
      }
    }
  }

  // 2. Parse <programme start="..." stop="..." channel="..."> within rolling window
  const progRegex = /<programme\s+([^>]*)>([\s\S]*?)<\/programme>/gi;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = progRegex.exec(xml)) !== null) {
    const attrs = pMatch[1] || '';
    const channelId = extractXmlAttr(attrs, 'channel').toLowerCase();
    if (!channelId) continue;

    const startMs = parseXmltvTimestamp(extractXmlAttr(attrs, 'start'));
    if (startMs === null) continue;
    const stopRaw = extractXmlAttr(attrs, 'stop');
    const stopMs = (stopRaw ? parseXmltvTimestamp(stopRaw) : null) ?? startMs + 60 * 60 * 1000;

    if (stopMs < windowStart || startMs > windowEnd) continue;

    const body = pMatch[2] || '';
    const title = extractFirstTagText(body, 'title').slice(0, 180);
    if (!title) continue;

    const subtitle = extractFirstTagText(body, 'sub-title').slice(0, 180);
    const description = extractFirstTagText(body, 'desc').slice(0, 500);
    const category = extractFirstTagText(body, 'category').slice(0, 60);

    let list = byChannelId.get(channelId);
    if (!list) {
      list = [];
      byChannelId.set(channelId, list);
    }
    list.push({ startMs, stopMs, title, subtitle, description, category });
    programmeCount++;

    const normId = normalizeKey(channelId);
    if (normId && !byNormalizedId.has(normId)) {
      byNormalizedId.set(normId, channelId);
    }
  }

  for (const list of byChannelId.values()) {
    list.sort((a, b) => a.startMs - b.startMs);
  }

  return {
    byChannelId,
    byNormalizedId,
    byNormalizedName,
    channelCount: channelCount || byChannelId.size,
    programmeCount,
  };
}

export async function fetchXmltvContent(
  initialUrl: string,
  timeoutMs = 20_000,
): Promise<{ ok: boolean; xml?: string; error?: string }> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = validateExternalMediaUrl(currentUrl);
    if (!check.valid || !check.url) {
      return { ok: false, error: check.reason || 'Nieprawidłowy adres EPG (XMLTV).' };
    }

    let response: Response;
    try {
      response = await fetch(check.url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'application/xml, text/xml, application/gzip, */*',
          'User-Agent': 'Nuvio-EPG-Manager/1.0',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        return { ok: false, error: 'Przekroczono limit czasu pobierania EPG.' };
      }
      return { ok: false, error: 'Nie udało się pobrać pliku EPG z podanego adresu.' };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) {
        return { ok: false, error: 'Zbyt wiele przekierowań podczas pobierania EPG.' };
      }
      try {
        currentUrl = new URL(location, check.url).toString();
      } catch {
        return { ok: false, error: 'Nieprawidłowe przekierowanie z serwera EPG.' };
      }
      continue;
    }

    if (!response.ok) {
      return { ok: false, error: `Serwer EPG odpowiedział kodem HTTP ${response.status}.` };
    }

    const contentLength = Number.parseInt(response.headers.get('content-length') || '0', 10);
    if (Number.isFinite(contentLength) && contentLength > MAX_COMPRESSED_BYTES) {
      return { ok: false, error: 'Plik EPG przekracza maksymalny rozmiar 25 MB.' };
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return { ok: false, error: 'Serwer EPG zwrócił pustą odpowiedź.' };
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_COMPRESSED_BYTES) {
          await reader.cancel();
          return { ok: false, error: 'Plik EPG przekracza maksymalny rozmiar 25 MB.' };
        }
        chunks.push(value);
      }
    }

    const buffer = Buffer.concat(chunks);
    const isGzip =
      buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;

    let xmlBuffer = buffer;
    if (isGzip) {
      try {
        xmlBuffer = zlib.gunzipSync(buffer, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
      } catch {
        return { ok: false, error: 'Nie udało się rozpakować skompresowanego pliku EPG (.gz).' };
      }
    }

    const xml = xmlBuffer.toString('utf8').replace(/^\uFEFF/, '');
    if (!xml.includes('<tv') && !xml.includes('<programme') && !xml.includes('<channel')) {
      return { ok: false, error: 'Pobrany plik nie wygląda jak poprawny XMLTV EPG.' };
    }

    return { ok: true, xml };
  }

  return { ok: false, error: 'Nie udało się pobrać pliku EPG.' };
}

async function loadAndCacheEpg(epgUrl: string): Promise<CachedEpg> {
  const existingFlight = inFlight.get(epgUrl);
  if (existingFlight) return existingFlight;

  const task = (async (): Promise<CachedEpg> => {
    const prev = epgCache.get(epgUrl);
    const result = await fetchXmltvContent(epgUrl);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (!result.ok || !result.xml) {
      const failed: CachedEpg = {
        epgUrl,
        fetchedAtMs: nowMs,
        lastUpdatedAt: prev?.lastUpdatedAt ?? null,
        lastError: result.error || 'Błąd pobierania EPG.',
        channelCount: prev?.channelCount ?? 0,
        programmeCount: prev?.programmeCount ?? 0,
        rawXml: prev?.rawXml ?? '',
        byChannelId: prev?.byChannelId ?? new Map(),
        byNormalizedId: prev?.byNormalizedId ?? new Map(),
        byNormalizedName: prev?.byNormalizedName ?? new Map(),
      };
      epgCache.set(epgUrl, failed);
      return failed;
    }

    const parsed = parseXmltvContent(result.xml, nowMs);
    const entry: CachedEpg = {
      epgUrl,
      fetchedAtMs: nowMs,
      lastUpdatedAt: nowIso,
      lastError: null,
      channelCount: parsed.channelCount,
      programmeCount: parsed.programmeCount,
      rawXml: result.xml,
      byChannelId: parsed.byChannelId,
      byNormalizedId: parsed.byNormalizedId,
      byNormalizedName: parsed.byNormalizedName,
    };
    epgCache.set(epgUrl, entry);
    return entry;
  })();

  inFlight.set(epgUrl, task);
  try {
    return await task;
  } finally {
    inFlight.delete(epgUrl);
  }
}

export async function ensureEpgCached(epgUrl: string, forceRefresh = false): Promise<CachedEpg> {
  const existing = epgCache.get(epgUrl);
  const nowMs = Date.now();
  if (!forceRefresh && existing) {
    const ttl = existing.lastError && !existing.lastUpdatedAt ? ERROR_RETRY_MS : CACHE_TTL_MS;
    if (nowMs - existing.fetchedAtMs < ttl) {
      return existing;
    }
  }
  return loadAndCacheEpg(epgUrl);
}

export function getCachedEpgStatus(epgUrl: string): EpgCacheStatus {
  const entry = epgCache.get(epgUrl);
  return {
    epgUrl,
    loaded: Boolean(entry?.lastUpdatedAt),
    lastUpdatedAt: entry?.lastUpdatedAt ?? null,
    lastError: entry?.lastError ?? null,
    channelCount: entry?.channelCount ?? 0,
    programmeCount: entry?.programmeCount ?? 0,
    fetching: inFlight.has(epgUrl),
  };
}

function findProgrammesForChannel(
  entry: CachedEpg,
  tvgId: string,
  channelName: string,
): InternalProgramme[] | null {
  const cleanId = tvgId.trim().toLowerCase();
  if (cleanId) {
    const exact = entry.byChannelId.get(cleanId);
    if (exact && exact.length > 0) return exact;

    const normId = normalizeKey(cleanId);
    if (normId) {
      const mapped = entry.byNormalizedId.get(normId);
      if (mapped) {
        const list = entry.byChannelId.get(mapped);
        if (list && list.length > 0) return list;
      }
    }
  }

  const normName = normalizeKey(channelName);
  if (normName) {
    const mappedByName = entry.byNormalizedName.get(normName) || entry.byNormalizedId.get(normName);
    if (mappedByName) {
      const list = entry.byChannelId.get(mappedByName);
      if (list && list.length > 0) return list;
    }
  }

  return null;
}

function toPublicProgramme(item: InternalProgramme): EpgProgrammeItem {
  return {
    startMs: item.startMs,
    stopMs: item.stopMs,
    startLabel: formatTimePl(item.startMs),
    stopLabel: formatTimePl(item.stopMs),
    title: item.title,
    subtitle: item.subtitle,
    description: item.description,
    category: item.category,
  };
}

export function buildScheduleFromCached(
  entry: CachedEpg | undefined,
  tvgId: string,
  channelName: string,
  nowMs = Date.now(),
  maxUpcoming = 8,
): ChannelEpgSchedule | null {
  if (!entry || entry.byChannelId.size === 0) return null;
  const list = findProgrammesForChannel(entry, tvgId, channelName);
  if (!list || list.length === 0) return null;

  let current: EpgProgrammeItem | null = null;
  const upcoming: EpgProgrammeItem[] = [];

  for (const p of list) {
    if (p.stopMs <= nowMs) continue;
    if (!current && p.startMs <= nowMs && p.stopMs > nowMs) {
      current = toPublicProgramme(p);
      continue;
    }
    if (p.startMs >= nowMs && upcoming.length < maxUpcoming) {
      upcoming.push(toPublicProgramme(p));
    }
  }

  if (!current && upcoming.length === 0) return null;
  return {
    current,
    next: upcoming[0] ?? null,
    upcoming,
  };
}

export async function getEpgScheduleMap(
  epgUrls: string[],
  channels: Array<{ id: string; tvgId: string; name: string }>,
  waitForFetch = false,
): Promise<Map<string, ChannelEpgSchedule>> {
  const result = new Map<string, ChannelEpgSchedule>();
  const uniqueUrls = Array.from(new Set(epgUrls.map((u) => u.trim()).filter(Boolean)));
  if (uniqueUrls.length === 0 || channels.length === 0) return result;

  const entries: CachedEpg[] = [];
  for (const url of uniqueUrls) {
    const existing = epgCache.get(url);
    if (existing && existing.byChannelId.size > 0) {
      entries.push(existing);
      // Trigger background refresh if stale
      if (Date.now() - existing.fetchedAtMs >= CACHE_TTL_MS && !inFlight.has(url)) {
        void loadAndCacheEpg(url);
      }
    } else if (waitForFetch) {
      entries.push(await ensureEpgCached(url));
    } else {
      // Warm cache in background without blocking catalog responses
      if (!inFlight.has(url)) {
        void ensureEpgCached(url);
      }
    }
  }

  if (entries.length === 0) return result;

  const nowMs = Date.now();
  for (const ch of channels) {
    for (const entry of entries) {
      const sched = buildScheduleFromCached(entry, ch.tvgId, ch.name, nowMs);
      if (sched) {
        result.set(ch.id, sched);
        break;
      }
    }
  }
  return result;
}

export async function getRawXmltv(epgUrl: string): Promise<{ ok: boolean; xml?: string; error?: string }> {
  const entry = await ensureEpgCached(epgUrl);
  if (!entry.rawXml) {
    return { ok: false, error: entry.lastError || 'Brak danych EPG.' };
  }
  return { ok: true, xml: entry.rawXml };
}

export function formatEpgShortSummary(schedule: ChannelEpgSchedule | null | undefined): string {
  if (!schedule) return '';
  const parts: string[] = [];
  if (schedule.current) {
    parts.push(`Teraz (${schedule.current.startLabel}–${schedule.current.stopLabel}): ${schedule.current.title}`);
  }
  if (schedule.next) {
    parts.push(`Za chwilę (${schedule.next.startLabel}): ${schedule.next.title}`);
  }
  return parts.join('\n');
}

export function formatEpgFullDescription(schedule: ChannelEpgSchedule | null | undefined): string {
  if (!schedule) return '';
  const lines: string[] = [];
  if (schedule.current) {
    lines.push(`▶ TERAZ (${schedule.current.startLabel}–${schedule.current.stopLabel}): ${schedule.current.title}`);
    if (schedule.current.subtitle) lines.push(schedule.current.subtitle);
    if (schedule.current.description) lines.push(schedule.current.description);
  }
  if (schedule.upcoming.length > 0) {
    lines.push('');
    lines.push('Program TV:');
    for (const item of schedule.upcoming.slice(0, 6)) {
      lines.push(`• ${item.startLabel}–${item.stopLabel}  ${item.title}`);
    }
  }
  return lines.join('\n').trim();
}
