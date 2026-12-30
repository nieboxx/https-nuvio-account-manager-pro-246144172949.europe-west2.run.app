import { eq, gt, and, lte } from 'drizzle-orm';
import type { AppDatabase } from '../../src/db/index.ts';
import { accounts, alertSettings, iptvPlaylists } from '../../src/db/schema.ts';
import { getTorboxAccountStatus, isTorboxConfigured } from './torboxService.ts';

export interface AlertChannelStatus {
  telegramConfigured: boolean;
  discordConfigured: boolean;
  emailConfigured: boolean;
}

export interface AlertDispatchResult {
  sent: Array<{ channel: string; ok: boolean; error?: string }>;
}

const REQUEST_TIMEOUT_MS = 8_000;

export function getAlertChannelsStatus(): AlertChannelStatus {
  return {
    telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim()),
    discordConfigured: Boolean(
      process.env.DISCORD_WEBHOOK_URL?.trim() &&
        process.env.DISCORD_WEBHOOK_URL.trim().startsWith('https://discord.com/api/webhooks/'),
    ),
    emailConfigured: Boolean(
      process.env.RESEND_API_KEY?.trim() &&
        process.env.ALERT_EMAIL_TO?.trim() &&
        process.env.ALERT_EMAIL_FROM?.trim(),
    ),
  };
}

export async function getOrCreateAlertSettings(db: AppDatabase) {
  const existing = await db
    .select()
    .from(alertSettings)
    .where(eq(alertSettings.id, 'default'))
    .limit(1);

  if (existing[0]) return existing[0];

  const nowIso = new Date().toISOString();
  const [created] = await db
    .insert(alertSettings)
    .values({
      id: 'default',
      daysBeforeExpiry: 3,
      notifyTelegram: false,
      notifyDiscord: false,
      notifyEmail: false,
      alertOnEpgError: true,
      alertOnTorboxExpiry: true,
      lastSentSummaryJson: '{}',
      updatedAt: nowIso,
    })
    .returning();
  return created!;
}

async function postJsonWithTimeout(url: string, body: unknown, headers: Record<string, string> = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function dispatchAlert(
  db: AppDatabase,
  title: string,
  message: string,
  options: { forceAllConfigured?: boolean } = {},
): Promise<AlertDispatchResult> {
  const settings = await getOrCreateAlertSettings(db);
  const status = getAlertChannelsStatus();
  const sent: Array<{ channel: string; ok: boolean; error?: string }> = [];
  const fullText = `${title}\n${message}`;

  const useTelegram = status.telegramConfigured && (options.forceAllConfigured || settings.notifyTelegram);
  const useDiscord = status.discordConfigured && (options.forceAllConfigured || settings.notifyDiscord);
  const useEmail = status.emailConfigured && (options.forceAllConfigured || settings.notifyEmail);

  if (useTelegram) {
    try {
      const token = process.env.TELEGRAM_BOT_TOKEN!.trim();
      const chatId = process.env.TELEGRAM_CHAT_ID!.trim();
      await postJsonWithTimeout(`https://api.telegram.org/bot${token}/sendMessage`, {
        chat_id: chatId,
        text: fullText.slice(0, 3900),
        disable_web_page_preview: true,
      });
      sent.push({ channel: 'telegram', ok: true });
    } catch (err) {
      sent.push({
        channel: 'telegram',
        ok: false,
        error: err instanceof Error ? err.message : 'Błąd wysyłania na Telegram.',
      });
    }
  }

  if (useDiscord) {
    try {
      const webhookUrl = process.env.DISCORD_WEBHOOK_URL!.trim();
      const parsed = new URL(webhookUrl);
      if (parsed.protocol !== 'https:' || parsed.hostname !== 'discord.com') {
        throw new Error('Nieprawidłowy adres webhooka Discord.');
      }
      await postJsonWithTimeout(parsed.toString(), {
        content: fullText.slice(0, 1900),
      });
      sent.push({ channel: 'discord', ok: true });
    } catch (err) {
      sent.push({
        channel: 'discord',
        ok: false,
        error: err instanceof Error ? err.message : 'Błąd wysyłania na Discord.',
      });
    }
  }

  if (useEmail) {
    try {
      const apiKey = process.env.RESEND_API_KEY!.trim();
      const to = process.env.ALERT_EMAIL_TO!.trim();
      const from = process.env.ALERT_EMAIL_FROM!.trim();
      await postJsonWithTimeout(
        'https://api.resend.com/emails',
        {
          from,
          to: [to],
          subject: `[Nuvio Panel] ${title}`.slice(0, 150),
          text: message,
        },
        { Authorization: `Bearer ${apiKey}` },
      );
      sent.push({ channel: 'email', ok: true });
    } catch (err) {
      sent.push({
        channel: 'email',
        ok: false,
        error: err instanceof Error ? err.message : 'Błąd wysyłania wiadomości e-mail.',
      });
    }
  }

  return { sent };
}

export async function runAlertSweep(db: AppDatabase) {
  const settings = await getOrCreateAlertSettings(db);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const horizonIso = new Date(now + settings.daysBeforeExpiry * 24 * 60 * 60 * 1000).toISOString();

  const lines: string[] = [];

  const expiring = await db
    .select({ login: accounts.login, endDate: accounts.endDate })
    .from(accounts)
    .where(and(eq(accounts.status, 'active'), gt(accounts.endDate, nowIso), lte(accounts.endDate, horizonIso)));

  if (expiring.length > 0) {
    lines.push(`Konta wygasające w ciągu ${settings.daysBeforeExpiry} dni (${expiring.length}):`);
    for (const acc of expiring.slice(0, 10)) {
      lines.push(`• ${acc.login} (do ${acc.endDate.slice(0, 10)})`);
    }
  }

  if (settings.alertOnEpgError) {
    const brokenPlaylists = await db
      .select({ name: iptvPlaylists.name, lastSyncError: iptvPlaylists.lastSyncError })
      .from(iptvPlaylists)
      .where(eq(iptvPlaylists.isEnabled, true));
    const errored = brokenPlaylists.filter((p) => Boolean(p.lastSyncError));
    if (errored.length > 0) {
      lines.push(`Błędy synchronizacji IPTV/EPG (${errored.length}):`);
      for (const pl of errored.slice(0, 5)) {
        lines.push(`• ${pl.name}: ${pl.lastSyncError}`);
      }
    }
  }

  if (settings.alertOnTorboxExpiry && isTorboxConfigured()) {
    const tb = await getTorboxAccountStatus(false).catch(() => null);
    if (tb?.premiumExpiresAt) {
      const diffDays = Math.ceil((Date.parse(tb.premiumExpiresAt) - now) / (24 * 60 * 60 * 1000));
      if (diffDays <= settings.daysBeforeExpiry) {
        lines.push(`TorBox: subskrypcja wygasa za ${Math.max(0, diffDays)} dni (${tb.premiumExpiresAt.slice(0, 10)}).`);
      }
    }
  }

  if (lines.length === 0) {
    return {
      triggered: false,
      summary: 'Brak alertów do wysłania — wszystkie konta, playlisty i integracje są w normie.',
      dispatched: { sent: [] },
    };
  }

  const message = lines.join('\n');
  const dispatched = await dispatchAlert(db, 'Podsumowanie alertów Nuvio Panel', message);

  await db
    .update(alertSettings)
    .set({
      lastSentSummaryJson: JSON.stringify({ at: nowIso, lines, sent: dispatched.sent }),
      updatedAt: nowIso,
    })
    .where(eq(alertSettings.id, 'default'));

  return {
    triggered: true,
    summary: message,
    dispatched,
  };
}
