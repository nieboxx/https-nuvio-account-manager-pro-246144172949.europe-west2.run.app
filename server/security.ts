import crypto from 'node:crypto';
import net from 'node:net';

const SCRYPT_KEYLEN = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(`scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derivedKey.toString('hex')}`);
      }
    );
  });
}

export function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parts = storedHash.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') {
      resolve(false);
      return;
    }

    const n = Number.parseInt(parts[1], 10);
    const r = Number.parseInt(parts[2], 10);
    const p = Number.parseInt(parts[3], 10);
    const salt = parts[4];
    const hashHex = parts[5];

    if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || !salt || !hashHex) {
      resolve(false);
      return;
    }

    const expectedBuf = Buffer.from(hashHex, 'hex');
    if (expectedBuf.length !== SCRYPT_KEYLEN) {
      resolve(false);
      return;
    }

    crypto.scrypt(password, salt, SCRYPT_KEYLEN, { N: n, r, p }, (err, derivedKey) => {
      if (err) {
        resolve(false);
        return;
      }
      if (derivedKey.length !== expectedBuf.length) {
        resolve(false);
        return;
      }
      resolve(crypto.timingSafeEqual(derivedKey, expectedBuf));
    });
  });
}

export function safeTextEquals(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function generateApiKey(): { rawKey: string; prefix: string; hash: string } {
  const randomPart = crypto.randomBytes(32).toString('base64url');
  const rawKey = `nvp_${randomPart}`;
  const prefix = rawKey.slice(0, 12);
  const hash = hashApiKey(rawKey);
  return { rawKey, prefix, hash };
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

export function generateAddonToken(): { rawToken: string; prefix: string; hash: string } {
  const randomPart = crypto.randomBytes(24).toString('base64url');
  const rawToken = `nad_${randomPart}`;
  const prefix = rawToken.slice(0, 12);
  const hash = hashApiKey(rawToken);
  return { rawToken, prefix, hash };
}

export function neutralizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const needsPrefix = /^[=+\-@\t\r]/.test(raw);
  const safe = needsPrefix ? `'${raw}` : raw;
  const escaped = safe.replaceAll('"', '""');
  return `"${escaped}"`;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) {
    return true;
  }

  const ipType = net.isIP(lower);
  if (ipType === 4) {
    const octets = lower.split('.').map((part) => Number.parseInt(part, 10));
    if (octets.length !== 4 || octets.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = octets;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }

  if (ipType === 6) {
    if (lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
      return true;
    }
    return false;
  }

  return false;
}

export function validateExternalHttpsUrl(rawUrl: string): { valid: boolean; reason?: string; url?: URL } {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
      return { valid: false, reason: 'Adres API Nuvio TV musi używać protokołu HTTPS.' };
    }
    if (isPrivateOrLoopbackHost(parsed.hostname)) {
      return { valid: false, reason: 'Adres API nie może wskazywać na host lokalny ani sieć prywatną.' };
    }
    return { valid: true, url: parsed };
  } catch {
    return { valid: false, reason: 'Nieprawidłowy format adresu URL API.' };
  }
}

export function validateExternalMediaUrl(rawUrl: string): { valid: boolean; reason?: string; url?: URL } {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { valid: false, reason: 'Podaj poprawny adres URL (HTTP lub HTTPS).' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, reason: 'Dozwolone są wyłącznie adresy HTTP lub HTTPS.' };
    }
    if (isPrivateOrLoopbackHost(parsed.hostname)) {
      return { valid: false, reason: 'Adres nie może wskazywać na host lokalny ani sieć prywatną.' };
    }
    return { valid: true, url: parsed };
  } catch {
    return { valid: false, reason: 'Nieprawidłowy format adresu URL.' };
  }
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export class SlidingWindowRateLimiter {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly buckets: Map<string, RateLimitEntry>;

  constructor(maxAttempts: number, windowMs: number) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  check(key: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    this.pruneExpired(now);
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      return { allowed: true, retryAfterSec: 0 };
    }
    if (existing.count >= this.maxAttempts) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(key: string): void {
    const now = Date.now();
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    existing.count += 1;
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  private pruneExpired(now: number): void {
    if (this.buckets.size < 500) return;
    for (const [k, entry] of this.buckets.entries()) {
      if (entry.resetAt <= now) {
        this.buckets.delete(k);
      }
    }
  }
}
