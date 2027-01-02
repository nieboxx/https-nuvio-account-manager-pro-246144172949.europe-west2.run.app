import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { GeneratorRecordItem, GeneratorRecordStatus } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';

interface GeneratorViewProps {
  onToast: (message: string, tone?: 'info' | 'error') => void;
  onAccountSaved?: () => void;
}

const PASSWORD_LENGTH_OPTIONS = [12, 16, 20, 24, 32];
const DURATION_OPTIONS = [7, 30, 90, 180, 365];
const DEVICE_LIMIT_OPTIONS = [
  { label: '1 urz.', value: 1 },
  { label: '2 urz.', value: 2 },
  { label: '3 urz.', value: 3 },
  { label: 'Bez limitu', value: 0 },
];

const STATUS_OPTIONS: Array<{ value: GeneratorRecordStatus; label: string }> = [
  { value: 'pending', label: 'Do rejestracji' },
  { value: 'created', label: 'Utworzone' },
  { value: 'inactive', label: 'Nieaktywne' },
];

function getStatusBadgeClass(status: GeneratorRecordStatus): string {
  if (status === 'created') {
    return 'bg-emerald-950/60 border-emerald-700/70 text-emerald-200';
  }
  if (status === 'inactive') {
    return 'bg-slate-900/80 border-slate-700 text-slate-300';
  }
  return 'bg-amber-950/50 border-amber-700/60 text-amber-200';
}

export function GeneratorView({ onToast, onAccountSaved }: GeneratorViewProps) {
  const [passwordLength, setPasswordLength] = useState(16);
  const [loginPrefix, setLoginPrefix] = useState('nuvio');
  const [emailDomain, setEmailDomain] = useState('');
  const [defaultDurationDays, setDefaultDurationDays] = useState(30);
  const [defaultMaxDevices, setDefaultMaxDevices] = useState(2);

  const [records, setRecords] = useState<GeneratorRecordItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | GeneratorRecordStatus>('all');
  const [error, setError] = useState('');

  const [visiblePasswords, setVisiblePasswords] = useState<Record<string, boolean>>({});
  const [emailDrafts, setEmailDrafts] = useState<Record<string, string>>({});
  const [savingEmailId, setSavingEmailId] = useState<string | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [savingPanelId, setSavingPanelId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [generatedLinks, setGeneratedLinks] = useState<Record<string, string>>({});

  const syncEmailDrafts = useCallback((list: GeneratorRecordItem[]) => {
    setEmailDrafts((prev) => {
      const next: Record<string, string> = {};
      for (const rec of list) {
        next[rec.id] = prev[rec.id] !== undefined ? prev[rec.id]! : rec.email;
      }
      return next;
    });
  }, []);

  const loadRecords = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.getGeneratorRecords();
      setRecords(res.records);
      setEmailDrafts(
        Object.fromEntries(res.records.map((item) => [item.id, item.email])),
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Nie udało się pobrać listy wygenerowanych rekordów.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  async function handleGenerateBatch() {
    if (generating) return;
    setGenerating(true);
    setError('');
    try {
      const res = await api.generateGeneratorRecords({
        count: 10,
        passwordLength,
        prefix: loginPrefix.trim() || 'nuvio',
        emailDomain: emailDomain.trim(),
      });
      setRecords(res.records);
      syncEmailDrafts(res.records);
      setConfirmClear(false);
      onToast(`Wygenerowano ${res.createdCount} nowych zestawów kont i zapisano w bazie.`);
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : 'Nie udało się wygenerować rekordów.';
      setError(msg);
      onToast(msg, 'error');
    } finally {
      setGenerating(false);
    }
  }

  async function handleSaveEmail(rec: GeneratorRecordItem) {
    const draft = (emailDrafts[rec.id] ?? '').trim();
    if (draft === rec.email) return;
    setSavingEmailId(rec.id);
    try {
      const res = await api.updateGeneratorRecord(rec.id, { email: draft });
      setRecords((prev) =>
        prev.map((item) => (item.id === rec.id ? res.record : item)),
      );
      setEmailDrafts((prev) => ({ ...prev, [rec.id]: res.record.email }));
      onToast(`Zapisano adres e-mail dla ${rec.login}.`);
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się zapisać adresu e-mail.',
        'error',
      );
      setEmailDrafts((prev) => ({ ...prev, [rec.id]: rec.email }));
    } finally {
      setSavingEmailId(null);
    }
  }

  async function handleStatusChange(rec: GeneratorRecordItem, nextStatus: GeneratorRecordStatus) {
    if (nextStatus === rec.status) return;
    setUpdatingStatusId(rec.id);
    try {
      const res = await api.updateGeneratorRecord(rec.id, { status: nextStatus });
      setRecords((prev) =>
        prev.map((item) => (item.id === rec.id ? res.record : item)),
      );
      const label = STATUS_OPTIONS.find((s) => s.value === nextStatus)?.label ?? nextStatus;
      onToast(`Zmieniono status ${rec.login} na „${label}”.`);
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się zmienić statusu rekordu.',
        'error',
      );
    } finally {
      setUpdatingStatusId(null);
    }
  }

  async function handleDeleteSingle(rec: GeneratorRecordItem) {
    setDeletingId(rec.id);
    try {
      await api.deleteGeneratorRecord(rec.id);
      setRecords((prev) => prev.filter((item) => item.id !== rec.id));
      onToast(`Usunięto rekord ${rec.login}.`);
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się usunąć rekordu.',
        'error',
      );
    } finally {
      setDeletingId(null);
    }
  }

  async function handleClearAll() {
    setClearingAll(true);
    try {
      const res = await api.deleteAllGeneratorRecords();
      setRecords([]);
      setEmailDrafts({});
      setVisiblePasswords({});
      setConfirmClear(false);
      onToast(`Usunięto wszystkie rekordy (${res.deletedCount}).`);
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się usunąć wszystkich rekordów.',
        'error',
      );
    } finally {
      setClearingAll(false);
    }
  }

  async function handleExportCsv() {
    if (records.length === 0) {
      onToast('Brak rekordów do eksportu.', 'error');
      return;
    }
    setExporting(true);
    try {
      await api.exportGeneratorCsv();
      onToast(`Wyeksportowano ${records.length} rekordów do pliku CSV.`);
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Eksport CSV nie powiódł się.',
        'error',
      );
    } finally {
      setExporting(false);
    }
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

  async function handleSaveToPanel(rec: GeneratorRecordItem) {
    if (rec.savedAccountRefId || savingPanelId) return;
    setSavingPanelId(rec.id);
    try {
      const loginToUse = (emailDrafts[rec.id] ?? rec.email).trim() || rec.login;
      const created = await api.quickCreateAccount({
        login: loginToUse,
        accountId: rec.accountId,
        password: rec.password,
        durationDays: defaultDurationDays,
        maxDevices: defaultMaxDevices,
        notes: 'Zapisano z Account Generator PRO',
      });
      const updated = await api.updateGeneratorRecord(rec.id, {
        status: 'created',
        savedAccountRefId: created.account.id,
      });
      setRecords((prev) =>
        prev.map((item) => (item.id === rec.id ? updated.record : item)),
      );
      setGeneratedLinks((prev) => ({
        ...prev,
        [rec.id]: created.allInOneManifestUrl,
      }));
      onToast(`Zapisano konto „${loginToUse}” w panelu z linkiem All-in-One.`);
      onAccountSaved?.();
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : 'Nie udało się zapisać konta w panelu.',
        'error',
      );
    } finally {
      setSavingPanelId(null);
    }
  }

  const counts = {
    all: records.length,
    pending: records.filter((r) => r.status === 'pending').length,
    created: records.filter((r) => r.status === 'created').length,
    inactive: records.filter((r) => r.status === 'inactive').length,
  };

  const visibleRecords =
    statusFilter === 'all' ? records : records.filter((r) => r.status === statusFilter);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
            Account Generator PRO
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Jednorazowe generowanie 10 unikalnych zestawów loginów i silnych haseł z szyfrowanym zapisem w bazie, edycją e-maila, zmianą statusów i eksportem CSV.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadRecords()}
          disabled={loading}
          className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center justify-center gap-1.5 self-start sm:self-center shrink-0 disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          Odśwież listę
        </button>
      </div>

      {/* Honest limitation card */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-4 sm:p-5 flex items-start gap-3">
        <Info className="w-4 h-4 text-[#60A5FA] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1 text-xs leading-relaxed text-slate-300">
          <div className="font-semibold text-[#E6ECF5]">Informacja o bezpieczeństwie i działaniu</div>
          <p className="text-slate-400">
            Moduł nie zakłada fikcyjnych kont w zewnętrznej chmurze Nuvio One ani fałszywych skrzynek e-mail. Każdy wygenerowany zestaw jest zapisywany bezpiecznie (hasła szyfrowane AES-256-GCM w bazie) ze statusem <strong className="text-slate-200">Do rejestracji</strong>, gotowy do ręcznej rejestracji lub zapisania w tym panelu przyciskiem <strong className="text-slate-200">Zapisz w panelu</strong>.
          </p>
        </div>
      </section>

      {error && (
        <div className="rounded-xl bg-red-950/40 border border-red-800/70 px-4 py-3 text-xs text-red-200">
          {error}
        </div>
      )}

      {/* Generator controls */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-4 sm:p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#60A5FA]" />
            <h2 className="text-sm font-semibold text-[#E6ECF5]">Parametry partii (10 kont)</h2>
          </div>
          <span className="text-xs font-mono text-slate-400">
            Stały rozmiar partii: 10 zestawów
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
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
            <label htmlFor="gen-domain" className="block text-xs font-medium text-slate-300 mb-1.5">
              Domena e-mail (opcjonalnie)
            </label>
            <input
              id="gen-domain"
              type="text"
              value={emailDomain}
              onChange={(e) => setEmailDomain(e.target.value)}
              placeholder="np. twojadomena.pl (puste = uzupełnisz ręcznie)"
              maxLength={64}
              className="w-full min-h-[42px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
            />
          </div>
        </div>

        <div className="pt-3 border-t border-[#1D2E4E] grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="gen-duration" className="block text-xs font-medium text-slate-400 mb-1.5">
              Domyślny okres przy zapisie do panelu
            </label>
            <select
              id="gen-duration"
              value={defaultDurationDays}
              onChange={(e) => setDefaultDurationDays(Number(e.target.value))}
              className="w-full min-h-[40px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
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
              className="w-full min-h-[40px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] focus:outline-none focus:border-[#2563EB]"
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
            disabled={generating}
            onClick={() => void handleGenerateBatch()}
            className="min-h-[42px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white inline-flex items-center gap-1.5"
          >
            <Sparkles className="w-4 h-4" />
            {generating ? 'Generowanie...' : 'Wygeneruj 10 kont'}
          </button>

          <button
            type="button"
            disabled={records.length === 0 || exporting}
            onClick={() => void handleExportCsv()}
            className="min-h-[42px] px-4 py-2 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] disabled:opacity-40 text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            {exporting ? 'Eksportowanie...' : 'Eksportuj CSV'}
          </button>

          {!confirmClear ? (
            <button
              type="button"
              disabled={records.length === 0 || clearingAll}
              onClick={() => setConfirmClear(true)}
              className="min-h-[42px] px-4 py-2 rounded-lg bg-red-950/50 border border-red-800/70 hover:bg-red-950/80 disabled:opacity-40 text-xs font-semibold text-red-200 inline-flex items-center gap-1.5"
            >
              <Trash2 className="w-4 h-4" />
              Usuń wszystkie
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-red-950/40 border border-red-800/70 px-3 py-1.5">
              <span className="text-xs text-red-200">
                Usunąć wszystkie rekordy ({records.length})?
              </span>
              <button
                type="button"
                disabled={clearingAll}
                onClick={() => void handleClearAll()}
                className="min-h-[32px] px-3 rounded bg-red-600 hover:bg-red-500 disabled:opacity-60 text-[11px] font-semibold text-white"
              >
                {clearingAll ? 'Usuwanie...' : 'Tak, usuń'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="min-h-[32px] px-3 rounded border border-[#1D2E4E] text-[11px] text-slate-200 hover:bg-[#101A2E]"
              >
                Anuluj
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Filter bar + summary */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-4 sm:px-5 py-4 border-b border-[#1D2E4E] flex flex-col md:flex-row md:items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-[#E6ECF5] flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#60A5FA]" />
            Zapisane rekordy ({visibleRecords.length} z {counts.all})
          </h2>

          <div className="flex flex-wrap gap-1.5 text-xs">
            {(
              [
                { id: 'all', label: `Wszystkie (${counts.all})` },
                { id: 'pending', label: `Do rejestracji (${counts.pending})` },
                { id: 'created', label: `Utworzone (${counts.created})` },
                { id: 'inactive', label: `Nieaktywne (${counts.inactive})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`min-h-[34px] px-3 rounded-lg border text-xs font-medium transition-colors ${
                  statusFilter === tab.id
                    ? 'bg-[#12203B] border-[#2563EB] text-white'
                    : 'bg-[#060A12] border-[#1D2E4E] text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="px-5 py-10 text-center text-xs text-slate-400">
            Wczytywanie rekordów z bazy danych...
          </div>
        ) : visibleRecords.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-slate-500">
            {records.length === 0
              ? 'Brak wygenerowanych rekordów. Kliknij „Wygeneruj 10 kont”, aby utworzyć nową partię.'
              : 'Brak rekordów dla wybranego statusu.'}
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {visibleRecords.map((rec) => {
              const showPw = Boolean(visiblePasswords[rec.id]);
              const emailVal = emailDrafts[rec.id] ?? rec.email;
              const emailDirty = emailVal.trim() !== rec.email;
              const manifestUrl = generatedLinks[rec.id];

              return (
                <div key={rec.id} className="p-4 sm:px-5 space-y-3">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold text-[#E6ECF5] break-all">
                          {rec.login}
                        </span>
                        <span className="font-mono text-xs text-slate-400">
                          {rec.accountId}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${getStatusBadgeClass(rec.status)}`}
                        >
                          {STATUS_OPTIONS.find((s) => s.value === rec.status)?.label}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopy(`login-${rec.id}`, rec.login, 'login')}
                          aria-label={`Kopiuj login ${rec.login}`}
                          className="text-slate-400 hover:text-[#93C5FD] text-[11px] inline-flex items-center gap-1"
                        >
                          {copiedKey === `login-${rec.id}` ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          Kopiuj login
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-slate-500">Hasło:</span>
                        <code className="font-mono text-[#93C5FD] select-all break-all">
                          {showPw ? rec.password : '•'.repeat(Math.min(rec.password.length || 16, 16))}
                        </code>
                        <button
                          type="button"
                          onClick={() =>
                            setVisiblePasswords((prev) => ({
                              ...prev,
                              [rec.id]: !prev[rec.id],
                            }))
                          }
                          aria-label={showPw ? 'Ukryj hasło' : 'Pokaż hasło'}
                          className="p-1.5 rounded text-slate-400 hover:text-[#E6ECF5]"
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
                        <span className="text-[11px] text-slate-500">
                          · {formatDateTimePl(rec.createdAt)}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <select
                        aria-label={`Status rekordu ${rec.login}`}
                        value={rec.status}
                        disabled={updatingStatusId === rec.id}
                        onChange={(e) =>
                          void handleStatusChange(rec, e.target.value as GeneratorRecordStatus)
                        }
                        className="min-h-[38px] px-2.5 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-medium text-[#E6ECF5] focus:outline-none focus:border-[#2563EB] disabled:opacity-60"
                      >
                        {STATUS_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>

                      {manifestUrl ? (
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopy(`link-${rec.id}`, manifestUrl, 'link All-in-One')
                          }
                          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] inline-flex items-center gap-1.5"
                        >
                          {copiedKey === `link-${rec.id}` ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          Kopiuj link
                        </button>
                      ) : !rec.savedAccountRefId ? (
                        <button
                          type="button"
                          disabled={savingPanelId === rec.id}
                          onClick={() => void handleSaveToPanel(rec)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white inline-flex items-center gap-1.5"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          {savingPanelId === rec.id ? 'Zapisywanie...' : 'Zapisz w panelu'}
                        </button>
                      ) : (
                        <span className="min-h-[38px] px-3 rounded-lg border border-emerald-800/70 bg-emerald-950/40 text-xs font-medium text-emerald-200 inline-flex items-center">
                          W panelu
                        </span>
                      )}

                      <button
                        type="button"
                        disabled={deletingId === rec.id}
                        onClick={() => void handleDeleteSingle(rec)}
                        aria-label={`Usuń rekord ${rec.login}`}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg border border-red-900/60 hover:bg-red-950/40 disabled:opacity-50 text-red-400 inline-flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Editable email row */}
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                    <label
                      htmlFor={`gen-email-${rec.id}`}
                      className="text-[11px] font-medium text-slate-400 sm:w-20 shrink-0"
                    >
                      E-mail:
                    </label>
                    <input
                      id={`gen-email-${rec.id}`}
                      type="email"
                      value={emailVal}
                      onChange={(e) =>
                        setEmailDrafts((prev) => ({ ...prev, [rec.id]: e.target.value }))
                      }
                      onBlur={() => void handleSaveEmail(rec)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleSaveEmail(rec);
                        }
                      }}
                      placeholder="Opcjonalnie wpisz adres e-mail..."
                      className="flex-1 min-w-0 min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
                    />
                    {emailDirty && (
                      <button
                        type="button"
                        disabled={savingEmailId === rec.id}
                        onClick={() => void handleSaveEmail(rec)}
                        className="min-h-[38px] px-3 rounded-lg bg-[#12203B] border border-[#2563EB] hover:bg-[#192D54] disabled:opacity-60 text-xs font-semibold text-[#93C5FD] shrink-0"
                      >
                        {savingEmailId === rec.id ? 'Zapisywanie...' : 'Zapisz e-mail'}
                      </button>
                    )}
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
