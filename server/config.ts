import path from 'node:path';

export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  host: string;
  databasePath: string;
  sessionTtlHours: number;
  expirationCheckIntervalMs: number;
  adminUsernameEnv: string;
  adminPasswordEnv: string;
  allowedOrigins: string[];
  nuvio: {
    enabled: boolean;
    mode: 'disabled' | 'supabase_admin' | 'custom_http';
    baseUrl: string;
    apiKey: string;
    webhookSecret: string;
    timeoutMs: number;
  };
}

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

function parseNuvioMode(raw: string | undefined, enabled: boolean): 'disabled' | 'supabase_admin' | 'custom_http' {
  if (!enabled) return 'disabled';
  if (raw === 'custom_http') return 'custom_http';
  return 'supabase_admin';
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV?.trim() || 'development';
  const dbRaw = process.env.DATABASE_PATH?.trim() || './data/nuvio.db';
  const allowedOriginsRaw = process.env.ALLOWED_ORIGINS?.trim() || '';
  const nuvioEnabled = process.env.NUVIO_ADAPTER_ENABLED === 'true';

  return {
    nodeEnv,
    isProduction: nodeEnv === 'production',
    port: parsePositiveInt(process.env.PORT, 3000, 1, 65535),
    host: process.env.HOST?.trim() || '0.0.0.0',
    databasePath: path.resolve(process.cwd(), dbRaw),
    sessionTtlHours: parsePositiveInt(process.env.SESSION_TTL_HOURS, 12, 1, 168),
    expirationCheckIntervalMs: parsePositiveInt(process.env.EXPIRATION_CHECK_INTERVAL_MS, 30_000, 5_000, 300_000),
    adminUsernameEnv: process.env.ADMIN_USERNAME?.trim() || '',
    adminPasswordEnv: process.env.ADMIN_PASSWORD || '',
    allowedOrigins: allowedOriginsRaw
      ? allowedOriginsRaw.split(',').map((item) => item.trim()).filter(Boolean)
      : [],
    nuvio: {
      enabled: nuvioEnabled,
      mode: parseNuvioMode(process.env.NUVIO_ADAPTER_MODE?.trim(), nuvioEnabled),
      baseUrl: process.env.NUVIO_API_BASE_URL?.trim() || '',
      apiKey: process.env.NUVIO_API_KEY?.trim() || '',
      webhookSecret: process.env.NUVIO_WEBHOOK_SECRET?.trim() || '',
      timeoutMs: parsePositiveInt(process.env.NUVIO_API_TIMEOUT_MS, 8_000, 1_000, 30_000),
    },
  };
}
