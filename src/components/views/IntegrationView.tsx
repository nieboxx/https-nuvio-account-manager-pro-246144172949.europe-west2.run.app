import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { Account, AuditLog, NuvioAdapterInfo, NuvioIntegrationMode } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl, getEventTypeLabel, getIntegrationLabel } from '../../lib/format';

interface IntegrationViewProps {
  onSelectAccount: (account: Account) => void;
  onToast?: (message: string, tone?: 'info' | 'error') => void;
}

const MODE_OPTIONS: Array<{
  id: NuvioIntegrationMode;
  title: string;
  subtitle: string;
}> = [
  {
    id: 'disabled',
    title: 'Wyłączona',
    subtitle: 'Wygasłe konta oznaczane lokalnie do blokady ręcznej.',
  },
  {
    id: 'supabase_admin',
    title: 'Nuvio TV / Supabase Admin API',
    subtitle: 'Endpointy /auth/v1/admin/users z kluczem Service Role.',
  },
  {
    id: 'custom_http',
    title: 'Własny Webhook HTTP',
    subtitle: 'Podpisane zdarzenia POST (HMAC-SHA256) na Twój serwer.',
  },
];

export function IntegrationView({ onSelectAccount, onToast }: IntegrationViewProps) {
  const [info, setInfo] = useState<NuvioAdapterInfo | null>(null);
  const [pendingAccounts, setPendingAccounts] = useState<Account[]>([]);
  const [recentEvents, setRecentEvents] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Form state
  const [mode, setMode] = useState<NuvioIntegrationMode>('disabled');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [webhookSecretInput, setWebhookSecretInput] = useState('');
  const [clearWebhookSecret, setClearWebhookSecret] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState(8000);
  const [blockOnExpire, setBlockOnExpire] = useState(true);
  const [unblockOnRenew, setUnblockOnRenew] = useState(true);
  const [rotatePasswordOnExpire, setRotatePasswordOnExpire] = useState(false);
  const [revokeAddonOnExpire, setRevokeAddonOnExpire] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const [testResult, setTestResult] = useState<{
    reachable: boolean;
    httpStatus?: number;
    latencyMs?: number;
    message: string;
    checkedAt: string;
  } | null>(null);

  function hydrateForm(next: NuvioAdapterInfo) {
    const normalizedMode: NuvioIntegrationMode =
      next.mode === 'misconfigured' ? (next.baseUrl ? 'supabase_admin' : 'disabled') : next.mode;
    setMode(normalizedMode);
    setBaseUrl(next.baseUrl || '');
    setTimeoutMs(next.timeoutMs || 8000);
    setBlockOnExpire(next.blockOnExpire);
    setUnblockOnRenew(next.unblockOnRenew);
    setRotatePasswordOnExpire(Boolean(next.rotatePasswordOnExpire));
    setRevokeAddonOnExpire(Boolean(next.revokeAddonOnExpire));
    setApiKeyInput('');
    setWebhookSecretInput('');
    setClearApiKey(false);
    setClearWebhookSecret(false);
  }

  async function loadIntegration() {
    setLoading(true);
    setError('');
    try {
      const res = await api.getNuvioIntegration();
      setInfo(res.integration);
      setPendingAccounts(res.pendingAccounts);
      setRecentEvents(res.recentEvents);
      hydrateForm(res.integration);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać stanu integracji.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadIntegration();
  }, []);

  async function handleSaveConfig(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      const res = await api.saveNuvioConfig({
        mode,
        baseUrl: baseUrl.trim(),
        apiKey: apiKeyInput.trim() || undefined,
        clearApiKey,
        webhookSecret: webhookSecretInput.trim() || undefined,
        clearWebhookSecret,
        timeoutMs,
        blockOnExpire,
        unblockOnRenew,
        rotatePasswordOnExpire,
        revokeAddonOnExpire,
      });
      setInfo(res.integration);
      hydrateForm(res.integration);
      onToast?.(res.message, 'info');
      void loadIntegration();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Nie udało się zapisać konfiguracji.';
      setError(msg);
      onToast?.(msg, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleHealthCheck() {
    setTesting(true);
    setError('');
    try {
      const res = await api.runNuvioHealthCheck();
      setInfo(res.integration);
      setTestResult({
        reachable: res.reachable,
        httpStatus: res.httpStatus,
        latencyMs: res.latencyMs,
        message: res.message,
        checkedAt: res.checkedAt,
      });
      void loadIntegration();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się wykonać testu połączenia.');
    } finally {
      setTesting(false);
    }
  }

  async function handleSyncSingle(account: Account) {
    setSyncingId(account.id);
    setError('');
    try {
      const res = await api.syncNuvioAccount(account.id);
      onToast?.(
        res.executed
          ? `Zsynchronizowano konto ${account.login}.`
          : `${account.login}: ${res.message}`,
        res.executed ? 'info' : 'error'
      );
      void loadIntegration();
    } catch (err) {
      onToast?.(err instanceof ApiError ? err.message : 'Błąd synchronizacji konta.', 'error');
    } finally {
      setSyncingId(null);
    }
  }

  async function handleSyncPending() {
    setSyncingAll(true);
    setError('');
    try {
      const res = await api.syncPendingNuvioAccounts();
      onToast?.(
        `Synchronizacja zbiorcza zakończona: OK ${res.syncedCount}, pozostało/błędy ${res.failedCount}.`,
        res.failedCount > 0 ? 'error' : 'info'
      );
      void loadIntegration();
    } catch (err) {
      onToast?.(err instanceof ApiError ? err.message : 'Błąd synchronizacji zbiorczej.', 'error');
    } finally {
      setSyncingAll(false);
    }
  }

  if (loading && !info) {
    return (
      <div className="space-y-4">
        <div className="h-32 rounded-xl bg-[#0B1323] border border-[#1D2E4E] animate-pulse" />
        <div className="h-72 rounded-xl bg-[#0B1323] border border-[#1D2E4E] animate-pulse" />
      </div>
    );
  }

  const envLocked = info?.source === 'env';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
            Integracja z Nuvio TV
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Połączenie z Nuvio TV / Supabase Admin API (blokada kont po wygaśnięciu) lub własnym webhookiem HTTPS.
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleHealthCheck()}
            className="min-h-[40px] px-4 py-2 rounded-lg border border-[#1D2E4E] bg-[#0B1323] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-2 whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
            Testuj połączenie
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Current status summary */}
      {info && (
        <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#1D2E4E]">
            <div>
              <div className="text-xs text-slate-400">Stan modułu integracji</div>
              <div
                className={`text-base font-semibold mt-0.5 ${
                  info.configured
                    ? 'text-emerald-400'
                    : info.mode === 'misconfigured'
                      ? 'text-red-400'
                      : 'text-amber-300'
                }`}
              >
                {info.statusLabel}
              </div>
            </div>
            <div className="text-xs text-slate-400 font-mono">
              Źródło: {info.source === 'env' ? 'Zmienne środowiskowe' : 'Konfiguracja panelu'}
              {info.updatedAt ? ` · ${formatDateTimePl(info.updatedAt)}` : ''}
            </div>
          </div>

          <p className="text-sm text-slate-300 leading-relaxed">{info.description}</p>
          <p className="text-xs text-slate-400 leading-relaxed">{info.documentationNote}</p>

          {testResult && (
            <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] px-4 py-3 text-xs space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={testResult.reachable ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                  {testResult.reachable ? 'Połączenie zweryfikowane' : 'Test połączenia nie powiódł się'}
                  {testResult.httpStatus ? ` (HTTP ${testResult.httpStatus})` : ''}
                  {typeof testResult.latencyMs === 'number' ? ` · ${testResult.latencyMs} ms` : ''}
                </span>
                <span className="font-mono text-slate-500 tabular-nums">
                  {formatDateTimePl(testResult.checkedAt)}
                </span>
              </div>
              <p className="text-slate-300 leading-relaxed">{testResult.message}</p>
            </div>
          )}
        </section>
      )}

      {/* Configuration form */}
      <form
        onSubmit={handleSaveConfig}
        className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-5"
      >
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#1D2E4E]">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">Konfiguracja połączenia</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Sekrety (klucz API i sekret HMAC) są przechowywane wyłącznie po stronie serwera i nigdy nie są odsyłane do przeglądarki.
            </p>
          </div>
          {envLocked && (
            <span className="text-xs font-medium text-[#60A5FA] whitespace-nowrap">
              Zarządzane przez .env
            </span>
          )}
        </div>

        {/* Mode cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={envLocked}
                onClick={() => setMode(opt.id)}
                className={`text-left p-4 rounded-lg border transition-colors disabled:opacity-60 ${
                  active
                    ? 'bg-[#101E38] border-[#2563EB]'
                    : 'bg-[#060A12] border-[#1D2E4E] hover:border-[#2B4677]'
                }`}
              >
                <div className={`text-sm font-semibold ${active ? 'text-white' : 'text-[#E6ECF5]'}`}>
                  {opt.title}
                </div>
                <div className="text-xs text-slate-400 mt-1 leading-relaxed">{opt.subtitle}</div>
              </button>
            );
          })}
        </div>

        {mode !== 'disabled' && (
          <div className="space-y-4 pt-2">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                <label htmlFor="nuvio-base-url" className="text-xs font-medium text-slate-300">
                  {mode === 'supabase_admin'
                    ? 'Adres bazowy serwera Nuvio / Supabase (HTTPS)'
                    : 'Adres URL webhooka (HTTPS)'}
                </label>
                {mode === 'supabase_admin' && !envLocked && (
                  <button
                    type="button"
                    onClick={() => setBaseUrl('https://api.nuvio.tv')}
                    className="text-xs text-[#60A5FA] hover:text-[#93C5FD]"
                  >
                    Ustaw https://api.nuvio.tv
                  </button>
                )}
              </div>
              <input
                id="nuvio-base-url"
                type="url"
                required
                disabled={envLocked}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={
                  mode === 'supabase_admin'
                    ? 'https://api.nuvio.tv'
                    : 'https://twoj-serwer.pl/webhooks/nuvio'
                }
                className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none disabled:opacity-60"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="nuvio-api-key" className="text-xs font-medium text-slate-300">
                    {mode === 'supabase_admin'
                      ? 'Klucz Service Role (wymagany)'
                      : 'Token Bearer (opcjonalnie)'}
                  </label>
                  {info?.hasApiKey && !clearApiKey && (
                    <span className="text-[11px] text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" />
                      Zapisano
                    </span>
                  )}
                </div>
                <input
                  id="nuvio-api-key"
                  type="password"
                  autoComplete="new-password"
                  disabled={envLocked || clearApiKey}
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder={
                    info?.hasApiKey
                      ? 'Pozostaw puste, aby zachować obecny klucz'
                      : mode === 'supabase_admin'
                        ? 'Wklej klucz service_role...'
                        : 'Opcjonalny token autoryzacyjny'
                  }
                  className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none disabled:opacity-60"
                />
                {info?.hasApiKey && !envLocked && (
                  <button
                    type="button"
                    onClick={() => setClearApiKey((prev) => !prev)}
                    className="mt-1.5 text-[11px] text-slate-400 hover:text-red-300 inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    {clearApiKey ? 'Cofnij usunięcie klucza' : 'Usuń zapisany klucz przy zapisie'}
                  </button>
                )}
              </div>

              {mode === 'custom_http' ? (
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label htmlFor="nuvio-webhook-secret" className="text-xs font-medium text-slate-300">
                      Sekret HMAC-SHA256 (opcjonalnie)
                    </label>
                    {info?.hasWebhookSecret && !clearWebhookSecret && (
                      <span className="text-[11px] text-emerald-400 flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />
                        Zapisano
                      </span>
                    )}
                  </div>
                  <input
                    id="nuvio-webhook-secret"
                    type="password"
                    autoComplete="new-password"
                    disabled={envLocked || clearWebhookSecret}
                    value={webhookSecretInput}
                    onChange={(e) => setWebhookSecretInput(e.target.value)}
                    placeholder={
                      info?.hasWebhookSecret
                        ? 'Pozostaw puste, aby zachować sekret'
                        : 'Sekret do nagłówka X-Nuvio-Signature-256'
                    }
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none disabled:opacity-60"
                  />
                  {info?.hasWebhookSecret && !envLocked && (
                    <button
                      type="button"
                      onClick={() => setClearWebhookSecret((prev) => !prev)}
                      className="mt-1.5 text-[11px] text-slate-400 hover:text-red-300 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" />
                      {clearWebhookSecret ? 'Cofnij usunięcie sekretu' : 'Usuń zapisany sekret'}
                    </button>
                  )}
                </div>
              ) : (
                <div>
                  <label htmlFor="nuvio-timeout" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Limit czasu żądania (ms)
                  </label>
                  <input
                    id="nuvio-timeout"
                    type="number"
                    min={1000}
                    max={30000}
                    step={500}
                    disabled={envLocked}
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(Number.parseInt(e.target.value, 10) || 8000)}
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono tabular-nums text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none disabled:opacity-60"
                  />
                </div>
              )}
            </div>

            {mode === 'custom_http' && (
              <div className="max-w-xs">
                <label htmlFor="nuvio-timeout-webhook" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Limit czasu żądania (ms)
                </label>
                <input
                  id="nuvio-timeout-webhook"
                  type="number"
                  min={1000}
                  max={30000}
                  step={500}
                  disabled={envLocked}
                  value={timeoutMs}
                  onChange={(e) => setTimeoutMs(Number.parseInt(e.target.value, 10) || 8000)}
                  className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono tabular-nums text-[#E6ECF5] focus:border-[#3B82F6] focus:outline-none disabled:opacity-60"
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] cursor-pointer">
                <input
                  type="checkbox"
                  disabled={envLocked}
                  checked={blockOnExpire}
                  onChange={(e) => setBlockOnExpire(e.target.checked)}
                  className="mt-0.5 accent-[#2563EB]"
                />
                <span className="text-xs text-slate-300 leading-relaxed">
                  Automatycznie blokuj dostęp w Nuvio TV po wygaśnięciu lub zawieszeniu abonamentu.
                </span>
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] cursor-pointer">
                <input
                  type="checkbox"
                  disabled={envLocked}
                  checked={unblockOnRenew}
                  onChange={(e) => setUnblockOnRenew(e.target.checked)}
                  className="mt-0.5 accent-[#2563EB]"
                />
                <span className="text-xs text-slate-300 leading-relaxed">
                  Automatycznie odblokowuj konto w Nuvio TV po odnowieniu lub aktywacji abonamentu.
                </span>
              </label>
            </div>
          </div>
        )}

        {/* Expiration security automation (available in all modes) */}
        <div className="space-y-3 pt-2 border-t border-[#1D2E4E]">
          <div>
            <h3 className="text-xs font-semibold text-[#E6ECF5]">
              Automatyzacja po wygaśnięciu abonamentu
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
              Lokalny skrót hasła (scrypt) i link dodatku Nuvio działają zawsze. Zdalna zmiana hasła i wylogowanie aktywnych sesji wymagają trybu Supabase Admin API (klucz <span className="font-mono">service_role</span>) lub własnego webhooka HTTPS.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] cursor-pointer">
              <input
                type="checkbox"
                disabled={envLocked}
                checked={rotatePasswordOnExpire}
                onChange={(e) => setRotatePasswordOnExpire(e.target.checked)}
                className="mt-0.5 accent-[#2563EB]"
              />
              <span className="text-xs text-slate-300 leading-relaxed">
                Automatycznie zmieniaj hasło i wylogowuj po wygaśnięciu (losowe hasło CSPRNG, w bazie zapisywany wyłącznie skrót scrypt).
              </span>
            </label>

            <label className="flex items-start gap-2.5 p-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] cursor-pointer">
              <input
                type="checkbox"
                disabled={envLocked}
                checked={revokeAddonOnExpire}
                onChange={(e) => setRevokeAddonOnExpire(e.target.checked)}
                className="mt-0.5 accent-[#2563EB]"
              />
              <span className="text-xs text-slate-300 leading-relaxed">
                Automatycznie unieważniaj link dodatku Nuvio po wygaśnięciu abonamentu.
              </span>
            </label>
          </div>
        </div>

        {!envLocked && (
          <div className="flex justify-end pt-2 border-t border-[#1D2E4E]">
            <button
              type="submit"
              disabled={saving}
              className="min-h-[42px] px-5 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-sm font-semibold text-white flex items-center gap-2 transition-colors"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Zapisywanie...' : 'Zapisz konfigurację'}
            </button>
          </div>
        )}
      </form>

      {/* Pending / error accounts */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">
              Konta oczekujące na synchronizację lub blokadę ({pendingAccounts.length})
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Konta oznaczone jako wymagające blokady ręcznej lub z błędem ostatniej synchronizacji.
            </p>
          </div>

          {pendingAccounts.length > 0 && info?.configured && (
            <button
              type="button"
              disabled={syncingAll}
              onClick={() => void handleSyncPending()}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap self-start sm:self-auto"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} />
              {syncingAll ? 'Synchronizacja...' : 'Synchronizuj wszystkie'}
            </button>
          )}
        </div>

        {pendingAccounts.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-slate-500">
            Brak kont oczekujących na synchronizację lub ręczną blokadę.
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {pendingAccounts.map((acc) => (
              <div
                key={acc.id}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
              >
                <button
                  type="button"
                  onClick={() => onSelectAccount(acc)}
                  className="text-left min-w-0 flex-1"
                >
                  <div className="font-semibold text-[#E6ECF5] truncate">{acc.login}</div>
                  <div className="text-xs font-mono text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>{acc.accountId}</span>
                    <span aria-hidden="true">·</span>
                    <span className={acc.integrationStatus === 'error' ? 'text-red-400' : 'text-amber-300'}>
                      {getIntegrationLabel(acc.integrationStatus)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Koniec: {formatDateTimePl(acc.endDate)}</span>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={syncingId === acc.id || !info?.configured}
                  onClick={() => void handleSyncSingle(acc)}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:border-[#3B82F6] text-xs font-medium text-[#93C5FD] flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 self-start sm:self-auto"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingId === acc.id ? 'animate-spin' : ''}`} />
                  Synchronizuj
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Integration audit events */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E]">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">Ostatnie zdarzenia integracji</h2>
        </div>

        {recentEvents.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-slate-500">
            Brak zarejestrowanych zdarzeń integracji.
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {recentEvents.map((ev) => (
              <div
                key={ev.id}
                className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2">
                    <span className="font-semibold text-[#60A5FA]">{getEventTypeLabel(ev.eventType)}</span>
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className="text-slate-400">{ev.actor}</span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">{ev.summary}</p>
                </div>
                <span className="font-mono text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                  {formatDateTimePl(ev.createdAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
