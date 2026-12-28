import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AccountRow, AddonTokenRow } from '../db.ts';
import type { NuvioTVAdapter } from '../integrations/nuvioAdapter.ts';
import { SlidingWindowRateLimiter, hashApiKey } from '../security.ts';
import { processExpiredAccounts } from '../services/expirationService.ts';
import { getBannerPng, getLogoPng, getPosterPng } from './addonPng.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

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
  if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1') return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return true;
  return false;
}

export function buildAddonBaseUrl(req: Request, overrideBaseUrl?: string | null): string {
  const normalizedOverride = normalizePublicBaseUrl(overrideBaseUrl);
  if (normalizedOverride) return normalizedOverride;

  const envPublic = normalizePublicBaseUrl(process.env.ADDON_PUBLIC_URL);
  if (envPublic) return envPublic;

  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = typeof protoHeader === 'string' && protoHeader.split(',')[0]?.trim()
    ? protoHeader.split(',')[0]!.trim()
    : req.protocol;
  const host = req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function formatRemainingPl(endDateIso: string, status: AccountRow['status']): string {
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

function formatRemainingShortPl(endDateIso: string, status: AccountRow['status']): string {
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

function statusTitlePl(account: AccountRow): string {
  if (account.status === 'suspended') return 'ZABLOKOWANE';
  const diffMs = Date.parse(account.end_date) - Date.now();
  if (account.status === 'expired' || diffMs <= 0) return 'WYGASŁE';
  if (diffMs <= 7 * DAY_MS) return 'KOŃCZY SIĘ';
  return 'AKTYWNE';
}

export function buildAccountManifest(account: AccountRow, baseUrl: string, tokenPrefix: string) {
  const statusLabel = statusTitlePl(account);
  const remaining = formatRemainingPl(account.end_date, account.status);
  const shortRemaining = formatRemainingShortPl(account.end_date, account.status);
  const safeIdSuffix = tokenPrefix.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'user';

  return {
    id: `pro.nuvio.manager.${safeIdSuffix}`,
    version: '1.0.0',
    name: `Nuvio (${shortRemaining})`,
    description: `Konto: ${account.login} · ID: ${account.account_id} · Status: ${statusLabel} · Pozostało: ${remaining} · Koniec: ${formatDatePl(account.end_date)}`,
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
          account.status === 'active' && Date.parse(account.end_date) > Date.now()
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

export function buildStatusCardMeta(account: AccountRow, baseUrl: string) {
  const statusLabel = statusTitlePl(account);
  const remaining = formatRemainingPl(account.end_date, account.status);
  const shortRemaining = formatRemainingShortPl(account.end_date, account.status);
  const endText = formatDatePl(account.end_date);
  const startText = formatDatePl(account.start_date);
  const metaId = `nmp:status:${account.id}`;

  const diffMs = Date.parse(account.end_date) - Date.now();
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
      `Identyfikator konta: ${account.account_id}`,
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
    releaseInfo: `${account.account_id}`,
    genres: [statusLabel, 'Nuvio Manager PRO'],
    behaviorHints: {
      defaultVideoId: metaId,
    },
  };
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
  db: DatabaseSync;
  nuvioAdapter: NuvioTVAdapter;
}

type AddonRequest = Request & { addonAccount?: AccountRow; addonToken?: AddonTokenRow };

export function createAddonRouter({ db, nuvioAdapter }: AddonRouterDeps) {
  const router = express.Router();
  const limiter = new SlidingWindowRateLimiter(60, 60 * 1000);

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
  router.get('/', (req, res) => {
    const baseUrl = buildAddonBaseUrl(req);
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
  });

  router.get('/configure', (_req, res) => {
    res.redirect(302, '/addon');
  });

  // Public configurable root manifest (no account data exposed)
  router.get('/manifest.json', (req, res) => {
    const baseUrl = buildAddonBaseUrl(req);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({
      id: 'pro.nuvio.manager.hub',
      version: '1.0.0',
      name: 'Nuvio Account Manager PRO',
      description: 'Aby zobaczyć status swojego abonamentu, wygeneruj osobisty link /addon/<TOKEN>/manifest.json w panelu administratora.',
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
  });

  router.get('/info', (req, res) => {
    const baseUrl = buildAddonBaseUrl(req);
    res.json({
      protocol: 'stremio-nuvio-addon-v3',
      status: 'ok',
      description: 'Personalizowany dodatek Nuvio Account Manager PRO wyświetlający status abonamentu w aplikacji Nuvio.',
      installFormat: `${baseUrl}/addon/<TOKEN_KONTA>/manifest.json`,
      howToInstall: [
        'Wygeneruj osobisty link dodatku dla konta w panelu administratora (zakładka Dodatek Nuvio).',
        'Skopiuj adres zakończony na /manifest.json.',
        'W aplikacji Nuvio otwórz Ustawienia -> Dodatki (Addons) -> Dodaj dodatek i wklej link.',
      ],
    });
  });

  async function resolveAddonToken(req: AddonRequest, res: Response, next: NextFunction) {
    try {
      const rawToken = String(req.params.token || '').trim();
      if (!rawToken.startsWith('nad_') || rawToken.length < 24 || rawToken.length > 96) {
        res.status(404).json({ error: 'Nieprawidłowy lub nieaktywny link dodatku.' });
        return;
      }

      const ip = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() || req.socket.remoteAddress || 'unknown';
      const rateKey = `${ip}:${rawToken.slice(0, 12)}`;
      const check = limiter.check(rateKey);
      if (!check.allowed) {
        res.setHeader('Retry-After', String(check.retryAfterSec));
        res.status(429).json({ error: 'Zbyt wiele żądań do dodatku.' });
        return;
      }
      limiter.recordFailure(rateKey);

      const tokenHash = hashApiKey(rawToken);
      const tokenRow = db
        .prepare('SELECT * FROM addon_tokens WHERE token_hash = ? LIMIT 1')
        .get(tokenHash) as unknown as AddonTokenRow | undefined;

      if (!tokenRow || tokenRow.is_active !== 1 || tokenRow.revoked_at) {
        res.status(404).json({ error: 'Link dodatku został unieważniony lub nie istnieje.' });
        return;
      }

      await processExpiredAccounts(db, nuvioAdapter, 'addon-sync');

      const account = db
        .prepare('SELECT * FROM accounts WHERE id = ? LIMIT 1')
        .get(tokenRow.account_ref_id) as unknown as AccountRow | undefined;

      if (!account) {
        res.status(404).json({ error: 'Powiązane konto nie istnieje.' });
        return;
      }

      db.prepare(`
        UPDATE addon_tokens
        SET last_accessed_at = ?, access_count = access_count + 1
        WHERE id = ?
      `).run(new Date().toISOString(), tokenRow.id);

      req.addonToken = tokenRow;
      req.addonAccount = account;
      next();
    } catch (err) {
      next(err);
    }
  }

  // Installable Stremio/Nuvio manifest.json
  router.get('/:token/manifest.json', resolveAddonToken, (req: AddonRequest, res) => {
    const baseUrl = buildAddonBaseUrl(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildAccountManifest(req.addonAccount!, baseUrl, req.addonToken!.token_prefix));
  });

  // Live catalog endpoint showing user's subscription card (supports optional Stremio/Nuvio extras like /skip=0.json)
  function handleCatalog(req: AddonRequest, res: Response) {
    const baseUrl = buildAddonBaseUrl(req);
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
  }

  router.get('/:token/catalog/:type/:id.json', resolveAddonToken, handleCatalog);
  router.get('/:token/catalog/:type/:id/:extra.json', resolveAddonToken, handleCatalog);

  // Detailed meta endpoint
  router.get('/:token/meta/:type/:id.json', resolveAddonToken, (req: AddonRequest, res) => {
    const baseUrl = buildAddonBaseUrl(req);
    const meta = buildStatusCardMeta(req.addonAccount!, baseUrl);
    res.setHeader('Cache-Control', 'no-store');
    if (req.params.type !== 'movie' || req.params.id !== meta.id) {
      res.status(404).json({ meta: null });
      return;
    }
    res.json({ meta });
  });

  return router;
}
