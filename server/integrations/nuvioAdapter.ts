import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { AppConfig } from '../config.ts';
import type { AppDatabase } from '../../src/db/index.ts';
import { integrationSettings } from '../../src/db/schema.ts';
import { validateExternalHttpsUrl } from '../security.ts';

export type NuvioIntegrationMode = 'disabled' | 'supabase_admin' | 'custom_http';
export type IntegrationStatus = 'not_configured' | 'synced' | 'pending_manual' | 'error';

export interface NuvioAccountPayload {
  accountId: string;
  login: string;
  status: 'active' | 'expired' | 'suspended';
  endDate: string;
}

export interface NuvioActionResult {
  executed: boolean;
  integrationStatus: IntegrationStatus;
  message: string;
  httpStatus?: number;
  latencyMs?: number;
}

export interface NuvioHealthResult {
  reachable: boolean;
  message: string;
  httpStatus?: number;
  latencyMs?: number;
}

export interface NuvioAdapterInfo {
  mode: NuvioIntegrationMode | 'misconfigured';
  source: 'env' | 'database' | 'none';
  configured: boolean;
  enabled: boolean;
  baseUrl: string;
  baseUrlHost: string | null;
  hasApiKey: boolean;
  hasWebhookSecret: boolean;
  timeoutMs: number;
  blockOnExpire: boolean;
  unblockOnRenew: boolean;
  rotatePasswordOnExpire: boolean;
  revokeAddonOnExpire: boolean;
  statusLabel: string;
  description: string;
  capabilities: {
    blockAccount: boolean;
    unblockAccount: boolean;
    syncAccount: boolean;
    healthCheck: boolean;
    rotatePassword: boolean;
  };
  requiredEnvVars: Array<{
    name: string;
    configured: boolean;
    purpose: string;
  }>;
  documentationNote: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface ResolvedNuvioConfig {
  mode: NuvioIntegrationMode;
  source: 'env' | 'database' | 'none';
  baseUrl: string;
  apiKey: string;
  webhookSecret: string;
  timeoutMs: number;
  blockOnExpire: boolean;
  unblockOnRenew: boolean;
  rotatePasswordOnExpire: boolean;
  revokeAddonOnExpire: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface NuvioTVAdapter {
  getInfo(): Promise<NuvioAdapterInfo>;
  getEffectiveConfig(): Promise<ResolvedNuvioConfig>;
  blockAccount(payload: { accountId: string; login: string; reason: string }): Promise<NuvioActionResult>;
  unblockAccount(payload: { accountId: string; login: string; reason: string }): Promise<NuvioActionResult>;
  rotatePasswordAndLogout(payload: {
    accountId: string;
    login: string;
    newPassword: string;
    reason: string;
    alsoBlock?: boolean;
  }): Promise<NuvioActionResult>;
  syncAccount(payload: NuvioAccountPayload): Promise<NuvioActionResult>;
  healthCheck(): Promise<NuvioHealthResult>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildRequiredEnvList(envConfig: AppConfig) {
  return [
    {
      name: 'NUVIO_ADAPTER_ENABLED',
      configured: envConfig.nuvio.enabled,
      purpose: 'Wymusza konfigurację adaptera ze zmiennych środowiskowych (true/false).',
    },
    {
      name: 'NUVIO_ADAPTER_MODE',
      configured: Boolean(process.env.NUVIO_ADAPTER_MODE),
      purpose: 'Tryb pracy: supabase_admin (API Nuvio TV) lub custom_http (własny webhook).',
    },
    {
      name: 'NUVIO_API_BASE_URL',
      configured: Boolean(envConfig.nuvio.baseUrl),
      purpose: 'Adres HTTPS serwera (np. https://api.nuvio.tv lub własny endpoint webhooka).',
    },
    {
      name: 'NUVIO_API_KEY',
      configured: Boolean(envConfig.nuvio.apiKey),
      purpose: 'Klucz Service Role (supabase_admin) lub token Bearer/API (custom_http).',
    },
    {
      name: 'NUVIO_WEBHOOK_SECRET',
      configured: Boolean(envConfig.nuvio.webhookSecret),
      purpose: 'Opcjonalny sekret HMAC-SHA256 do podpisywania żądań w trybie custom_http.',
    },
  ];
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function signWebhookBody(secret: string, body: string): string {
  return crypto.createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

function formatFetchError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      return 'Przekroczono limit czasu połączenia z zewnętrznym serwerem.';
    }
    return `Błąd połączenia sieciowego: ${err.message}`;
  }
  return 'Nieznany błąd podczas połączenia z zewnętrznym serwerem.';
}

async function readShortResponseError(response: Response): Promise<string> {
  try {
    const text = await response.text();
    const cleaned = text.trim().slice(0, 180);
    if (!cleaned) return '';
    try {
      const json = JSON.parse(cleaned) as Record<string, unknown>;
      const msg = json.msg || json.message || json.error_description || json.error;
      if (typeof msg === 'string' && msg.trim()) return msg.trim().slice(0, 160);
    } catch {
      // plain text fallback
    }
    return cleaned;
  } catch {
    return '';
  }
}

export class DynamicNuvioAdapter implements NuvioTVAdapter {
  private readonly envConfig: AppConfig;
  private readonly db: AppDatabase;

  constructor(envConfig: AppConfig, db: AppDatabase) {
    this.envConfig = envConfig;
    this.db = db;
  }

  async getEffectiveConfig(): Promise<ResolvedNuvioConfig> {
    if (this.envConfig.nuvio.enabled) {
      return {
        mode: this.envConfig.nuvio.mode,
        source: 'env',
        baseUrl: normalizeBaseUrl(this.envConfig.nuvio.baseUrl),
        apiKey: this.envConfig.nuvio.apiKey,
        webhookSecret: this.envConfig.nuvio.webhookSecret,
        timeoutMs: this.envConfig.nuvio.timeoutMs,
        blockOnExpire: true,
        unblockOnRenew: true,
        rotatePasswordOnExpire: false,
        revokeAddonOnExpire: false,
        updatedAt: null,
        updatedBy: 'zmienne środowiskowe',
      };
    }

    const rows = await this.db
      .select()
      .from(integrationSettings)
      .where(eq(integrationSettings.id, 'nuvio'))
      .limit(1);
    const row = rows[0];

    if (!row || row.mode === 'disabled') {
      return {
        mode: 'disabled',
        source: row ? 'database' : 'none',
        baseUrl: row ? normalizeBaseUrl(row.baseUrl) : '',
        apiKey: row ? row.apiKey : '',
        webhookSecret: row ? row.webhookSecret : '',
        timeoutMs: row ? row.timeoutMs : this.envConfig.nuvio.timeoutMs,
        blockOnExpire: row ? row.blockOnExpire : true,
        unblockOnRenew: row ? row.unblockOnRenew : true,
        rotatePasswordOnExpire: row ? row.rotatePasswordOnExpire : false,
        revokeAddonOnExpire: row ? row.revokeAddonOnExpire : false,
        updatedAt: row ? row.updatedAt : null,
        updatedBy: row ? row.updatedBy : null,
      };
    }

    const mode: NuvioIntegrationMode =
      row.mode === 'supabase_admin' || row.mode === 'custom_http' ? row.mode : 'disabled';

    return {
      mode,
      source: 'database',
      baseUrl: normalizeBaseUrl(row.baseUrl),
      apiKey: row.apiKey,
      webhookSecret: row.webhookSecret,
      timeoutMs: row.timeoutMs,
      blockOnExpire: row.blockOnExpire,
      unblockOnRenew: row.unblockOnRenew,
      rotatePasswordOnExpire: row.rotatePasswordOnExpire,
      revokeAddonOnExpire: row.revokeAddonOnExpire,
      updatedAt: row.updatedAt,
      updatedBy: row.updatedBy,
    };
  }

  async getInfo(): Promise<NuvioAdapterInfo> {
    const cfg = await this.getEffectiveConfig();
    const envVars = buildRequiredEnvList(this.envConfig);

    if (cfg.mode === 'disabled') {
      return {
        mode: 'disabled',
        source: cfg.source,
        configured: false,
        enabled: false,
        baseUrl: cfg.baseUrl,
        baseUrlHost: null,
        hasApiKey: Boolean(cfg.apiKey),
        hasWebhookSecret: Boolean(cfg.webhookSecret),
        timeoutMs: cfg.timeoutMs,
        blockOnExpire: cfg.blockOnExpire,
        unblockOnRenew: cfg.unblockOnRenew,
        rotatePasswordOnExpire: cfg.rotatePasswordOnExpire,
        revokeAddonOnExpire: cfg.revokeAddonOnExpire,
        statusLabel: 'Integracja wyłączona',
        description:
          'Konta wygasłe są oznaczane lokalnie jako wymagające blokady ręcznej. Skonfiguruj tryb Nuvio TV / Supabase Admin API lub własny Webhook HTTP poniżej, aby włączyć automatyczną synchronizację.',
        capabilities: {
          blockAccount: false,
          unblockAccount: false,
          syncAccount: false,
          healthCheck: false,
          rotatePassword: false,
        },
        requiredEnvVars: envVars,
        documentationNote:
          'Oficjalne API Nuvio TV (https://api.nuvio.tv) działa w architekturze zgodnej z Supabase (ścieżki /auth/v1/ i /rest/v1/). Blokowanie cudzych kont wymaga uprawnień administracyjnych (Service Role Key) operatora Nuvio lub własnej instancji self-hosted.',
        updatedAt: cfg.updatedAt,
        updatedBy: cfg.updatedBy,
      };
    }

    const urlCheck = validateExternalHttpsUrl(cfg.baseUrl);
    if (!urlCheck.valid || !urlCheck.url) {
      return {
        mode: 'misconfigured',
        source: cfg.source,
        configured: false,
        enabled: true,
        baseUrl: cfg.baseUrl,
        baseUrlHost: null,
        hasApiKey: Boolean(cfg.apiKey),
        hasWebhookSecret: Boolean(cfg.webhookSecret),
        timeoutMs: cfg.timeoutMs,
        blockOnExpire: cfg.blockOnExpire,
        unblockOnRenew: cfg.unblockOnRenew,
        rotatePasswordOnExpire: cfg.rotatePasswordOnExpire,
        revokeAddonOnExpire: cfg.revokeAddonOnExpire,
        statusLabel: 'Błędny adres URL API',
        description: urlCheck.reason || 'Podaj poprawny publiczny adres HTTPS.',
        capabilities: {
          blockAccount: false,
          unblockAccount: false,
          syncAccount: false,
          healthCheck: false,
          rotatePassword: false,
        },
        requiredEnvVars: envVars,
        documentationNote:
          'Ze względów bezpieczeństwa dozwolone są wyłącznie szyfrowane połączenia HTTPS do adresów publicznych.',
        updatedAt: cfg.updatedAt,
        updatedBy: cfg.updatedBy,
      };
    }

    if (cfg.mode === 'supabase_admin' && !cfg.apiKey) {
      return {
        mode: 'misconfigured',
        source: cfg.source,
        configured: false,
        enabled: true,
        baseUrl: cfg.baseUrl,
        baseUrlHost: urlCheck.url.hostname,
        hasApiKey: false,
        hasWebhookSecret: Boolean(cfg.webhookSecret),
        timeoutMs: cfg.timeoutMs,
        blockOnExpire: cfg.blockOnExpire,
        unblockOnRenew: cfg.unblockOnRenew,
        rotatePasswordOnExpire: cfg.rotatePasswordOnExpire,
        revokeAddonOnExpire: cfg.revokeAddonOnExpire,
        statusLabel: 'Brak klucza Service Role',
        description:
          'Tryb Nuvio TV / Supabase Admin API wymaga zapisania klucza administracyjnego (Service Role Key). Publiczny klucz publishable nie pozwala na blokowanie użytkowników.',
        capabilities: {
          blockAccount: false,
          unblockAccount: false,
          syncAccount: false,
          healthCheck: false,
          rotatePassword: false,
        },
        requiredEnvVars: envVars,
        documentationNote:
          'Operacje wykorzystują standardowe endpointy administracyjne: GET /auth/v1/health oraz GET/PUT /auth/v1/admin/users/{id}.',
        updatedAt: cfg.updatedAt,
        updatedBy: cfg.updatedBy,
      };
    }

    const isSupabase = cfg.mode === 'supabase_admin';
    return {
      mode: cfg.mode,
      source: cfg.source,
      configured: true,
      enabled: true,
      baseUrl: cfg.baseUrl,
      baseUrlHost: urlCheck.url.hostname,
      hasApiKey: Boolean(cfg.apiKey),
      hasWebhookSecret: Boolean(cfg.webhookSecret),
      timeoutMs: cfg.timeoutMs,
      blockOnExpire: cfg.blockOnExpire,
      unblockOnRenew: cfg.unblockOnRenew,
      rotatePasswordOnExpire: cfg.rotatePasswordOnExpire,
      revokeAddonOnExpire: cfg.revokeAddonOnExpire,
      statusLabel: isSupabase ? 'Aktywny: Nuvio TV / Supabase Admin' : 'Aktywny: Webhook HTTP',
      description: isSupabase
        ? `Połączono z ${urlCheck.url.hostname} przy użyciu endpointów /auth/v1/admin/users.`
        : `Zdarzenia blokady, odblokowania i synchronizacji są wysyłane metodą POST na ${urlCheck.url.hostname}.`,
      capabilities: {
        blockAccount: cfg.blockOnExpire,
        unblockAccount: cfg.unblockOnRenew,
        syncAccount: true,
        healthCheck: true,
        rotatePassword: true,
      },
      requiredEnvVars: envVars,
      documentationNote: isSupabase
        ? 'Identyfikator konta (accountId) w panelu musi odpowiadać identyfikatorowi UUID użytkownika w bazie Nuvio / Supabase Auth.'
        : 'Każde żądanie JSON zawiera pola event, accountId, login, status/reason i timestamp. Po ustawieniu sekretu dodawany jest nagłówek HMAC X-Nuvio-Signature-256.',
      updatedAt: cfg.updatedAt,
      updatedBy: cfg.updatedBy,
    };
  }

  async healthCheck(): Promise<NuvioHealthResult> {
    const cfg = await this.getEffectiveConfig();
    if (cfg.mode === 'disabled') {
      return { reachable: false, message: 'Integracja z Nuvio TV jest obecnie wyłączona.' };
    }

    const urlCheck = validateExternalHttpsUrl(cfg.baseUrl);
    if (!urlCheck.valid || !urlCheck.url) {
      return { reachable: false, message: urlCheck.reason || 'Nieprawidłowy adres URL integracji.' };
    }

    const started = Date.now();
    if (cfg.mode === 'supabase_admin') {
      if (!cfg.apiKey) {
        return { reachable: false, message: 'Brak klucza administracyjnego (Service Role Key).' };
      }
      const healthUrl = `${cfg.baseUrl}/auth/v1/health`;
      try {
        const response = await fetch(healthUrl, {
          method: 'GET',
          headers: {
            apikey: cfg.apiKey,
            Authorization: `Bearer ${cfg.apiKey}`,
            Accept: 'application/json',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(cfg.timeoutMs),
        });
        const latencyMs = Date.now() - started;
        if (!response.ok) {
          const detail = await readShortResponseError(response);
          return {
            reachable: false,
            httpStatus: response.status,
            latencyMs,
            message: `Serwer odpowiedział kodem HTTP ${response.status}${detail ? `: ${detail}` : '.'}`,
          };
        }
        return {
          reachable: true,
          httpStatus: response.status,
          latencyMs,
          message: `Połączenie z ${urlCheck.url.hostname} działa poprawnie (${latencyMs} ms). Pamiętaj, że blokowanie kont wymaga klucza Service Role.`,
        };
      } catch (err) {
        return { reachable: false, latencyMs: Date.now() - started, message: formatFetchError(err) };
      }
    }

    const payload = JSON.stringify({
      event: 'ping',
      source: 'nuvio-account-manager-pro',
      timestamp: new Date().toISOString(),
    });
    return this.sendWebhookHealth(cfg, payload, urlCheck.url.hostname, started);
  }

  async blockAccount(payload: { accountId: string; login: string; reason: string }): Promise<NuvioActionResult> {
    const cfg = await this.getEffectiveConfig();
    if (cfg.mode === 'disabled' || !cfg.blockOnExpire) {
      return {
        executed: false,
        integrationStatus: 'pending_manual',
        message:
          'Integracja blokowania nie jest aktywna — konto oznaczono lokalnie i wymaga ręcznej blokady po stronie operatora Nuvio TV.',
      };
    }
    if (cfg.mode === 'supabase_admin') {
      return this.executeSupabaseBan(cfg, payload.accountId, true, '876000h');
    }
    return this.sendWebhookEvent(cfg, {
      event: 'account.block',
      accountId: payload.accountId,
      login: payload.login,
      reason: payload.reason,
      timestamp: new Date().toISOString(),
    });
  }

  async unblockAccount(payload: { accountId: string; login: string; reason: string }): Promise<NuvioActionResult> {
    const cfg = await this.getEffectiveConfig();
    if (cfg.mode === 'disabled' || !cfg.unblockOnRenew) {
      return {
        executed: false,
        integrationStatus: 'not_configured',
        message: 'Zmiana zapisana lokalnie. Automatyczne odblokowanie w Nuvio TV jest wyłączone.',
      };
    }
    if (cfg.mode === 'supabase_admin') {
      return this.executeSupabaseBan(cfg, payload.accountId, false, 'none');
    }
    return this.sendWebhookEvent(cfg, {
      event: 'account.unblock',
      accountId: payload.accountId,
      login: payload.login,
      reason: payload.reason,
      timestamp: new Date().toISOString(),
    });
  }

  async rotatePasswordAndLogout(payload: {
    accountId: string;
    login: string;
    newPassword: string;
    reason: string;
    alsoBlock?: boolean;
  }): Promise<NuvioActionResult> {
    const cfg = await this.getEffectiveConfig();
    if (cfg.mode === 'disabled') {
      return {
        executed: false,
        integrationStatus: 'pending_manual',
        message:
          'Hasło zmieniono lokalnie w panelu. Zdalna zmiana hasła i wylogowanie wymagają aktywnego trybu Supabase Admin lub webhooka.',
      };
    }

    if (cfg.mode === 'supabase_admin') {
      const urlCheck = validateExternalHttpsUrl(cfg.baseUrl);
      if (!urlCheck.valid || !cfg.apiKey) {
        return {
          executed: false,
          integrationStatus: 'error',
          message: urlCheck.reason || 'Brak klucza Service Role do zmiany hasła.',
        };
      }
      if (!UUID_REGEX.test(payload.accountId)) {
        return {
          executed: false,
          integrationStatus: 'pending_manual',
          message:
            'Hasło zmieniono lokalnie. Aby zrotować hasło i wylogować konto w Supabase Admin, ustaw UUID użytkownika jako identyfikator konta.',
        };
      }

      const started = Date.now();
      const targetUrl = `${cfg.baseUrl}/auth/v1/admin/users/${encodeURIComponent(payload.accountId)}`;
      const bodyPayload: Record<string, string> = { password: payload.newPassword };
      if (payload.alsoBlock) bodyPayload.ban_duration = '876000h';

      try {
        const response = await fetch(targetUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            apikey: cfg.apiKey,
            Authorization: `Bearer ${cfg.apiKey}`,
            Accept: 'application/json',
          },
          body: JSON.stringify(bodyPayload),
          redirect: 'error',
          signal: AbortSignal.timeout(cfg.timeoutMs),
        });
        const latencyMs = Date.now() - started;
        if (!response.ok) {
          const detail = await readShortResponseError(response);
          return {
            executed: false,
            integrationStatus: 'error',
            httpStatus: response.status,
            latencyMs,
            message: `Nie udało się zmienić hasła i wylogować konta (HTTP ${response.status})${detail ? `: ${detail}` : '.'}`,
          };
        }
        return {
          executed: true,
          integrationStatus: 'synced',
          httpStatus: response.status,
          latencyMs,
          message: payload.alsoBlock
            ? `Zmieniono hasło, unieważniono sesje i zablokowano konto w Nuvio TV / Supabase Auth (${latencyMs} ms).`
            : `Zmieniono hasło i unieważniono aktywne sesje w Nuvio TV / Supabase Auth (${latencyMs} ms).`,
        };
      } catch (err) {
        return { executed: false, integrationStatus: 'error', latencyMs: Date.now() - started, message: formatFetchError(err) };
      }
    }

    return this.sendWebhookEvent(cfg, {
      event: 'account.expire_reset',
      accountId: payload.accountId,
      login: payload.login,
      newPassword: payload.newPassword,
      revokeSessions: true,
      block: Boolean(payload.alsoBlock),
      reason: payload.reason,
      timestamp: new Date().toISOString(),
    });
  }

  async syncAccount(payload: NuvioAccountPayload): Promise<NuvioActionResult> {
    const cfg = await this.getEffectiveConfig();
    if (cfg.mode === 'disabled') {
      return {
        executed: false,
        integrationStatus: 'not_configured',
        message: 'Integracja z Nuvio TV jest wyłączona — synchronizacja pominięta.',
      };
    }

    if (cfg.mode === 'supabase_admin') {
      const urlCheck = validateExternalHttpsUrl(cfg.baseUrl);
      if (!urlCheck.valid || !cfg.apiKey) {
        return {
          executed: false,
          integrationStatus: 'error',
          message: urlCheck.reason || 'Brak klucza Service Role do synchronizacji z Nuvio TV.',
        };
      }
      if (!UUID_REGEX.test(payload.accountId)) {
        return {
          executed: false,
          integrationStatus: 'pending_manual',
          message: 'W trybie Supabase Admin pole „Identyfikator konta” musi być UUID użytkownika z Nuvio / Supabase Auth.',
        };
      }

      const started = Date.now();
      const targetUrl = `${cfg.baseUrl}/auth/v1/admin/users/${encodeURIComponent(payload.accountId)}`;
      try {
        const response = await fetch(targetUrl, {
          method: 'GET',
          headers: {
            apikey: cfg.apiKey,
            Authorization: `Bearer ${cfg.apiKey}`,
            Accept: 'application/json',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(cfg.timeoutMs),
        });
        const latencyMs = Date.now() - started;
        if (!response.ok) {
          const detail = await readShortResponseError(response);
          return {
            executed: false,
            integrationStatus: 'error',
            httpStatus: response.status,
            latencyMs,
            message: `Nie udało się pobrać użytkownika z API (HTTP ${response.status})${detail ? `: ${detail}` : '.'}`,
          };
        }

        const data = (await response.json()) as { banned_until?: string | null };
        const remotelyBanned = Boolean(data.banned_until && Date.parse(data.banned_until) > Date.now());
        const shouldBeBanned = payload.status !== 'active';
        if (remotelyBanned !== shouldBeBanned) {
          return this.executeSupabaseBan(cfg, payload.accountId, shouldBeBanned, shouldBeBanned ? '876000h' : 'none');
        }
        return {
          executed: true,
          integrationStatus: 'synced',
          httpStatus: response.status,
          latencyMs,
          message: `Stan konta zgodny z Nuvio TV (${shouldBeBanned ? 'zablokowane' : 'aktywne'}, ${latencyMs} ms).`,
        };
      } catch (err) {
        return { executed: false, integrationStatus: 'error', latencyMs: Date.now() - started, message: formatFetchError(err) };
      }
    }

    return this.sendWebhookEvent(cfg, {
      event: 'account.sync',
      accountId: payload.accountId,
      login: payload.login,
      status: payload.status,
      endDate: payload.endDate,
      timestamp: new Date().toISOString(),
    });
  }

  private async executeSupabaseBan(
    cfg: ResolvedNuvioConfig,
    accountId: string,
    block: boolean,
    banDuration: '876000h' | 'none',
  ): Promise<NuvioActionResult> {
    const urlCheck = validateExternalHttpsUrl(cfg.baseUrl);
    if (!urlCheck.valid || !cfg.apiKey) {
      return { executed: false, integrationStatus: 'error', message: urlCheck.reason || 'Brak klucza Service Role.' };
    }
    if (!UUID_REGEX.test(accountId)) {
      return {
        executed: false,
        integrationStatus: 'pending_manual',
        message: 'Aby automatycznie zablokować/odblokować konto przez Supabase Admin API, ustaw poprawny UUID użytkownika jako identyfikator konta.',
      };
    }

    const started = Date.now();
    const targetUrl = `${cfg.baseUrl}/auth/v1/admin/users/${encodeURIComponent(accountId)}`;
    try {
      const response = await fetch(targetUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.apiKey,
          Authorization: `Bearer ${cfg.apiKey}`,
          Accept: 'application/json',
        },
        body: JSON.stringify({ ban_duration: banDuration }),
        redirect: 'error',
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      const latencyMs = Date.now() - started;
      if (!response.ok) {
        const detail = await readShortResponseError(response);
        return {
          executed: false,
          integrationStatus: 'error',
          httpStatus: response.status,
          latencyMs,
          message: `Odmowa lub błąd API Nuvio/Supabase (HTTP ${response.status})${detail ? `: ${detail}` : '.'}`,
        };
      }
      return {
        executed: true,
        integrationStatus: 'synced',
        httpStatus: response.status,
        latencyMs,
        message: block
          ? `Konto zostało zablokowane w Nuvio TV / Supabase Auth (${latencyMs} ms).`
          : `Blokada konta została zdjęta w Nuvio TV / Supabase Auth (${latencyMs} ms).`,
      };
    } catch (err) {
      return { executed: false, integrationStatus: 'error', latencyMs: Date.now() - started, message: formatFetchError(err) };
    }
  }

  private async sendWebhookHealth(
    cfg: ResolvedNuvioConfig,
    body: string,
    hostname: string,
    started: number,
  ): Promise<NuvioHealthResult> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Nuvio-Event': 'ping',
    };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    if (cfg.webhookSecret) headers['X-Nuvio-Signature-256'] = `sha256=${signWebhookBody(cfg.webhookSecret, body)}`;

    try {
      const response = await fetch(cfg.baseUrl, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      const latencyMs = Date.now() - started;
      if (!response.ok) {
        const detail = await readShortResponseError(response);
        return {
          reachable: false,
          httpStatus: response.status,
          latencyMs,
          message: `Webhook odpowiedział kodem HTTP ${response.status}${detail ? `: ${detail}` : '.'}`,
        };
      }
      return {
        reachable: true,
        httpStatus: response.status,
        latencyMs,
        message: `Webhook ${hostname} potwierdził odbiór testowego zdarzenia ping (HTTP ${response.status}, ${latencyMs} ms).`,
      };
    } catch (err) {
      return { reachable: false, latencyMs: Date.now() - started, message: formatFetchError(err) };
    }
  }

  private async sendWebhookEvent(
    cfg: ResolvedNuvioConfig,
    eventPayload: Record<string, unknown>,
  ): Promise<NuvioActionResult> {
    const urlCheck = validateExternalHttpsUrl(cfg.baseUrl);
    if (!urlCheck.valid) {
      return { executed: false, integrationStatus: 'error', message: urlCheck.reason || 'Nieprawidłowy adres URL webhooka.' };
    }

    const body = JSON.stringify(eventPayload);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Nuvio-Event': String(eventPayload.event || 'account.event'),
    };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    if (cfg.webhookSecret) headers['X-Nuvio-Signature-256'] = `sha256=${signWebhookBody(cfg.webhookSecret, body)}`;

    const started = Date.now();
    try {
      const response = await fetch(cfg.baseUrl, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      const latencyMs = Date.now() - started;
      if (!response.ok) {
        const detail = await readShortResponseError(response);
        return {
          executed: false,
          integrationStatus: 'error',
          httpStatus: response.status,
          latencyMs,
          message: `Webhook odrzucił zdarzenie (HTTP ${response.status})${detail ? `: ${detail}` : '.'}`,
        };
      }
      return {
        executed: true,
        integrationStatus: 'synced',
        httpStatus: response.status,
        latencyMs,
        message: `Zdarzenie wysłano do webhooka (HTTP ${response.status}, ${latencyMs} ms).`,
      };
    } catch (err) {
      return { executed: false, integrationStatus: 'error', latencyMs: Date.now() - started, message: formatFetchError(err) };
    }
  }
}

export function createNuvioAdapter(config: AppConfig, db: AppDatabase): NuvioTVAdapter {
  return new DynamicNuvioAdapter(config, db);
}
