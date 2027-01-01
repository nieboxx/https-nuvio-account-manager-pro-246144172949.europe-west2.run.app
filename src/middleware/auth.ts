import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { count, eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import {
  ENV_ADMIN_COOKIE_NAME,
  ENV_ADMIN_TOKEN_PREFIX,
  isSameOriginOrCustomHeader,
  readCookieValue,
  verifyEnvSessionToken,
} from '../lib/env-admin.ts';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  appUser?: {
    id: number;
    uid: string;
    email: string;
    role: string;
    authMode?: 'firebase' | 'env';
  };
}

export async function syncFirebaseUser(uid: string, email: string) {
  try {
    const existing = await db
      .select({ id: users.id, uid: users.uid, email: users.email, role: users.role })
      .from(users)
      .where(eq(users.uid, uid))
      .limit(1);

    if (existing[0]) {
      if (existing[0].email !== email) {
        const updated = await db
          .update(users)
          .set({ email, updatedAt: new Date() })
          .where(eq(users.uid, uid))
          .returning({ id: users.id, uid: users.uid, email: users.email, role: users.role });
        return updated[0]!;
      }
      return existing[0];
    }

    const totalRows = await db.select({ total: count() }).from(users);
    const assignedRole = Number(totalRows[0]?.total ?? 0) === 0 ? 'admin' : 'viewer';

    const inserted = await db
      .insert(users)
      .values({ uid, email, role: assignedRole })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email, updatedAt: new Date() },
      })
      .returning({ id: users.id, uid: users.uid, email: users.email, role: users.role });

    return inserted[0]!;
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Nie udało się zweryfikować użytkownika w bazie danych.', { cause: error });
  }
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : '';

  // Immediately reject client portal session tokens on admin routes
  if (bearerToken.startsWith('ncp.')) {
    res.status(401).json({ error: 'Wymagane uprawnienia administratora.' });
    return;
  }

  // Optional env-managed admin session via Bearer token
  if (bearerToken.startsWith(ENV_ADMIN_TOKEN_PREFIX)) {
    const envSession = verifyEnvSessionToken(bearerToken);
    if (!envSession) {
      res.status(401).json({ error: 'Sesja wygasła lub jest nieprawidłowa. Zaloguj się ponownie.' });
      return;
    }
    req.appUser = {
      id: 0,
      uid: 'env-admin',
      email: envSession.username,
      role: 'admin',
      authMode: 'env',
    };
    next();
    return;
  }

  // Optional env-managed admin session via HttpOnly cookie
  if (!bearerToken) {
    const cookieToken = readCookieValue(req, ENV_ADMIN_COOKIE_NAME);
    if (cookieToken) {
      const method = req.method.toUpperCase();
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !isSameOriginOrCustomHeader(req)) {
        res.status(403).json({ error: 'Odrzucono żądanie ze względów bezpieczeństwa (CSRF).' });
        return;
      }
      const envSession = verifyEnvSessionToken(cookieToken);
      if (envSession) {
        req.appUser = {
          id: 0,
          uid: 'env-admin',
          email: envSession.username,
          role: 'admin',
          authMode: 'env',
        };
        next();
        return;
      }
    }
    res.status(401).json({ error: 'Wymagane zalogowanie do panelu administratora.' });
    return;
  }

  const token = bearerToken;

  let decoded: DecodedIdToken;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    const code = (error as { code?: string })?.code || '';
    if (code === 'auth/id-token-expired') {
      res.status(401).json({ error: 'Sesja wygasła. Wyloguj się i zaloguj ponownie.' });
      return;
    }
    res.status(401).json({
      error: code
        ? `Nie udało się zweryfikować logowania Google (${code}). Sprawdź FIREBASE_PROJECT_ID na serwerze.`
        : 'Sesja wygasła lub jest nieprawidłowa. Zaloguj się ponownie.',
    });
    return;
  }

  req.user = decoded;

  try {
    req.appUser = await syncFirebaseUser(decoded.uid, decoded.email ?? decoded.uid);
    next();
  } catch (error) {
    console.error('Error syncing authenticated user with database:', error);
    res.status(503).json({
      error: 'Nie udało się połączyć z bazą danych podczas logowania. Sprawdź DATABASE_URL i logi serwera.',
    });
  }
};

export const requireAdmin = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  await requireAuth(req, res, () => {
    if (!req.appUser || req.appUser.role !== 'admin') {
      res.status(403).json({
        error: 'Brak uprawnień administratora. Tylko pierwszy zarejestrowany administrator ma dostęp do tego panelu.',
      });
      return;
    }
    next();
  });
};
