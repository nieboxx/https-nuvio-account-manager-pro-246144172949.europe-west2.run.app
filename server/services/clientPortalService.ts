import crypto from 'node:crypto';

export const CLIENT_PORTAL_TOKEN_PREFIX = 'ncp.';
const CLIENT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

let fallbackSecret: string | null = null;

function getBaseSecret(): string {
  const configured =
    process.env.SESSION_SECRET?.trim() ||
    process.env.WEBDAV_SECRET?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    '';
  if (configured) return configured;
  if (!fallbackSecret) {
    fallbackSecret = crypto.randomBytes(32).toString('hex');
  }
  return fallbackSecret;
}

function deriveKey(purpose: string): Buffer {
  return crypto.createHash('sha256').update(`${purpose}:${getBaseSecret()}`, 'utf8').digest();
}

export function encryptClientToken(rawToken: string): string {
  const key = deriveKey('nuvio-client-token-enc-v1');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(rawToken, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptClientToken(stored: string | null | undefined): string | null {
  if (!stored || typeof stored !== 'string') return null;
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;

  try {
    const iv = Buffer.from(parts[1]!, 'base64url');
    const authTag = Buffer.from(parts[2]!, 'base64url');
    const ciphertext = Buffer.from(parts[3]!, 'base64url');
    if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) return null;

    const key = deriveKey('nuvio-client-token-enc-v1');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export interface ClientSessionPayload {
  sub: string;
  login: string;
  typ: 'client_portal';
  exp: number;
}

export function createClientSessionToken(
  accountRefId: string,
  login: string,
  ttlMs: number = CLIENT_SESSION_TTL_MS,
): { token: string; expiresAtMs: number } {
  const expiresAtMs = Date.now() + ttlMs;
  const payload: ClientSessionPayload = {
    sub: accountRefId,
    login,
    typ: 'client_portal',
    exp: expiresAtMs,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigKey = deriveKey('nuvio-client-session-sig-v1');
  const sigB64 = crypto.createHmac('sha256', sigKey).update(payloadB64, 'utf8').digest('base64url');
  return {
    token: `${CLIENT_PORTAL_TOKEN_PREFIX}${payloadB64}.${sigB64}`,
    expiresAtMs,
  };
}

export function verifyClientSessionToken(
  token: string,
): { accountRefId: string; login: string; expiresAtMs: number } | null {
  if (!token || typeof token !== 'string' || !token.startsWith(CLIENT_PORTAL_TOKEN_PREFIX)) {
    return null;
  }
  const rest = token.slice(CLIENT_PORTAL_TOKEN_PREFIX.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0 || dotIdx === rest.length - 1 || rest.indexOf('.', dotIdx + 1) !== -1) {
    return null;
  }
  const payloadB64 = rest.slice(0, dotIdx);
  const sigB64 = rest.slice(dotIdx + 1);

  const sigKey = deriveKey('nuvio-client-session-sig-v1');
  const expectedSigB64 = crypto
    .createHmac('sha256', sigKey)
    .update(payloadB64, 'utf8')
    .digest('base64url');

  const actualBuf = Buffer.from(sigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSigB64, 'utf8');
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<ClientSessionPayload>;
    if (
      parsed.typ !== 'client_portal' ||
      typeof parsed.sub !== 'string' ||
      !parsed.sub ||
      typeof parsed.login !== 'string' ||
      !parsed.login ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return {
      accountRefId: parsed.sub,
      login: parsed.login,
      expiresAtMs: parsed.exp,
    };
  } catch {
    return null;
  }
}
