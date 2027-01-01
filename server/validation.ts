import { z } from 'zod';

export const ALLOWED_PRESET_DAYS = [7, 30, 90, 180, 365] as const;

export const setupAdminSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Nazwa użytkownika musi mieć co najmniej 3 znaki.')
    .max(50, 'Nazwa użytkownika może mieć maksymalnie 50 znaków.')
    .regex(/^[a-zA-Z0-9._-]+$/, 'Nazwa użytkownika może zawierać tylko litery, cyfry oraz znaki . _ -'),
  password: z
    .string()
    .min(10, 'Hasło administratora musi mieć co najmniej 10 znaków.')
    .max(128, 'Hasło jest zbyt długie.'),
  confirmPassword: z.string().min(1, 'Potwierdź hasło.'),
}).refine((data) => data.password === data.confirmPassword, {
  message: 'Podane hasła nie są identyczne.',
  path: ['confirmPassword'],
});

export const loginSchema = z.object({
  username: z.string().trim().min(1, 'Podaj login administratora.').max(100),
  password: z.string().min(1, 'Podaj hasło.').max(128),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Podaj obecne hasło.').max(128),
  newPassword: z
    .string()
    .min(10, 'Nowe hasło musi mieć co najmniej 10 znaków.')
    .max(128, 'Nowe hasło jest zbyt długie.'),
  confirmNewPassword: z.string().min(1, 'Potwierdź nowe hasło.'),
}).refine((data) => data.newPassword === data.confirmNewPassword, {
  message: 'Nowe hasła nie są identyczne.',
  path: ['confirmNewPassword'],
});

export const MAX_SUBSCRIPTION_MINUTES = 3650 * 24 * 60;

export function computeDurationMs(parts: {
  durationDays?: number;
  durationHours?: number;
  durationMinutes?: number;
}): number {
  const days = Math.max(0, Math.floor(parts.durationDays ?? 0));
  const hours = Math.max(0, Math.floor(parts.durationHours ?? 0));
  const minutes = Math.max(0, Math.floor(parts.durationMinutes ?? 0));
  return ((days * 24 + hours) * 60 + minutes) * 60 * 1000;
}

export function durationToStoredDays(durationMs: number): number {
  return Math.min(3650, Math.max(1, Math.ceil(durationMs / (24 * 60 * 60 * 1000))));
}

export function formatDurationPl(parts: {
  durationDays?: number;
  durationHours?: number;
  durationMinutes?: number;
}): string {
  const totalMinutes = Math.round(computeDurationMs(parts) / 60000);
  if (totalMinutes <= 0) return '0 min';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const out: string[] = [];
  if (days > 0) out.push(days === 1 ? '1 dzień' : `${days} dni`);
  if (hours > 0) out.push(`${hours} godz.`);
  if (minutes > 0) out.push(`${minutes} min`);
  return out.join(', ');
}

export const createAccountSchema = z.object({
  login: z
    .string()
    .trim()
    .min(2, 'Login musi mieć co najmniej 2 znaki.')
    .max(64, 'Login może mieć maksymalnie 64 znaki.')
    .regex(/^[a-zA-Z0-9._@+-]+$/, 'Login zawiera niedozwolone znaki.'),
  accountId: z
    .string()
    .trim()
    .min(2, 'Identyfikator konta musi mieć co najmniej 2 znaki.')
    .max(64, 'Identyfikator konta może mieć maksymalnie 64 znaki.')
    .regex(/^[a-zA-Z0-9._:-]+$/, 'Identyfikator może zawierać tylko litery, cyfry oraz znaki . _ : -'),
  password: z
    .string()
    .max(128, 'Hasło może mieć maksymalnie 128 znaków.')
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  startDate: z
    .string()
    .trim()
    .refine((val) => !Number.isNaN(Date.parse(val)), 'Nieprawidłowa data rozpoczęcia.')
    .optional(),
  durationDays: z
    .coerce
    .number()
    .int('Liczba dni musi być liczbą całkowitą.')
    .min(0, 'Liczba dni nie może być ujemna.')
    .max(3650, 'Maksymalna długość abonamentu to 3650 dni.')
    .default(0),
  durationHours: z
    .coerce
    .number()
    .int('Liczba godzin musi być liczbą całkowitą.')
    .min(0, 'Liczba godzin nie może być ujemna.')
    .max(3650 * 24, 'Zbyt duża liczba godzin.')
    .optional()
    .default(0),
  durationMinutes: z
    .coerce
    .number()
    .int('Liczba minut musi być liczbą całkowitą.')
    .min(0, 'Liczba minut nie może być ujemna.')
    .max(MAX_SUBSCRIPTION_MINUTES, 'Zbyt duża liczba minut.')
    .optional()
    .default(0),
  notes: z.string().trim().max(500, 'Notatka może mieć maksymalnie 500 znaków.').optional().default(''),
}).superRefine((data, ctx) => {
  const totalMinutes = (data.durationDays * 24 + data.durationHours) * 60 + data.durationMinutes;
  if (totalMinutes < 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Minimalny czas abonamentu to 1 minuta.',
      path: ['durationMinutes'],
    });
  } else if (totalMinutes > MAX_SUBSCRIPTION_MINUTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Maksymalny czas abonamentu to 3650 dni.',
      path: ['durationDays'],
    });
  }
});

export const updateAccountSchema = z.object({
  login: z
    .string()
    .trim()
    .min(2, 'Login musi mieć co najmniej 2 znaki.')
    .max(64, 'Login może mieć maksymalnie 64 znaki.')
    .regex(/^[a-zA-Z0-9._@+-]+$/, 'Login zawiera niedozwolone znaki.')
    .optional(),
  accountId: z
    .string()
    .trim()
    .min(2, 'Identyfikator konta musi mieć co najmniej 2 znaki.')
    .max(64, 'Identyfikator konta może mieć maksymalnie 64 znaki.')
    .regex(/^[a-zA-Z0-9._:-]+$/, 'Identyfikator może zawierać tylko litery, cyfry oraz znaki . _ : -')
    .optional(),
  newPassword: z
    .string()
    .max(128, 'Hasło może mieć maksymalnie 128 znaków.')
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  startDate: z
    .string()
    .trim()
    .refine((val) => !Number.isNaN(Date.parse(val)), 'Nieprawidłowa data rozpoczęcia.')
    .optional(),
  endDate: z
    .string()
    .trim()
    .refine((val) => !Number.isNaN(Date.parse(val)), 'Nieprawidłowa data zakończenia.')
    .optional(),
  notes: z.string().trim().max(500, 'Notatka może mieć maksymalnie 500 znaków.').optional(),
});

export const renewAccountSchema = z.object({
  durationDays: z
    .coerce
    .number()
    .int('Liczba dni musi być liczbą całkowitą.')
    .min(0, 'Liczba dni nie może być ujemna.')
    .max(3650, 'Maksymalna liczba dni to 3650.')
    .default(0),
  durationHours: z
    .coerce
    .number()
    .int('Liczba godzin musi być liczbą całkowitą.')
    .min(0, 'Liczba godzin nie może być ujemna.')
    .max(3650 * 24, 'Zbyt duża liczba godzin.')
    .optional()
    .default(0),
  durationMinutes: z
    .coerce
    .number()
    .int('Liczba minut musi być liczbą całkowitą.')
    .min(0, 'Liczba minut nie może być ujemna.')
    .max(MAX_SUBSCRIPTION_MINUTES, 'Zbyt duża liczba minut.')
    .optional()
    .default(0),
  mode: z.enum(['extend', 'from_now']).default('extend'),
}).superRefine((data, ctx) => {
  const totalMinutes = (data.durationDays * 24 + data.durationHours) * 60 + data.durationMinutes;
  if (totalMinutes < 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Minimalny czas przedłużenia to 1 minuta.',
      path: ['durationMinutes'],
    });
  } else if (totalMinutes > MAX_SUBSCRIPTION_MINUTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Maksymalny czas przedłużenia to 3650 dni.',
      path: ['durationDays'],
    });
  }
});

export const changeAccountStatusSchema = z.object({
  status: z.enum(['active', 'suspended', 'expired']),
  reason: z.string().trim().max(240).optional().default(''),
});

export const API_KEY_SCOPES = [
  'accounts:read',
  'accounts:write',
  'subscriptions:renew',
  'accounts:delete',
  'history:read',
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const createApiKeySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Nazwa klucza musi mieć co najmniej 2 znaki.')
    .max(80, 'Nazwa klucza może mieć maksymalnie 80 znaków.'),
  scopes: z
    .array(z.enum(API_KEY_SCOPES))
    .min(1, 'Wybierz co najmniej jedno uprawnienie (scope).'),
  expiresInDays: z
    .union([
      z.null(),
      z.literal(''),
      z.coerce
        .number()
        .int('Liczba dni ważności musi być liczbą całkowitą.')
        .min(1, 'Minimalny okres ważności klucza to 1 dzień.')
        .max(1825, 'Maksymalny okres ważności klucza to 1825 dni.'),
    ])
    .optional()
    .transform((val) => (val === '' || val === undefined || val === null ? null : val)),
});

export const updateNuvioIntegrationSchema = z.object({
  mode: z.enum(['disabled', 'supabase_admin', 'custom_http']),
  baseUrl: z.string().trim().max(300, 'Adres URL jest zbyt długi.').default(''),
  apiKey: z.string().trim().max(512, 'Klucz API jest zbyt długi.').optional(),
  clearApiKey: z.boolean().optional().default(false),
  webhookSecret: z.string().trim().max(256, 'Sekret webhooka jest zbyt długi.').optional(),
  clearWebhookSecret: z.boolean().optional().default(false),
  timeoutMs: z
    .coerce
    .number()
    .int()
    .min(1000, 'Minimalny timeout to 1000 ms.')
    .max(30000, 'Maksymalny timeout to 30000 ms.')
    .default(8000),
  blockOnExpire: z.boolean().default(true),
  unblockOnRenew: z.boolean().default(true),
  rotatePasswordOnExpire: z.boolean().default(false),
  revokeAddonOnExpire: z.boolean().default(false),
});

export const createProxiedAddonSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Nazwa dodatku musi mieć co najmniej 2 znaki.')
    .max(80, 'Nazwa dodatku może mieć maksymalnie 80 znaków.'),
  upstreamManifestUrl: z
    .string()
    .trim()
    .min(12, 'Podaj poprawny adres HTTPS dodatku (np. https://domena.pl/ lub .../manifest.json).')
    .max(500, 'Adres URL jest zbyt długi.'),
  isEnabled: z.boolean().optional().default(true),
});

export const updateProxiedAddonSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Nazwa dodatku musi mieć co najmniej 2 znaki.')
    .max(80, 'Nazwa dodatku może mieć maksymalnie 80 znaków.')
    .optional(),
  upstreamManifestUrl: z
    .string()
    .trim()
    .min(12, 'Podaj poprawny adres HTTPS dodatku (np. https://domena.pl/ lub .../manifest.json).')
    .max(500, 'Adres URL jest zbyt długi.')
    .optional(),
  isEnabled: z.boolean().optional(),
});

export const createIptvPlaylistSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Nazwa playlisty musi mieć co najmniej 2 znaki.')
    .max(80, 'Nazwa playlisty może mieć maksymalnie 80 znaków.'),
  sourceType: z.enum(['m3u_url', 'm3u_text', 'manual', 'xtream']),
  sourceUrl: z.string().trim().max(1000, 'Adres URL playlisty jest zbyt długi.').optional().default(''),
  m3uContent: z.string().max(10 * 1024 * 1024, 'Playlista M3U przekracza limit 10 MB.').optional().default(''),
  epgUrl: z.string().trim().max(1000, 'Adres EPG jest zbyt długi.').optional().default(''),
  xtreamServerUrl: z.string().trim().max(500, 'Adres serwera Xtream Codes jest zbyt długi.').optional().default(''),
  xtreamUsername: z.string().trim().max(120, 'Login Xtream Codes jest zbyt długi.').optional().default(''),
  xtreamPassword: z.string().max(200, 'Hasło Xtream Codes jest zbyt długie.').optional().default(''),
  xtreamOutput: z.enum(['ts', 'm3u8']).optional().default('ts'),
  isEnabled: z.boolean().optional().default(true),
});

export const updateIptvPlaylistSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Nazwa playlisty musi mieć co najmniej 2 znaki.')
    .max(80, 'Nazwa playlisty może mieć maksymalnie 80 znaków.')
    .optional(),
  sourceUrl: z.string().trim().max(1000, 'Adres URL playlisty jest zbyt długi.').optional(),
  epgUrl: z.string().trim().max(1000, 'Adres EPG jest zbyt długi.').optional(),
  isEnabled: z.boolean().optional(),
});

export const createIptvChannelSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Podaj nazwę kanału.')
    .max(120, 'Nazwa kanału może mieć maksymalnie 120 znaków.'),
  groupTitle: z.string().trim().max(80, 'Nazwa kategorii jest zbyt długa.').optional().default('Ogólne'),
  logoUrl: z.string().trim().max(1000, 'Adres logo jest zbyt długi.').optional().default(''),
  tvgId: z.string().trim().max(120, 'Identyfikator EPG jest zbyt długi.').optional().default(''),
  streamUrl: z
    .string()
    .trim()
    .min(8, 'Podaj pełny adres strumienia (http:// lub https://).')
    .max(2048, 'Adres strumienia jest zbyt długi.'),
  isEnabled: z.boolean().optional().default(true),
});

export const updateIptvChannelSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Podaj nazwę kanału.')
    .max(120, 'Nazwa kanału może mieć maksymalnie 120 znaków.')
    .optional(),
  groupTitle: z.string().trim().max(80, 'Nazwa kategorii jest zbyt długa.').optional(),
  logoUrl: z.string().trim().max(1000, 'Adres logo jest zbyt długi.').optional(),
  tvgId: z.string().trim().max(120, 'Identyfikator EPG jest zbyt długi.').optional(),
  streamUrl: z
    .string()
    .trim()
    .min(8, 'Podaj pełny adres strumienia (http:// lub https://).')
    .max(2048, 'Adres strumienia jest zbyt długi.')
    .optional(),
  isEnabled: z.boolean().optional(),
});

export const createVodLibrarySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Nazwa biblioteki VOD musi mieć co najmniej 2 znaki.')
    .max(80, 'Nazwa biblioteki VOD może mieć maksymalnie 80 znaków.'),
  sourceType: z.enum(['m3u_url', 'm3u_text', 'manual']),
  sourceUrl: z.string().trim().max(1500, 'Adres URL biblioteki VOD jest zbyt długi.').optional().default(''),
  m3uContent: z.string().max(30 * 1024 * 1024, 'Plik M3U VOD przekracza limit 30 MB.').optional().default(''),
  isEnabled: z.boolean().optional().default(true),
});

export const updateVodLibrarySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Nazwa biblioteki VOD musi mieć co najmniej 2 znaki.')
    .max(80, 'Nazwa biblioteki VOD może mieć maksymalnie 80 znaków.')
    .optional(),
  sourceUrl: z.string().trim().max(1500, 'Adres URL biblioteki VOD jest zbyt długi.').optional(),
  isEnabled: z.boolean().optional(),
});

export const createVodMovieSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, 'Podaj tytuł filmu.')
    .max(200, 'Tytuł może mieć maksymalnie 200 znaków.'),
  groupTitle: z.string().trim().max(80).optional().default('Inne'),
  genres: z.string().trim().max(240).optional().default(''),
  year: z.string().trim().max(4).optional().default(''),
  rating: z.string().trim().max(10).optional().default(''),
  description: z.string().trim().max(2000).optional().default(''),
  posterUrl: z.string().trim().max(1500).optional().default(''),
  streamUrl: z
    .string()
    .trim()
    .min(8, 'Podaj pełny adres strumienia filmu (http:// lub https://).')
    .max(2048, 'Adres strumienia jest zbyt długi.'),
  isEnabled: z.boolean().optional().default(true),
});

export const updateVodItemSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  groupTitle: z.string().trim().max(80).optional(),
  genres: z.string().trim().max(240).optional(),
  year: z.string().trim().max(4).optional(),
  rating: z.string().trim().max(10).optional(),
  description: z.string().trim().max(2000).optional(),
  posterUrl: z.string().trim().max(1500).optional(),
  streamUrl: z.string().trim().max(2048).optional(),
  isEnabled: z.boolean().optional(),
});

export function formatZodError(error: z.ZodError): string {
  const first = error.issues[0];
  return first?.message || 'Nieprawidłowe dane wejściowe.';
}
