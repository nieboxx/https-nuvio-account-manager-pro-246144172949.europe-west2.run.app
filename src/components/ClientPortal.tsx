import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { Countdown } from './Countdown';
import { formatDatePl } from '../lib/format';

interface ClientPortalData {
  account: {
    id: string;
    login: string;
    accountId: string;
    status: string;
    startDate: string;
    endDate: string;
    durationDays: number;
  };
  activeDevices: number;
  maxDevices: number;
  canUseAddon: boolean;
  hasActiveLink: boolean;
  canRevealLink: boolean;
  tokenPrefix: string | null;
  allInOneManifestUrl: string | null;
  manifestUrl: string | null;
  webdavManifestUrl: string | null;
  effectiveBaseUrl: string;
  isPrivatePreviewHost: boolean;
  serverTime: string;
}

interface ClientLoginResponse extends ClientPortalData {
  token: string;
  expiresAt: string;
}

function getStatusBadge(status: string) {
  if (status === 'active') {
    return {
      label: 'Aktywne',
      className: 'bg-emerald-950/60 border-emerald-700/70 text-emerald-200',
    };
  }
  if (status === 'expired') {
    return {
      label: 'Wygasłe',
      className: 'bg-amber-950/60 border-amber-700/70 text-amber-200',
    };
  }
  return {
    label: 'Zablokowane',
    className: 'bg-red-950/60 border-red-700/70 text-red-200',
  };
}

function toStremioUrl(manifestUrl: string): string | null {
  try {
    const parsed = new URL(manifestUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return `stremio://${parsed.host}${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

export function ClientPortal() {
  // Held strictly in React memory (never persisted in localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [data, setData] = useState<ClientPortalData | null>(null);

  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const clockOffsetRef = useRef(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const syncServerClock = useCallback((serverTimeIso: string) => {
    const serverMs = Date.parse(serverTimeIso);
    if (!Number.isNaN(serverMs)) {
      clockOffsetRef.current = serverMs - Date.now();
      setNowMs(serverMs);
    }
  }, []);

  useEffect(() => {
    if (!data) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now() + clockOffsetRef.current);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [data]);

  async function handleLogin(event: FormEvent) {
    event.preventDefault();
    setError('');
    setNotice('');

    if (!login.trim() || !password) {
      setError('Podaj login i hasło konta.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/client/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: login.trim(), password }),
      });
      const payload = (await response.json().catch(() => ({}))) as Partial<ClientLoginResponse> & {
        error?: string;
      };
      if (!response.ok || !payload.token || !payload.account) {
        setError(payload.error || 'Nieprawidłowy login lub hasło.');
        return;
      }

      setPassword('');
      setToken(payload.token);
      setData(payload as ClientPortalData);
      syncServerClock(payload.serverTime || new Date().toISOString());
    } catch {
      setError('Błąd połączenia z serwerem. Spróbuj ponownie.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRefresh() {
    if (!token) return;
    setError('');
    setNotice('');
    setRefreshing(true);
    try {
      const response = await fetch('/api/client/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const payload = (await response.json().catch(() => ({}))) as Partial<ClientPortalData> & {
        error?: string;
      };
      if (response.status === 401) {
        setToken(null);
        setData(null);
        setError(payload.error || 'Sesja wygasła. Zaloguj się ponownie.');
        return;
      }
      if (!response.ok || !payload.account) {
        setError(payload.error || 'Nie udało się odświeżyć danych konta.');
        return;
      }
      setData(payload as ClientPortalData);
      syncServerClock(payload.serverTime || new Date().toISOString());
    } catch {
      setError('Błąd połączenia z serwerem.');
    } finally {
      setRefreshing(false);
    }
  }

  async function handleRotateLink() {
    if (!token) return;
    setError('');
    setNotice('');
    setRotating(true);
    try {
      const response = await fetch('/api/client/addon-link/rotate', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      const payload = (await response.json().catch(() => ({}))) as Partial<
        ClientPortalData & { revokedCount?: number; error?: string }
      >;
      if (response.status === 401) {
        setToken(null);
        setData(null);
        setError(payload.error || 'Sesja wygasła. Zaloguj się ponownie.');
        return;
      }
      if (!response.ok || !payload.account) {
        setError(payload.error || 'Nie udało się wygenerować nowego linku.');
        return;
      }
      setData(payload as ClientPortalData);
      syncServerClock(payload.serverTime || new Date().toISOString());
      setConfirmRotate(false);
      setNotice('Wygenerowano nowy link All-in-One. Poprzednie linki przestały działać.');
    } catch {
      setError('Błąd połączenia z serwerem.');
    } finally {
      setRotating(false);
    }
  }

  async function copyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2200);
    } catch {
      setError('Nie udało się skopiować automatycznie. Zaznacz link ręcznie.');
    }
  }

  function handleLogout() {
    setToken(null);
    setData(null);
    setPassword('');
    setConfirmRotate(false);
    setError('');
    setNotice('');
  }

  if (!data || !token) {
    return (
      <div className="min-h-screen bg-[#060A12] text-[#E6ECF5] flex flex-col justify-center items-center px-5 py-10">
        <div className="w-full max-w-[420px]">
          <div className="mb-8 flex justify-center sm:justify-start">
            <BrandMark />
          </div>

          <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-6 sm:p-7 space-y-5">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-[#60A5FA] mb-2">
                <KeyRound className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Panel klienta</span>
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-[#E6ECF5]">
                Zaloguj się do swojego konta
              </h1>
              <p className="mt-2 text-xs text-slate-400 leading-relaxed">
                Wpisz login i hasło otrzymane od administratora, aby sprawdzić ważność abonamentu
                oraz pobrać swój link dodatku do aplikacji Nuvio.
              </p>
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-lg bg-red-950/50 border border-red-800/70 px-3.5 py-2.5 text-xs text-red-200 leading-relaxed"
              >
                {error}
              </div>
            )}

            <form onSubmit={(e) => void handleLogin(e)} className="space-y-3.5">
              <div>
                <label
                  htmlFor="client-login"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Login
                </label>
                <input
                  id="client-login"
                  type="text"
                  autoComplete="username"
                  value={login}
                  onChange={(e) => setLogin(e.target.value)}
                  disabled={submitting}
                  placeholder="np. klient_1234"
                  maxLength={100}
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#060A12] border border-[#1D2E4E] focus:border-[#3B82F6] focus:outline-none text-sm text-[#E6ECF5] placeholder:text-slate-500"
                />
              </div>

              <div>
                <label
                  htmlFor="client-password"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Hasło
                </label>
                <input
                  id="client-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                  placeholder="Wpisz hasło"
                  maxLength={200}
                  className="w-full min-h-[44px] px-3.5 py-2.5 rounded-lg bg-[#060A12] border border-[#1D2E4E] focus:border-[#3B82F6] focus:outline-none text-sm text-[#E6ECF5] placeholder:text-slate-500"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[46px] px-4 py-2.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 disabled:cursor-not-allowed text-sm font-semibold text-white transition-colors"
              >
                {submitting ? 'Logowanie...' : 'Zaloguj się'}
              </button>
            </form>

            <div className="pt-3 border-t border-[#1D2E4E] flex items-center justify-between gap-2 text-xs">
              <a
                href="/"
                className="text-slate-400 hover:text-[#93C5FD] transition-colors inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                Panel administratora
              </a>
              <span className="text-slate-500">Nuvio Portal</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const badge = getStatusBadge(data.account.status);
  const stremioHref =
    data.canUseAddon && data.allInOneManifestUrl ? toStremioUrl(data.allInOneManifestUrl) : null;

  return (
    <div className="min-h-screen bg-[#060A12] text-[#E6ECF5]">
      <header className="border-b border-[#1D2E4E] bg-[#09101D]">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <BrandMark />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Odśwież</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" />
              Wyloguj
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
              Twoje konto: <span className="font-mono text-[#93C5FD]">{data.account.login}</span>
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              ID konta: <span className="font-mono text-slate-300">{data.account.accountId}</span>
            </p>
          </div>
          <span
            className={`px-3 py-1 rounded-full border text-xs font-semibold ${badge.className}`}
          >
            {badge.label}
          </span>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-xs text-red-200"
          >
            {error}
          </div>
        )}

        {notice && (
          <div className="rounded-lg bg-emerald-950/40 border border-emerald-700/60 px-4 py-3 text-xs text-emerald-200">
            {notice}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-4">
            <div className="text-xs text-slate-400 mb-1">Pozostały czas</div>
            <div className="text-sm font-mono font-semibold text-[#E6ECF5]">
              <Countdown
                endDate={data.account.endDate}
                status={
                  data.account.status === 'active' ||
                  data.account.status === 'expired' ||
                  data.account.status === 'suspended'
                    ? data.account.status
                    : 'expired'
                }
                nowMs={nowMs}
              />
            </div>
          </div>

          <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-4">
            <div className="text-xs text-slate-400 mb-1">Ważne do</div>
            <div className="text-sm font-mono font-semibold text-[#E6ECF5]">
              {formatDatePl(data.account.endDate)}
            </div>
          </div>

          <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-4">
            <div className="text-xs text-slate-400 mb-1 flex items-center gap-1.5">
              <Smartphone className="w-3.5 h-3.5 text-[#60A5FA]" />
              Aktywne urządzenia
            </div>
            <div className="text-sm font-mono font-semibold text-[#E6ECF5]">
              {data.activeDevices} / {data.maxDevices > 0 ? data.maxDevices : '∞'}
            </div>
          </div>
        </div>

        {!data.canUseAddon ? (
          <section className="rounded-xl bg-[#0B1323] border border-amber-700/60 p-5 space-y-2">
            <h2 className="text-sm font-semibold text-amber-200">
              {data.account.status === 'expired'
                ? 'Twój abonament wygasł'
                : 'Twoje konto zostało tymczasowo zablokowane'}
            </h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              Dostęp do linku dodatku Nuvio jest obecnie wstrzymany. Skontaktuj się z
              administratorem, aby przedłużyć lub odblokować konto.
            </p>
          </section>
        ) : (
          <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#60A5FA]" />
                Twój link dodatku All-in-One (Nuvio)
              </h2>
              {data.tokenPrefix && (
                <span className="text-[11px] font-mono text-slate-500">
                  Prefiks: {data.tokenPrefix}...
                </span>
              )}
            </div>

            {data.isPrivatePreviewHost && (
              <div className="rounded-lg bg-amber-950/40 border border-amber-700/60 p-3 text-xs text-amber-200 leading-relaxed">
                Uwaga: otwierasz panel z prywatnego adresu testowego. Aby link działał w aplikacji
                Nuvio na TV/telefonie, otwórz panel przez publiczny adres HTTPS serwera.
              </div>
            )}

            {data.canRevealLink && data.allInOneManifestUrl ? (
              <div className="space-y-3">
                <div className="rounded-lg bg-[#060A12] border border-[#2563EB]/60 p-3">
                  <code className="block font-mono text-xs text-[#93C5FD] break-all select-all">
                    {data.allInOneManifestUrl}
                  </code>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void copyText('all', data.allInOneManifestUrl!)}
                    className="min-h-[40px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5"
                  >
                    {copiedKey === 'all' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedKey === 'all' ? 'Skopiowano link' : 'Kopiuj link All-in-One'}
                  </button>
                  {stremioHref && (
                    <a
                      href={stremioHref}
                      className="min-h-[40px] px-4 py-2 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] inline-flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Otwórz w Nuvio / Stremio
                    </a>
                  )}
                </div>
                <p className="text-[11px] text-slate-500">
                  Nie udostępniaj tego linku innym osobom — jest przypisany wyłącznie do Twojego
                  konta i limitu urządzeń.
                </p>
              </div>
            ) : (
              <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3.5 text-xs text-slate-300 leading-relaxed">
                Twój dotychczasowy link został utworzony przed włączeniem bezpiecznego podglądu w
                panelu klienta. Kliknij poniżej, aby wygenerować nowy link gotowy do skopiowania.
              </div>
            )}

            <div className="pt-3 border-t border-[#1D2E4E]">
              {!confirmRotate ? (
                <button
                  type="button"
                  onClick={() => setConfirmRotate(true)}
                  className="min-h-[38px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-300 inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {data.canRevealLink ? 'Wygeneruj nowy link (zmień token)' : 'Wygeneruj nowy link'}
                </button>
              ) : (
                <div className="rounded-lg bg-[#060A12] border border-amber-700/60 p-3.5 space-y-2.5">
                  <p className="text-xs text-amber-100 leading-relaxed">
                    Czy na pewno wygenerować nowy link? Poprzedni link przestanie działać na
                    urządzeniach, na których był wcześniej wklejony.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={rotating}
                      onClick={() => void handleRotateLink()}
                      className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white disabled:opacity-60"
                    >
                      {rotating ? 'Generowanie...' : 'Tak, wygeneruj nowy link'}
                    </button>
                    <button
                      type="button"
                      disabled={rotating}
                      onClick={() => setConfirmRotate(false)}
                      className="min-h-[36px] px-3.5 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-300"
                    >
                      Anuluj
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-2.5">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">Jak zainstalować w Nuvio</h2>
          <ol className="list-decimal list-inside space-y-1.5 text-xs text-slate-300 leading-relaxed">
            <li>Skopiuj powyższy link dodatku All-in-One.</li>
            <li>Otwórz aplikację Nuvio i wejdź w Ustawienia → Dodatki (Addons) → Dodaj dodatek.</li>
            <li>Wklej skopiowany link, zatwierdź i poczekaj chwilę na załadowanie katalogów.</li>
          </ol>
        </section>
      </main>
    </div>
  );
}
