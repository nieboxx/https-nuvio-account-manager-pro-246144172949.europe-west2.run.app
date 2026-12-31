import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { safeTextEquals } from '../../server/security.ts';

export const ENV_ADMIN_COOKIE_NAME = 'nv_admin_session';
export const ENV_ADMIN_TOKEN_PREFIX = 'nvadm_';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  const fromEnv = process.env['SESSION_SECRET']?.trim();
  return fromEnv && fromEnv.length >= 16 ? fromEnv : EPHEMERAL_SECRET;
}

export function getEnvAdminCredentials(): { username: string; password: string } | null {
  const username = (process.env['ADMIN_USERNAME'] || '').trim();
  const password = process.env['ADMIN_PASSWORD'] || '';
  if (username.length < 3 || password.length < 8) {
    return null;
  }
  return { username, password };
}

export function isEnvAdminConfigured(): boolean {
  return getEnvAdminCredentials() !== null;
}

export function verifyEnvAdminCredentials(username: string, password: string): boolean {
  const creds = getEnvAdminCredentials();
  if (!creds) return false;
  const userOk = safeTextEquals(username.trim(), creds.username);
  const passOk = safeTextEquals(password, creds.password);
  return userOk && passOk;
}

function getSessionTtlMs(): number {
  const raw = Number.parseInt(process.env['SESSION_TTL_HOURS'] || '12', 10);
  const hours = Number.isFinite(raw) && raw >= 1 && raw <= 168 ? raw : 12;
  return hours * 60 * 60 * 1000;
}

interface EnvSessionPayload {
  u: string;
  role: 'admin';
  exp: number;
}

function signPayload(payloadB64: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(payloadB64, 'utf8')
    .digest('base64url');
}

export function createEnvSessionToken(username: string): { token: string; expiresAtMs: number } {
  const expiresAtMs = Date.now() + getSessionTtlMs();
  const payload: EnvSessionPayload = { u: username.trim(), role: 'admin', exp: expiresAtMs };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64);
  return {
    token: `${ENV_ADMIN_TOKEN_PREFIX}${payloadB64}.${sig}`,
    expiresAtMs,
  };
}

export function verifyEnvSessionToken(token: string): { username: string; exp: number } | null {
  const creds = getEnvAdminCredentials();
  if (!creds) return null;
  if (!token || !token.startsWith(ENV_ADMIN_TOKEN_PREFIX)) return null;

  const rest = token.slice(ENV_ADMIN_TOKEN_PREFIX.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0) return null;

  const payloadB64 = rest.slice(0, dotIdx);
  const providedSig = rest.slice(dotIdx + 1);
  if (!payloadB64 || !providedSig) return null;

  const expectedSig = signPayload(payloadB64);
  if (!safeTextEquals(providedSig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<EnvSessionPayload>;
    if (
      !parsed ||
      parsed.role !== 'admin' ||
      typeof parsed.u !== 'string' ||
      typeof parsed.exp !== 'number'
    ) {
      return null;
    }
    if (parsed.exp <= Date.now()) return null;
    if (!safeTextEquals(parsed.u, creds.username)) return null;
    return { username: parsed.u, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function readCookieValue(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const parts = header.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      const value = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0]?.trim().toLowerCase();
  if (proto === 'https') return true;
  return process.env['NODE_ENV'] === 'production';
}

export function setEnvSessionCookie(req: Request, res: Response, token: string, expiresAtMs: number): void {
  const maxAgeSec = Math.max(60, Math.floor((expiresAtMs - Date.now()) / 1000));
  const attrs = isHttpsRequest(req)
    ? `HttpOnly; Path=/; Max-Age=${maxAgeSec}; Secure; SameSite=None; Partitioned`
    : `HttpOnly; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax`;
  res.setHeader('Set-Cookie', `${ENV_ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}; ${attrs}`);
}

export function clearEnvSessionCookie(req: Request, res: Response): void {
  const attrs = isHttpsRequest(req)
    ? 'HttpOnly; Path=/; Max-Age=0; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; Path=/; Max-Age=0; SameSite=Lax';
  res.setHeader('Set-Cookie', `${ENV_ADMIN_COOKIE_NAME}=; ${attrs}`);
}

export function isSameOriginOrCustomHeader(req: Request): boolean {
  if (req.headers['x-requested-with']) return true;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      ?.trim()
      .toLowerCase();
    return Boolean(expectedHost) && originHost === expectedHost;
  } catch {
    return false;
  }
}
