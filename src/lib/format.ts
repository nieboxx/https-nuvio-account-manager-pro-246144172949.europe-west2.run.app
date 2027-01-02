import type { AccountStatus, IntegrationStatus } from '../types';

export function formatDateTimePl(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('pl-PL', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatDatePl(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('pl-PL', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

export function toDateTimeLocalInput(iso?: string): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatDaysPl(days: number): string {
  const abs = Math.abs(Math.floor(days));
  if (abs === 1) return '1 dzień';
  return `${abs} dni`;
}

export function formatDurationPl(days: number, hours = 0, minutes = 0): string {
  const totalMinutes = Math.max(0, Math.floor(days)) * 1440
    + Math.max(0, Math.floor(hours)) * 60
    + Math.max(0, Math.floor(minutes));
  if (totalMinutes <= 0) return '0 min';
  const d = Math.floor(totalMinutes / 1440);
  const h = Math.floor((totalMinutes % 1440) / 60);
  const m = totalMinutes % 60;
  const parts: string[] = [];
  if (d > 0) parts.push(d === 1 ? '1 dzień' : `${d} dni`);
  if (h > 0) parts.push(`${h} godz.`);
  if (m > 0) parts.push(`${m} min`);
  return parts.join(', ');
}

export interface RemainingParts {
  totalMs: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  expired: boolean;
}

export function computeRemaining(endDateIso: string, nowMs: number): RemainingParts {
  const endMs = Date.parse(endDateIso);
  if (!Number.isFinite(endMs)) {
    return { totalMs: 0, days: 0, hours: 0, minutes: 0, seconds: 0, expired: true };
  }
  const diff = endMs - nowMs;
  if (diff <= 0) {
    return { totalMs: 0, days: 0, hours: 0, minutes: 0, seconds: 0, expired: true };
  }
  const totalSec = Math.floor(diff / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  return { totalMs: diff, days, hours, minutes, seconds, expired: false };
}

export function getStatusLabel(status: AccountStatus, isExpiringSoon?: boolean): string {
  if (status === 'active' && isExpiringSoon) return 'Kończy się';
  if (status === 'active') return 'Aktywne';
  if (status === 'expired') return 'Wygasłe';
  return 'Zablokowane';
}

export function getIntegrationLabel(status: IntegrationStatus): string {
  if (status === 'synced') return 'Zsynchronizowane';
  if (status === 'pending_manual') return 'Wymaga blokady ręcznej';
  if (status === 'error') return 'Błąd synchronizacji';
  return 'Brak konfiguracji API';
}

export function getEventTypeLabel(eventType: string): string {
  switch (eventType) {
    case 'ADMIN_INITIALIZED':
      return 'Konfiguracja administratora';
    case 'ADMIN_LOGIN':
      return 'Logowanie administratora';
    case 'ADMIN_LOGOUT':
      return 'Wylogowanie';
    case 'ADMIN_PASSWORD_CHANGED':
      return 'Zmiana hasła';
    case 'ACCOUNT_CREATED':
      return 'Dodanie konta';
    case 'ACCOUNT_UPDATED':
      return 'Edycja konta';
    case 'ACCOUNT_DELETED':
      return 'Usunięcie konta';
    case 'SUBSCRIPTION_RENEWED':
      return 'Odnowienie abonamentu';
    case 'STATUS_CHANGED':
      return 'Zmiana statusu';
    case 'AUTO_EXPIRE':
      return 'Automatyczne wygaśnięcie';
    case 'CSV_EXPORT':
      return 'Eksport CSV';
    case 'INTEGRATION_SYNC':
      return 'Synchronizacja Nuvio TV';
    case 'INTEGRATION_CONFIG_UPDATED':
      return 'Konfiguracja integracji Nuvio TV';
    case 'API_KEY_CREATED':
      return 'Utworzenie klucza API';
    case 'API_KEY_REVOKED':
      return 'Unieważnienie klucza API';
    case 'API_KEY_DELETED':
      return 'Usunięcie klucza API';
    case 'ADDON_LINK_GENERATED':
      return 'Wygenerowano dodatek Nuvio';
    case 'ADDON_LINK_ROTATED':
      return 'Zrotowano link dodatku Nuvio';
    case 'ADDON_LINK_REVOKED':
      return 'Unieważniono dodatek Nuvio';
    case 'ACCOUNT_QUICK_CREATED':
      return 'Utworzono gotowe konto Nuvio';
    case 'WATCH_HISTORY_CLEARED':
      return 'Wyczyszczono historię oglądania';
    case 'ADDON_PROXY_CREATED':
      return 'Dodano bramkę proxy dodatku';
    case 'ADDON_PROXY_UPDATED':
      return 'Zaktualizowano bramkę proxy';
    case 'ADDON_PROXY_REORDERED':
      return 'Zmieniono kolejność dodatków';
    case 'ADDON_PROXY_DELETED':
      return 'Usunięto bramkę proxy';
    case 'PASSWORD_ROTATED_ON_EXPIRE':
      return 'Rotacja hasła i wylogowanie (wygaśnięcie)';
    case 'PASSWORD_ROTATED_MANUAL':
      return 'Ręczna rotacja hasła i wylogowanie';
    case 'GENERATOR_BATCH_CREATED':
      return 'Wygenerowano rekordy (Account Generator PRO)';
    case 'GENERATOR_RECORDS_CLEARED':
      return 'Wyczyszczono rekordy generatora';
    case 'TORBOX_DUPLICATES_CLEANED':
      return 'Usunięto duplikaty z TorBox';
    case 'TORBOX_LIST_LOCK_UPDATED':
      return 'Zmieniono blokadę czasową listy TorBox';
    case 'JELLYFIN_SERVER_CREATED':
      return 'Dodano serwer Jellyfin';
    case 'JELLYFIN_SERVER_UPDATED':
      return 'Zaktualizowano serwer Jellyfin';
    case 'JELLYFIN_SERVER_DELETED':
      return 'Usunięto serwer Jellyfin';
    default:
      return eventType;
  }
}

export const SUBSCRIPTION_PRESETS = [7, 30, 90, 180, 365] as const;

export const SHORT_DURATION_PRESETS = [
  { label: '15 min', days: 0, hours: 0, minutes: 15 },
  { label: '30 min', days: 0, hours: 0, minutes: 30 },
  { label: '1 godz.', days: 0, hours: 1, minutes: 0 },
  { label: '6 godz.', days: 0, hours: 6, minutes: 0 },
  { label: '12 godz.', days: 0, hours: 12, minutes: 0 },
  { label: '24 godz.', days: 1, hours: 0, minutes: 0 },
] as const;
