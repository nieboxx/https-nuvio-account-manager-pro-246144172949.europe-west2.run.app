import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import { appSettings } from '../../src/db/schema.ts';
import { validateExternalMediaUrl } from '../security.ts';

export const WEBDAV_SETTINGS_ID = 'webdav_servers';
const MAX_XML_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const LIST_CACHE_TTL_MS = 2 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;

const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mkv',
  '.avi',
  '.mov',
  '.webm',
  '.m4v',
  '.ts',
  '.m2ts',
  '.wmv',
  '.flv',
]);

export interface StoredWebdavServer {
  id: string;
  name: string;
  baseUrl: string;
  username: string;
  passwordEnc: string;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PublicWebdavServer {
  id: string;
  name: string;
  baseUrl: string;
  host: string;
  username: string;
  hasPassword: boolean;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WebdavEntry {
  name: string;
  path: string; // path relative to server baseUrl (starts with '/')
  isDir: boolean;
  size: number;
  lastModified: string;
  contentType: string;
}

const fallbackRandomKey = crypto.randomBytes(32);

function getEncryptionKey(): Buffer {
  const seed =
    process.env.WEBDAV_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    process.env.ADMIN_PASSWORD?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    '';
  if (!seed) return fallbackRandomKey;
  return crypto.createHash('sha256').update(`nuvio-webdav:${seed}`).digest();
}

export function encryptWebdavPassword(plain: string): string {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptWebdavPassword(encoded: string): string {
  if (!encoded) return '';
  if (!encoded.startsWith('v1:')) return '';
  const parts = encoded.split(':');
  if (parts.length !== 4) return '';
  try {
    const iv = Buffer.from(parts[1]!, 'base64url');
    const tag = Buffer.from(parts[2]!, 'base64url');
    const data = Buffer.from(parts[3]!, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function normalizeWebdavBaseUrl(raw: string): { valid: boolean; baseUrl?: string; reason?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Podaj adres serwera WebDAV (np. https://dav.example.com/filmy/).' };
  }
  const check = validateExternalMediaUrl(trimmed);
  if (!check.valid || !check.url) {
    return { valid: false, reason: check.reason || 'Nieprawidłowy adres URL serwera WebDAV.' };
  }
  const url = check.url;
  url.hash = '';
  url.search = '';
  url.username = '';
  url.password = '';
  const normalized = `${url.origin}${url.pathname.replace(/\/+$/, '')}/`;
  return { valid: true, baseUrl: normalized };
}

export function toPublicWebdavServer(server: StoredWebdavServer): PublicWebdavServer {
  let host = '';
  try {
    host = new URL(server.baseUrl).host;
  } catch {
    host = '';
  }
  return {
    id: server.id,
    name: server.name,
    baseUrl: server.baseUrl,
    host,
    username: server.username,
    hasPassword: Boolean(server.passwordEnc),
    isEnabled: server.isEnabled,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  };
}

export async function loadWebdavServers(db: AppDatabase): Promise<StoredWebdavServer[]> {
  const rows = await db
    .select({ addonPublicUrl: appSettings.addonPublicUrl })
    .from(appSettings)
    .where(eq(appSettings.id, WEBDAV_SETTINGS_ID))
    .limit(1);
  const raw = rows[0]?.addonPublicUrl;
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredWebdavServer =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as StoredWebdavServer).id === 'string' &&
        typeof (item as StoredWebdavServer).name === 'string' &&
        typeof (item as StoredWebdavServer).baseUrl === 'string',
    );
  } catch {
    return [];
  }
}

export async function saveWebdavServers(
  db: AppDatabase,
  servers: StoredWebdavServer[],
  updatedBy: string,
): Promise<void> {
  const nowIso = new Date().toISOString();
  const json = JSON.stringify(servers);
  await db
    .insert(appSettings)
    .values({
      id: WEBDAV_SETTINGS_ID,
      addonPublicUrl: json,
      updatedBy,
      updatedAt: nowIso,
    })
    .onConflictDoUpdate({
      target: appSettings.id,
      set: {
        addonPublicUrl: json,
        updatedBy,
        updatedAt: nowIso,
      },
    });
  listCache.clear();
}

function buildAuthHeader(username: string, password: string): string | null {
  if (!username && !password) return null;
  const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  return `Basic ${token}`;
}

export function resolveSafeWebdavTarget(baseUrl: string, relativePath: string): { valid: boolean; url?: string; relPath?: string } {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return { valid: false };
  }
  const cleanBasePath = base.pathname.replace(/\/+$/, '') || '';
  let decoded = '/';
  try {
    decoded = decodeURIComponent(relativePath || '/').replaceAll('\\', '/');
  } catch {
    return { valid: false };
  }
  // Reject traversal or null bytes
  if (decoded.includes('\0') || decoded.split('/').some((seg) => seg === '..')) {
    return { valid: false };
  }
  const cleanRel = decoded.startsWith('/') ? decoded : `/${decoded}`;
  const encodedRel = cleanRel
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
    .replace(/\/+/g, '/');

  const candidate = new URL(`${base.origin}${cleanBasePath}${encodedRel}`);
  if (candidate.origin !== base.origin) {
    return { valid: false };
  }
  if (cleanBasePath && !candidate.pathname.startsWith(`${cleanBasePath}/`) && candidate.pathname !== cleanBasePath) {
    return { valid: false };
  }
  const check = validateExternalMediaUrl(candidate.toString());
  if (!check.valid || !check.url) return { valid: false };
  return { valid: true, url: check.url.toString(), relPath: cleanRel };
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#([0-9]+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function extractTagText(block: string, localName: string): string {
  const regex = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${localName}>`, 'i');
  const match = regex.exec(block);
  if (!match) return '';
  return decodeXmlEntities(match[1]!.replace(/<[^>]+>/g, '').trim());
}

export function isVideoFilename(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot === -1) return false;
  return VIDEO_EXTENSIONS.has(name.slice(dot).toLowerCase());
}

export function guessVideoContentType(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.avi')) return 'video/x-msvideo';
  if (lower.endsWith('.ts') || lower.endsWith('.m2ts')) return 'video/mp2t';
  if (lower.endsWith('.wmv')) return 'video/x-ms-wmv';
  if (lower.endsWith('.flv')) return 'video/x-flv';
  return 'application/octet-stream';
}

export function parseWebdavPropfindXml(xml: string, serverBaseUrl: string, requestedRelPath: string): WebdavEntry[] {
  const base = new URL(serverBaseUrl);
  const basePathDecoded = decodeURIComponent(base.pathname).replace(/\/+$/, '') || '';
  const reqPathNorm = decodeURIComponent(requestedRelPath || '/').replace(/\/+$/, '') || '/';

  const responseRegex = /<(?:[a-zA-Z0-9_-]+:)?response(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?response>/gi;
  const entries: WebdavEntry[] = [];
  let match: RegExpExecArray | null;

  while ((match = responseRegex.exec(xml)) !== null) {
    const block = match[1]!;
    const rawHref = extractTagText(block, 'href');
    if (!rawHref) continue;

    let hrefPathname: string;
    try {
      const parsedHref = new URL(rawHref, base.origin);
      hrefPathname = decodeURIComponent(parsedHref.pathname);
    } catch {
      continue;
    }

    // Derive path relative to server baseUrl
    let relPath = hrefPathname;
    if (basePathDecoded && relPath.startsWith(basePathDecoded)) {
      relPath = relPath.slice(basePathDecoded.length);
    }
    if (!relPath.startsWith('/')) relPath = `/${relPath}`;
    const relNoTrail = relPath.replace(/\/+$/, '') || '/';

    // Skip the requested directory itself
    if (relNoTrail === reqPathNorm) continue;

    const isDir =
      /<(?:[a-zA-Z0-9_-]+:)?collection(?:\s*\/|\s[^>]*)?>/i.test(block) ||
      (hrefPathname.endsWith('/') && !isVideoFilename(relNoTrail));

    const segments = relNoTrail.split('/').filter(Boolean);
    const fallbackName = segments[segments.length - 1] || '';
    const displayName = extractTagText(block, 'displayname') || fallbackName;
    if (!displayName) continue;

    // Only keep folders and playable videos
    if (!isDir && !isVideoFilename(fallbackName) && !isVideoFilename(displayName)) continue;

    const rawSize = extractTagText(block, 'getcontentlength');
    const size = Number.parseInt(rawSize || '0', 10);
    const lastModified = extractTagText(block, 'getlastmodified');
    const contentType = extractTagText(block, 'getcontenttype') || (isDir ? '' : guessVideoContentType(fallbackName));

    entries.push({
      name: displayName.slice(0, 180),
      path: isDir ? `${relNoTrail}/` : relNoTrail,
      isDir,
      size: Number.isFinite(size) && size > 0 ? size : 0,
      lastModified,
      contentType,
    });
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'pl');
  });

  return entries;
}

const listCache = new Map<string, { expiresAt: number; entries: WebdavEntry[] }>();

export function clearWebdavCache(serverId?: string): void {
  if (!serverId) {
    listCache.clear();
    return;
  }
  const prefix = `${serverId}:`;
  for (const key of listCache.keys()) {
    if (key.startsWith(prefix)) listCache.delete(key);
  }
}

export async function listWebdavDirectory(
  server: StoredWebdavServer,
  relativePath = '/',
  timeoutMs = 12_000,
  skipCache = false,
): Promise<{ ok: boolean; entries?: WebdavEntry[]; error?: string; latencyMs: number }> {
  const started = Date.now();
  const safeTarget = resolveSafeWebdavTarget(server.baseUrl, relativePath);
  if (!safeTarget.valid || !safeTarget.url || !safeTarget.relPath) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: 'Nieprawidłowa ścieżka lub adres serwera WebDAV.',
    };
  }

  const cacheKey = `${server.id}:${safeTarget.relPath}`;
  if (!skipCache) {
    const cached = listCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ok: true, entries: cached.entries, latencyMs: 0 };
    }
  }

  const password = decryptWebdavPassword(server.passwordEnc);
  const authHeader = buildAuthHeader(server.username, password);
  const initialOrigin = new URL(safeTarget.url).origin;
  const baseHeaders: Record<string, string> = {
    Depth: '1',
    Accept: 'application/xml, text/xml, */*',
    'Content-Type': 'application/xml; charset=utf-8',
    'User-Agent': 'Nuvio-WebDAV/1.0',
  };

  const propfindBody =
    '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:displayname/><d:getcontentlength/><d:getlastmodified/><d:getcontenttype/></d:prop></d:propfind>';

  let currentUrl = safeTarget.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = validateExternalMediaUrl(currentUrl);
    if (!check.valid || !check.url) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: check.reason || 'Zablokowany adres serwera WebDAV.',
      };
    }

    const hopHeaders: Record<string, string> = { ...baseHeaders };
    // Never forward Basic Auth credentials to a different origin on redirect
    if (authHeader && check.url.origin === initialOrigin) {
      hopHeaders.Authorization = authHeader;
    }

    let response: Response;
    try {
      response = await fetch(check.url.toString(), {
        method: 'PROPFIND',
        headers: hopHeaders,
        body: propfindBody,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        return {
          ok: false,
          latencyMs: Date.now() - started,
          error: 'Przekroczono limit czasu połączenia z serwerem WebDAV.',
        };
      }
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: 'Nie udało się połączyć z serwerem WebDAV.',
      };
    }

    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get('location');
      if (!loc || hop === MAX_REDIRECTS) {
        return { ok: false, latencyMs: Date.now() - started, error: 'Zbyt wiele przekierowań z serwera WebDAV.' };
      }
      try {
        currentUrl = new URL(loc, check.url).toString();
      } catch {
        return { ok: false, latencyMs: Date.now() - started, error: 'Nieprawidłowe przekierowanie z serwera WebDAV.' };
      }
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: 'Błąd autoryzacji WebDAV (sprawdź login i hasło).',
      };
    }
    if (response.status === 404) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: 'Nie znaleziono wskazanego katalogu na serwerze WebDAV (404).',
      };
    }
    if (response.status !== 207 && !response.ok) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: `Serwer WebDAV odpowiedział kodem HTTP ${response.status}.`,
      };
    }

    const reader = response.body?.getReader();
    if (!reader) {
      return { ok: true, entries: [], latencyMs: Date.now() - started };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_XML_BYTES) {
          await reader.cancel();
          return {
            ok: false,
            latencyMs: Date.now() - started,
            error: 'Odpowiedź katalogu WebDAV przekracza limit 4 MB.',
          };
        }
        chunks.push(value);
      }
    }

    const xml = Buffer.concat(chunks).toString('utf8');
    const entries = parseWebdavPropfindXml(xml, server.baseUrl, safeTarget.relPath);
    if (listCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = listCache.keys().next().value;
      if (oldest !== undefined) listCache.delete(oldest);
    }
    listCache.set(cacheKey, { expiresAt: Date.now() + LIST_CACHE_TTL_MS, entries });
    return { ok: true, entries, latencyMs: Date.now() - started };
  }

  return { ok: false, latencyMs: Date.now() - started, error: 'Nie udało się odczytać katalogu WebDAV.' };
}

export async function listWebdavVideosRecursive(
  server: StoredWebdavServer,
  maxDepth = 2,
  maxVideos = 200,
): Promise<{ ok: boolean; videos: WebdavEntry[]; error?: string }> {
  const rootRes = await listWebdavDirectory(server, '/');
  if (!rootRes.ok || !rootRes.entries) {
    return { ok: false, videos: [], error: rootRes.error };
  }

  const videos: WebdavEntry[] = [];
  const queue: Array<{ path: string; depth: number }> = [];

  for (const entry of rootRes.entries) {
    if (entry.isDir) {
      if (maxDepth > 0) queue.push({ path: entry.path, depth: 1 });
    } else if (videos.length < maxVideos) {
      videos.push(entry);
    }
  }

  let visitedDirs = 0;
  const MAX_DIRS = 12;
  while (queue.length > 0 && videos.length < maxVideos && visitedDirs < MAX_DIRS) {
    const next = queue.shift()!;
    visitedDirs++;
    const subRes = await listWebdavDirectory(server, next.path);
    if (!subRes.ok || !subRes.entries) continue;
    for (const entry of subRes.entries) {
      if (entry.isDir) {
        if (next.depth < maxDepth) queue.push({ path: entry.path, depth: next.depth + 1 });
      } else if (videos.length < maxVideos) {
        videos.push(entry);
      }
    }
  }

  return { ok: true, videos };
}

/**
 * Opens an authenticated Range-capable stream response from WebDAV while keeping credentials strictly server-side.
 */
export async function fetchWebdavStreamResponse(
  server: StoredWebdavServer,
  relativePath: string,
  rangeHeader?: string,
): Promise<{ ok: boolean; response?: Response; status?: number; error?: string; filename?: string }> {
  const safeTarget = resolveSafeWebdavTarget(server.baseUrl, relativePath);
  if (!safeTarget.valid || !safeTarget.url || !safeTarget.relPath) {
    return { ok: false, status: 400, error: 'Nieprawidłowa ścieżka pliku WebDAV.' };
  }
  const filename = safeTarget.relPath.split('/').pop() || 'video.mp4';
  if (!isVideoFilename(filename)) {
    return { ok: false, status: 400, error: 'Dozwolone są wyłącznie pliki wideo.' };
  }

  const password = decryptWebdavPassword(server.passwordEnc);
  const authHeader = buildAuthHeader(server.username, password);
  const initialOrigin = new URL(safeTarget.url).origin;
  const baseHeaders: Record<string, string> = {
    'User-Agent': 'Nuvio-WebDAV/1.0',
  };
  if (rangeHeader && /^bytes=/i.test(rangeHeader.trim())) {
    baseHeaders.Range = rangeHeader.trim();
  }

  let currentUrl = safeTarget.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = validateExternalMediaUrl(currentUrl);
    if (!check.valid || !check.url) {
      return { ok: false, status: 403, error: 'Zablokowany adres przekierowania.' };
    }
    const hopHeaders: Record<string, string> = { ...baseHeaders };
    // Never forward Basic Auth credentials to a different origin on redirect
    if (authHeader && check.url.origin === initialOrigin) {
      hopHeaders.Authorization = authHeader;
    }
    try {
      const response = await fetch(check.url.toString(), {
        method: 'GET',
        headers: hopHeaders,
        redirect: 'manual',
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get('location');
        if (!loc || hop === MAX_REDIRECTS) {
          return { ok: false, status: 502, error: 'Zbyt wiele przekierowań z serwera WebDAV.' };
        }
        currentUrl = new URL(loc, check.url).toString();
        continue;
      }
      if (!response.ok && response.status !== 206) {
        return { ok: false, status: response.status, error: `WebDAV zwrócił HTTP ${response.status}.` };
      }
      return { ok: true, response, status: response.status, filename };
    } catch {
      return { ok: false, status: 502, error: 'Nie udało się otworzyć strumienia WebDAV.' };
    }
  }
  return { ok: false, status: 502, error: 'Nie udało się otworzyć strumienia WebDAV.' };
}

export function encodeWebdavPathId(serverId: string, relativePath: string): string {
  const b64 = Buffer.from(relativePath, 'utf8').toString('base64url');
  return `nwd:${serverId}:${b64}`;
}

export function decodeWebdavPathId(rawId: string): { serverId: string; relativePath: string } | null {
  if (!rawId.startsWith('nwd:')) return null;
  const first = rawId.indexOf(':');
  const second = rawId.indexOf(':', first + 1);
  if (second <= first) return null;
  const serverId = rawId.slice(first + 1, second);
  const encoded = rawId.slice(second + 1);
  if (!serverId || !encoded) return null;
  try {
    const relativePath = Buffer.from(encoded, 'base64url').toString('utf8');
    if (!relativePath.startsWith('/')) return null;
    return { serverId, relativePath };
  } catch {
    return null;
  }
}

export function formatBytesPl(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
