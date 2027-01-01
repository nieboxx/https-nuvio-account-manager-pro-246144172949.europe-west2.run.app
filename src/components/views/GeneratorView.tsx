import { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api, ApiError } from '../../lib/api';

interface GeneratedRecord {
  id: string;
  login: string;
  accountId: string;
  password: string;
  createdAt: string;
  savedAccountId?: string;
  allInOneManifestUrl?: string;
  clientPortalUrl?: string;
}

interface GeneratorViewProps {
  onToast: (message: string, tone?: 'info' | 'error') => void;
  onAccountSaved?: () => void;
}

const RECORD_COUNT_OPTIONS = [1, 5, 10, 20, 50, 100];
const PASSWORD_LENGTH_OPTIONS = [12, 16, 20, 24];
const DURATION_OPTIONS = [7, 30, 90, 180, 365];
const DEVICE_LIMIT_OPTIONS = [
  { label: '1 urz.', value: 1 },
  { label: '2 urz.', value: 2 },
  { label: '3 urz.', value: 3 },
  { label: 'Bez limitu', value: 0 },
];

const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%&*-_';
const ALL_CHARS = LOWER + UPPER + DIGITS + SYMBOLS;

function randomIndex(max: number): number {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / max) * max;
  let value = 0;
  do {
    window.crypto.getRandomValues(buf);
    value = buf[0]!;
  } while (value >= limit);
  return value % max;
}

function generateStrongPassword(length: number): string {
  const chars: string[] = [
    LOWER[randomIndex(LOWER.length)]!,
    UPPER[randomIndex(UPPER.length)]!,
    DIGITS[randomIndex(DIGITS.length)]!,
    SYMBOLS[randomIndex(SYMBOLS.length)]!,
  ];
  while (chars.length < length) {
    chars.push(ALL_CHARS[randomIndex(ALL_CHARS.length)]!);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    const tmp = chars[i]!;
    chars[i] = chars[j]!;
    chars[j] = tmp;
  }
  return chars.join('');
}

function randomHex(byteCount: number): string {
  const buf = new Uint8Array(byteCount);
  window.crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function GeneratorView({ onToast, onAccountSaved }: GeneratorViewProps) {
  const [recordCount, setRecordCount] = useState(10);
  const [passwordLength, setPasswordLength] = useState(16);
  const [loginPrefix, setLoginPrefix] = useState('nuvio');
  const [emailDomain, setEmailDomain] = useState('example.invalid');
  const [defaultDurationDays, setDefaultDurationDays] = useState(30);
  const [defaultMaxDevices, setDefaultMaxDevices] = useState(2);

  // Kept strictly in React memory (never persisted in localStorage/sessionStorage)
  const [records, setRecords] = useState<GeneratedRecord[]>([]);
  const [visiblePasswords, setVisiblePasswords] = useState<Record<string, boolean>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  function sanitizePrefix(raw: string): string {
    return raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '')
      .slice(0, 24) || 'klient';
  }

  function sanitizeDomain(raw: string): string {
    return raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9.-]+/g, '')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 48);
  }

  function handleGenerate() {
    const prefix = sanitizePrefix(loginPrefix);
    const domain = sanitizeDomain(emailDomain);
    const nowIso = new Date().toISOString();
    const existingLogins = new Set(records.map((r) => r.login.toLowerCase()));
    const existingCodes = new Set(records.map((r) => r.accountId.toUpperCase()));

    const batch: GeneratedRecord[] = [];
    for (let i = 0; i < recordCount; i++) {
      let login = '';
      let accountId = '';
      for (let attempt = 0; attempt < 20; attempt++) {
        const suffix = randomHex(3);
        const candidateLogin = domain ? `${prefix}_${suffix}@${domain}` : `${prefix}_${suffix}`;
        const candidateCode = `NUV-${randomHex(3).toUpperCase()}`;
        if (!existingLogins.has(candidateLogin.toLowerCase()) && !existingCodes.has(candidateCode)) {
          login = candidateLogin;
          accountId = candidateCode;
          existingLogins.add(candidateLogin.toLowerCase());
          existingCodes.add(candidateCode);
          break;
        }
      }
      if (!login) continue;
      batch.push({
        id: `${Date.now()}-${i}-${randomHex(2)}`,
        login,
        accountId,
        password: generateStrongPassword(passwordLength),
        createdAt: nowIso,
      });
    }

    setRecords((prev) => [...batch, ...prev]);
    setConfirmClear(false);
    onToast(`Wygenerowano ${batch.length} nowych rekordów.`);
  }

  function handleExportCsv() {
    if (records.length === 0) {
      onToast('Brak rekordów do eksportu.', 'error');
      return;
    }
    const header = ['Login / E-mail', 'ID konta', 'Hasło', 'Status w panelu'].map(csvCell).join(',');
    const rows = records.map((r) =>
      [
        r.login,
        r.accountId,
        r.password,
        r.savedAccountId ? 'Zapisane w panelu' : 'Tylko wygenerowane',
      ]
        .map(csvCell)
        .join(','),
    );
    const csv = `\uFEFF${[header, ...rows].join('\r\n')}\r\n`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `nuvio-generator-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    onToast(`Wyeksportowano ${records.length} rekordów do pliku CSV.`);
  }

  async function handleCopy(key: string, text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onToast(`Skopiowano ${label}.`);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      onToast('Nie udało się skopiować automatycznie. Zaznacz tekst ręcznie.', 'error');
    }
  }

  async function handleCopyAll() {
    if (records.length === 0) {
      onToast('Brak rekordów do skopiowania.', 'error');
      return;
    }
    const lines = records.map((r) => `${r.login}\t${r.accountId}\t${r.password}`);
    await handleCopy('all', lines.join('\n'), `${records.length} rekordów`);
  }

  async function handleSaveToPanel(record: GeneratedRecord) {
    if (record.savedAccountId || savingId) return;
    setSavingId(record.id);
    try {
      const res = await api.quickCreateAccount({
        login: record.login,
        accountId: record.accountId,
        password: record.password,
        durationDays: defaultDurationDays,
        maxDevices: defaultMaxDevices,
        notes: 'Utworzone z Generatora danych',
      });
      setRecords((prev) =>
        prev.map((item) =>
          item.id === record.id
            ? {
                ...item,
                savedAccountId: res.account.id,
                allInOneManifestUrl: res.allInOneManifestUrl,
                clientPortalUrl: res.clientPortalUrl,
              }
            : item,
        ),
      );
      onToast(`Zapisano gotowe konto „${record.login}” w panelu z linkiem All-in-One.`);
      onAccountSaved?.();
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się zapisać konta w panelu.',
        'error',
      );
    } finally {
      setSavingId(null);
    }
  }

  function handleClearAll() {
    setRecords([]);
    setVisiblePasswords({});
    setConfirmClear(false);
    onToast('Usunięto wszystkie wygenerowane rekordy.');
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
          Generator danych
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Pomocnik do przygotowania zestawów loginów, identyfikatorów i silnych haseł — z możliwością zapisania wybranych pozycji jako gotowych kont w panelu.
        </p>
      </div>

      {/* Honest limitation card */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-4 sm:p-5 flex items-start gap-3">
        <Info className="w-4 h-4 text-[#60A5FA] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1 text-xs leading-relaxed text-slate-300">
          <div className="font-semibold text-[#E6ECF5]">Ważne ograniczenie</div>
          <p className="text-slate-400">
            Bez oficjalnego API Nuvio i API dostawcy poczty generator nie tworzy zewnętrznych kont w chmurze Nuvio One ani skrzynek e-mail. Adresy z domeną{' '}
            <span className="font-mono font-semibold text-slate-200">example.invalid</span> służą wyłącznie jako przykładowe identyfikatory. Po kliknięciu{' '}
            <strong className="text-slate-200">Zapisz w panelu</strong> rekord staje się prawdziwym kontem w Twoim panelu (z linkiem All-in-One i dostępem do portalu <span className="font-mono text-slate-200">/klient</span>).
          </p>
        </div>
      </section>

      {/* Controls card */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-5">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#60A5FA]" />
          <h2 className="text-sm font-semibold text-[#E6ECF5]">Parametry generowania</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="gen-count" className="block text-xs font-medium text-slate-300 mb-1.5">
              Liczba rekordów
            </label>
            <select
              id="gen-count"
              value={recordCount}
              onChange={(e) => setRecordCount(Number(e.target.value))}
              className="w-full min-h-[42px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
            >
              {RECORD_COUNT_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="gen-pw-len" className="block text-xs font-medium text-slate-300 mb-1.5">
              Długość hasła
            </label>
            <select
              id="gen-pw-len"
              value={passwordLength}
              onChange={(e) => setPasswordLength(Number(e.target.value))}
              className="w-full min-h-[42px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
            >
              {PASSWORD_LENGTH_OPTIONS.map((len) => (
                <option key={len} value={len}>
                  {len} znaków
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="gen-prefix" className="block text-xs font-medium text-slate-300 mb-1.5">
              Prefiks loginu
            </label>
            <input
              id="gen-prefix"
              type="text"
              value={loginPrefix}
              onChange={(e) => setLoginPrefix(e.target.value)}
              placeholder="nuvio"
              maxLength={24}
              className="w-full min-h-[42px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
            />
          </div>

          <div>
            <label htmlFor="gen-domain" className="block text-xs font-medium text-slate-300 mb-1.5">
              Domena (puste = sam login)
            </label>
            <input
              id="gen-domain"
              type="text"
              value={emailDomain}
              onChange={(e) => setEmailDomain(e.target.value)}
              placeholder="example.invalid"
              maxLength={48}
              className="w-full min-h-[42px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
            />
          </div>
        </div>

        <div className="pt-3 border-t border-[#1D2E4E] grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="gen-duration" className="block text-xs font-medium text-slate-400 mb-1.5">
              Domyślny czas przy zapisie do panelu
            </label>
            <select
              id="gen-duration"
              value={defaultDurationDays}
              onChange={(e) => setDefaultDurationDays(Number(e.target.value))}
              className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
            >
              {DURATION_OPTIONS.map((days) => (
                <option key={days} value={days}>
                  {days} dni
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="gen-devices" className="block text-xs font-medium text-slate-400 mb-1.5">
              Domyślny limit urządzeń przy zapisie
            </label>
            <select
              id="gen-devices"
              value={defaultMaxDevices}
              onChange={(e) => setDefaultMaxDevices(Number(e.target.value))}
              className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
            >
              {DEVICE_LIMIT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-2.5 pt-1">
          <button
            type="button"
            onClick={handleGenerate}
            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5"
          >
            <Sparkles className="w-4 h-4" />
            Wygeneruj rekordy
          </button>

          <button
            type="button"
            disabled={records.length === 0}
            onClick={handleExportCsv}
            className="min-h-[42px] px-4 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] disabled:opacity-40 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            Eksportuj CSV
          </button>

          <button
            type="button"
            disabled={records.length === 0}
            onClick={() => void handleCopyAll()}
            className="min-h-[42px] px-4 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] disabled:opacity-40 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5"
          >
            {copiedKey === 'all' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            Kopiuj dane
          </button>

          {!confirmClear ? (
            <button
              type="button"
              disabled={records.length === 0}
              onClick={() => setConfirmClear(true)}
              className="min-h-[42px] px-4 py-2 rounded-lg bg-red-950/50 border border-red-800/70 hover:bg-red-950/80 disabled:opacity-40 text-xs font-semibold text-red-200 inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-4 h-4" />
              Usuń wszystkie rekordy
            </button>
          ) : (
            <div className="flex items-center gap-2 rounded-lg bg-red-950/40 border border-red-800/70 px-3 py-1.5">
              <span className="text-xs text-red-200">Na pewno wyczyścić listę?</span>
              <button
                type="button"
                onClick={handleClearAll}
                className="min-h-[30px] px-2.5 rounded bg-red-600 hover:bg-red-500 text-[11px] font-semibold text-white"
              >
                Tak, usuń
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="min-h-[30px] px-2.5 rounded border border-[#1D2E4E] text-[11px] text-slate-200 hover:bg-[#101A2E]"
              >
                Anuluj
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Generated records list */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#60A5FA]" />
            Wygenerowane rekordy ({records.length})
          </h2>
          {records.length > 0 && (
            <span className="text-[11px] text-slate-500">
              Dane są trzymane wyłącznie w pamięci tej karty — zapisz je lub wyeksportuj przed odświeżeniem.
            </span>
          )}
        </div>

        {records.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-slate-500">
            Brak rekordów. Wybierz liczbę oraz długość hasła i kliknij <strong className="text-slate-300">Wygeneruj rekordy</strong>.
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {records.map((rec) => {
              const showPw = Boolean(visiblePasswords[rec.id]);
              return (
                <div
                  key={rec.id}
                  className="px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-[#E6ECF5] break-all">
                        {rec.login}
                      </span>
                      <span className="font-mono text-xs text-slate-400">
                        {rec.accountId}
                      </span>
                      {rec.savedAccountId && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-950/60 border border-emerald-700/70 text-[11px] font-semibold text-emerald-200">
                          Zapisane w panelu
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-slate-500">Hasło:</span>
                      <code className="font-mono text-[#93C5FD] select-all">
                        {showPw ? rec.password : '•'.repeat(Math.min(rec.password.length, 16))}
                      </code>
                      <button
                        type="button"
                        onClick={() =>
                          setVisiblePasswords((prev) => ({ ...prev, [rec.id]: !prev[rec.id] }))
                        }
                        aria-label={showPw ? 'Ukryj hasło' : 'Pokaż hasło'}
                        className="text-slate-400 hover:text-[#E6ECF5] p-1"
                      >
                        {showPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy(`pw-${rec.id}`, rec.password, 'hasło')
                        }
                        className="text-slate-400 hover:text-[#93C5FD] text-[11px] inline-flex items-center gap-1"
                      >
                        {copiedKey === `pw-${rec.id}` ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        Kopiuj
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {rec.allInOneManifestUrl ? (
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy(
                            `link-${rec.id}`,
                            rec.allInOneManifestUrl!,
                            'link All-in-One',
                          )
                        }
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] inline-flex items-center gap-1.5"
                      >
                        {copiedKey === `link-${rec.id}` ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        Kopiuj link Nuvio
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={savingId === rec.id}
                        onClick={() => void handleSaveToPanel(rec)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white inline-flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {savingId === rec.id ? 'Zapisywanie...' : 'Zapisz w panelu'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setRecords((prev) => prev.filter((item) => item.id !== rec.id))}
                      aria-label={`Usuń rekord ${rec.login}`}
                      className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-red-900/60 hover:bg-red-950/40 text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
