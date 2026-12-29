import { validateExternalMediaUrl } from '../security.ts';

export interface ParsedIptvChannel {
  name: string;
  groupTitle: string;
  logoUrl: string;
  tvgId: string;
  streamUrl: string;
  sortOrder: number;
}

const MAX_M3U_BYTES = 10 * 1024 * 1024;
const MAX_CHANNELS_PER_PLAYLIST = 5000;
const MAX_REDIRECTS = 3;

function parseExtinfAttributes(header: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(header)) !== null) {
    const key = match[1]!.toLowerCase();
    const val = (match[2] ?? match[3] ?? match[4] ?? '').trim();
    if (val) {
      attrs[key] = val;
    }
  }
  return attrs;
}

function extractExtinfTitle(extinfLine: string): string {
  // Find the last comma that is NOT inside quotes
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

export function sanitizeLogoUrl(raw: string | undefined): string {
  if (!raw) return '';
  const check = validateExternalMediaUrl(raw);
  return check.valid ? check.url!.toString() : '';
}

export function parseM3uPlaylist(rawContent: string): ParsedIptvChannel[] {
  const lines = rawContent.replace(/^\uFEFF/, '').split(/\r?\n/);
  const channels: ParsedIptvChannel[] = [];

  let pendingMeta: {
    name: string;
    groupTitle: string;
    logoUrl: string;
    tvgId: string;
  } | null = null;
  let pendingGroupFallback = '';

  for (const rawLine of lines) {
    if (channels.length >= MAX_CHANNELS_PER_PLAYLIST) break;
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF')) {
      const attrs = parseExtinfAttributes(line);
      const commaTitle = extractExtinfTitle(line);
      const name = (commaTitle || attrs['tvg-name'] || 'Kanał IPTV').slice(0, 120);
      const groupTitle = (attrs['group-title'] || pendingGroupFallback || 'Ogólne').slice(0, 80);
      const logoUrl = sanitizeLogoUrl(attrs['tvg-logo']);
      const tvgId = (attrs['tvg-id'] || '').slice(0, 120);
      pendingMeta = { name, groupTitle, logoUrl, tvgId };
      continue;
    }

    if (line.startsWith('#EXTGRP:')) {
      const grp = line.slice('#EXTGRP:'.length).trim().slice(0, 80);
      if (grp) {
        if (pendingMeta) {
          pendingMeta.groupTitle = grp;
        } else {
          pendingGroupFallback = grp;
        }
      }
      continue;
    }

    if (line.startsWith('#')) {
      continue;
    }

    // Stream URL line
    const urlCheck = validateExternalMediaUrl(line);
    if (!urlCheck.valid || !urlCheck.url) {
      pendingMeta = null;
      pendingGroupFallback = '';
      continue;
    }

    const fallbackName = (() => {
      try {
        const seg = urlCheck.url!.pathname.split('/').filter(Boolean).pop() || urlCheck.url!.hostname;
        return decodeURIComponent(seg).replace(/\.(m3u8|ts|mp4)$/i, '').slice(0, 120) || 'Kanał IPTV';
      } catch {
        return 'Kanał IPTV';
      }
    })();

    channels.push({
      name: pendingMeta?.name || fallbackName,
      groupTitle: pendingMeta?.groupTitle || pendingGroupFallback || 'Ogólne',
      logoUrl: pendingMeta?.logoUrl || '',
      tvgId: pendingMeta?.tvgId || '',
      streamUrl: urlCheck.url.toString(),
      sortOrder: channels.length,
    });

    pendingMeta = null;
    pendingGroupFallback = '';
  }

  return channels;
}

export async function fetchM3uContent(
  initialUrl: string,
  timeoutMs = 15_000,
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
        error: check.reason || 'Nieprawidłowy adres playlisty M3U.',
      };
    }

    let response: Response;
    try {
      response = await fetch(check.url.toString(), {
        method: 'GET',
        headers: {
          Accept: 'audio/x-mpegurl, application/vnd.apple.mpegurl, text/plain, */*',
          'User-Agent': 'Nuvio-IPTV-Manager/1.0',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          error: 'Przekroczono limit czasu pobierania playlisty M3U.',
        };
      }
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: 'Nie udało się pobrać playlisty M3U z podanego adresu.',
      };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || hop === MAX_REDIRECTS) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          error: 'Zbyt wiele przekierowań podczas pobierania playlisty M3U.',
        };
      }
      try {
        currentUrl = new URL(location, check.url).toString();
      } catch {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          error: 'Nieprawidłowe przekierowanie z serwera playlisty.',
        };
      }
      continue;
    }

    if (!response.ok) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: `Serwer playlisty odpowiedział kodem HTTP ${response.status}.`,
      };
    }

    const contentLength = Number.parseInt(response.headers.get('content-length') || '0', 10);
    if (Number.isFinite(contentLength) && contentLength > MAX_M3U_BYTES) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: 'Playlista M3U przekracza maksymalny rozmiar 10 MB.',
      };
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: 'Serwer zwrócił pustą odpowiedź.',
      };
    }

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_M3U_BYTES) {
          await reader.cancel();
          return {
            ok: false,
            latencyMs: Date.now() - started,
            error: 'Playlista M3U przekracza maksymalny rozmiar 10 MB.',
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

  return {
    ok: false,
    latencyMs: Date.now() - started,
    error: 'Nie udało się pobrać playlisty M3U.',
  };
}

function escapeM3uAttr(value: string): string {
  return value.replaceAll('"', "'").replaceAll('\r', ' ').replaceAll('\n', ' ').trim();
}

export function buildM3uExport(
  channels: Array<{ name: string; groupTitle: string; logoUrl: string; tvgId: string; streamUrl: string }>,
  epgUrl?: string | null,
): string {
  const header = epgUrl ? `#EXTM3U x-tvg-url="${escapeM3uAttr(epgUrl)}"` : '#EXTM3U';
  const lines = [header];
  for (const ch of channels) {
    const attrs: string[] = [];
    if (ch.tvgId) attrs.push(`tvg-id="${escapeM3uAttr(ch.tvgId)}"`);
    attrs.push(`tvg-name="${escapeM3uAttr(ch.name)}"`);
    if (ch.logoUrl) attrs.push(`tvg-logo="${escapeM3uAttr(ch.logoUrl)}"`);
    attrs.push(`group-title="${escapeM3uAttr(ch.groupTitle || 'Ogólne')}"`);
    const safeName = ch.name.replaceAll('\r', ' ').replaceAll('\n', ' ').trim();
    lines.push(`#EXTINF:-1 ${attrs.join(' ')},${safeName}`);
    lines.push(ch.streamUrl);
  }
  return `${lines.join('\n')}\n`;
}
