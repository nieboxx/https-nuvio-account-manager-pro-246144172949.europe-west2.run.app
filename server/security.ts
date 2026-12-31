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

function isPrivateIpv4Octets(octets: number[]): boolean {
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const cleaned = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/\.+$/, '');

  if (
    !cleaned ||
    cleaned === 'localhost' ||
    cleaned === 'metadata.google.internal' ||
    cleaned === 'metadata.goog' ||
    cleaned.endsWith('.local') ||
    cleaned.endsWith('.internal') ||
    cleaned.endsWith('.localhost')
  ) {
    return true;
  }

  const ipType = net.isIP(cleaned);
  if (ipType === 4) {
    const octets = cleaned.split('.').map((part) => Number.parseInt(part, 10));
    return isPrivateIpv4Octets(octets);
  }

  if (ipType === 6) {
    const lower = cleaned.toLowerCase();
    if (
      lower === '::1' ||
      lower === '::' ||
      lower === '0:0:0:0:0:0:0:1' ||
      lower === '0:0:0:0:0:0:0:0' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe8') ||
      lower.startsWith('fe9') ||
      lower.startsWith('fea') ||
      lower.startsWith('feb') ||
      lower.startsWith('ff')
    ) {
      return true;
    }

    // IPv4-mapped IPv6 in dotted form: ::ffff:127.0.0.1
    const v4Dotted = lower.match(/^(?:0:0:0:0:0|::):ffff:(\d+\.\d+\.\d+\.\d+)$/) || lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Dotted && v4Dotted[1]) {
      const octets = v4Dotted[1].split('.').map((part) => Number.parseInt(part, 10));
      return isPrivateIpv4Octets(octets);
    }

    // IPv4-mapped IPv6 in hex form: ::ffff:7f00:1 (what Node URL produces)
    const v4Hex = lower.match(/^(?:0:0:0:0:0|::):ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/) || lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (v4Hex && v4Hex[1] && v4Hex[2]) {
      const hi = Number.parseInt(v4Hex[1], 16);
      const lo = Number.parseInt(v4Hex[2], 16);
      return isPrivateIpv4Octets([(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff]);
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
