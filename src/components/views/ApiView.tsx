import { useEffect, useState, type FormEvent } from 'react';
import { Ban, Check, Copy, Download, KeyRound, Plus, Trash2, X } from 'lucide-react';
import type { ApiKeyInfo, ApiKeyScope } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';
import { ConfirmDialog } from '../ConfirmDialog';

interface ApiViewProps {
  onToast: (message: string, tone?: 'info' | 'error') => void;
}

const SCOPE_OPTIONS: Array<{ id: ApiKeyScope; label: string; desc: string }> = [
  { id: 'accounts:read', label: 'accounts:read', desc: 'Odczyt kont, statystyk i weryfikacja dostępu' },
  { id: 'accounts:write', label: 'accounts:write', desc: 'Tworzenie, edycja i zmiana statusu kont' },
  { id: 'subscriptions:renew', label: 'subscriptions:renew', desc: 'Przedłużanie i odnawianie abonamentów' },
  { id: 'accounts:delete', label: 'accounts:delete', desc: 'Usuwanie kont użytkowników' },
  { id: 'history:read', label: 'history:read', desc: 'Odczyt historii abonamentów i dziennika zdarzeń' },
];

interface DocEndpoint {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  path: string;
  scope: string;
  summary: string;
  curlExample: (baseUrl: string) => string;
}

const API_ENDPOINTS: DocEndpoint[] = [
  {
    method: 'GET',
    path: '/api/v1/health',
    scope: 'Publiczny',
    summary: 'Sprawdzenie dostępności i wersji API.',
    curlExample: (base) => `curl "${base}/api/v1/health"`,
  },
  {
    method: 'GET',
    path: '/api/v1/status',
    scope: 'accounts:read',
    summary: 'Statystyki kont oraz informacje o aktywnym kluczu API.',
    curlExample: (base) =>
      `curl -H "X-API-Key: TWOJ_KLUCZ_API" "${base}/api/v1/status"`,
  },
  {
    method: 'GET',
    path: '/api/v1/accounts',
    scope: 'accounts:read',
    summary: 'Lista kont z filtrami search, status (active/expired/suspended/expiring_soon), limit i offset.',
    curlExample: (base) =>
      `curl -H "X-API-Key: TWOJ_KLUCZ_API" "${base}/api/v1/accounts?status=active&limit=50"`,
  },
  {
    method: 'GET',
    path: '/api/v1/accounts/:identifier/verify',
    scope: 'accounts:read',
    summary: 'Szybka weryfikacja, czy konto (UUID, login lub accountId) ma aktywny abonament i ile sekund pozostało.',
    curlExample: (base) =>
      `curl -H "X-API-Key: TWOJ_KLUCZ_API" "${base}/api/v1/accounts/NUV-1001/verify"`,
  },
  {
    method: 'POST',
    path: '/api/v1/accounts',
    scope: 'accounts:write',
    summary: 'Dodanie nowego konta z abonamentem na wybraną liczbę dni (1–3650).',
    curlExample: (base) =>
      `curl -X POST -H "X-API-Key: TWOJ_KLUCZ_API" -H "Content-Type: application/json" \\\n  -d '{"login":"jan.kowalski","accountId":"NUV-1001","durationDays":30}' \\\n  "${base}/api/v1/accounts"`,
  },
  {
    method: 'PATCH',
    path: '/api/v1/accounts/:identifier',
    scope: 'accounts:write',
    summary: 'Aktualizacja loginu, identyfikatora, dat, hasła lub notatek konta.',
    curlExample: (base) =>
      `curl -X PATCH -H "X-API-Key: TWOJ_KLUCZ_API" -H "Content-Type: application/json" \\\n  -d '{"notes":"Klient VIP"}' \\\n  "${base}/api/v1/accounts/NUV-1001"`,
  },
  {
    method: 'POST',
    path: '/api/v1/accounts/:identifier/renew',
    scope: 'subscriptions:renew',
    summary: 'Przedłużenie (mode: "extend") lub ustawienie od teraz (mode: "from_now") abonamentu.',
    curlExample: (base) =>
      `curl -X POST -H "X-API-Key: TWOJ_KLUCZ_API" -H "Content-Type: application/json" \\\n  -d '{"durationDays":90,"mode":"extend"}' \\\n  "${base}/api/v1/accounts/NUV-1001/renew"`,
  },
  {
    method: 'POST',
    path: '/api/v1/accounts/:identifier/status',
    scope: 'accounts:write',
    summary: 'Zmiana statusu konta na active, suspended lub expired.',
    curlExample: (base) =>
      `curl -X POST -H "X-API-Key: TWOJ_KLUCZ_API" -H "Content-Type: application/json" \\\n  -d '{"status":"suspended","reason":"Brak płatności"}' \\\n  "${base}/api/v1/accounts/NUV-1001/status"`,
  },
  {
    method: 'DELETE',
    path: '/api/v1/accounts/:identifier',
    scope: 'accounts:delete',
    summary: 'Trwałe usunięcie konta z zachowaniem wpisu w historii.',
    curlExample: (base) =>
      `curl -X DELETE -H "X-API-Key: TWOJ_KLUCZ_API" "${base}/api/v1/accounts/NUV-1001"`,
  },
  {
    method: 'GET',
    path: '/api/v1/history',
    scope: 'history:read',
    summary: 'Historia abonamentów i dziennik zdarzeń (obsługuje search i limit).',
    curlExample: (base) =>
      `curl -H "X-API-Key: TWOJ_KLUCZ_API" "${base}/api/v1/history?limit=50"`,
  },
];

function methodColor(method: DocEndpoint['method']): string {
  switch (method) {
    case 'GET':
      return 'text-emerald-400';
    case 'POST':
      return 'text-[#60A5FA]';
    case 'PATCH':
      return 'text-amber-300';
    case 'DELETE':
      return 'text-red-400';
  }
}

export function ApiView({ onToast }: ApiViewProps) {
  const [subTab, setSubTab] = useState<'keys' | 'docs'>('keys');
  const [apiKeys, setApiKeys] = useState<ApiKeyInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<ApiKeyScope[]>([
    'accounts:read',
    'subscriptions:renew',
  ]);
  const [expiresInDays, setExpiresInDays] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  // One-time revealed key modal
  const [revealedKey, setRevealedKey] = useState<{ name: string; rawKey: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Confirm dialogs
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyInfo | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ApiKeyInfo | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  const baseUrl = typeof window !== 'undefined' ? window.location.origin : 'https://twoja-domena.pl';

  async function loadKeys() {
    setLoading(true);
    setError('');
    try {
      const res = await api.getApiKeys();
      setApiKeys(res.apiKeys);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać listy kluczy API.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadKeys();
  }, []);

  function toggleScope(scope: ApiKeyScope) {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((item) => item !== scope) : [...prev, scope]
    );
  }

  async function handleCopy(text: string, markerId: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(markerId);
      onToast('Skopiowano do schowka.');
      setTimeout(() => {
        setCopiedId((prev) => (prev === markerId ? null : prev));
      }, 2000);
    } catch {
      onToast('Nie udało się skopiować automatycznie. Zaznacz tekst ręcznie.', 'error');
    }
  }

  async function handleCreateKey(event: FormEvent) {
    event.preventDefault();
    setFormError('');

    if (selectedScopes.length === 0) {
      setFormError('Wybierz co najmniej jedno uprawnienie (scope).');
      return;
    }

    setSubmitting(true);
    try {
      const parsedDays = expiresInDays.trim() ? Number.parseInt(expiresInDays, 10) : null;
      const res = await api.createApiKey({
        name: name.trim(),
        scopes: selectedScopes,
        expiresInDays: parsedDays && Number.isFinite(parsedDays) ? parsedDays : null,
      });
      setApiKeys((prev) => [res.apiKey, ...prev]);
      setCreateOpen(false);
      setName('');
      setExpiresInDays('');
      setRevealedKey({ name: res.apiKey.name, rawKey: res.rawKey });
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Nie udało się utworzyć klucza API.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmRevoke() {
    if (!revokeTarget) return;
    setBusyAction(true);
    try {
      const res = await api.revokeApiKey(revokeTarget.id);
      setApiKeys((prev) => prev.map((k) => (k.id === res.apiKey.id ? res.apiKey : k)));
      onToast(`Unieważniono klucz API "${revokeTarget.name}".`);
      setRevokeTarget(null);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się unieważnić klucza.', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setBusyAction(true);
    try {
      await api.deleteApiKey(deleteTarget.id);
      setApiKeys((prev) => prev.filter((k) => k.id !== deleteTarget.id));
      onToast(`Usunięto klucz API "${deleteTarget.name}".`);
      setDeleteTarget(null);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć klucza.', 'error');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleDownloadOpenApi() {
    try {
      const response = await fetch('/api/v1/openapi.json');
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'nuvio-api-v1-openapi.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      onToast('Nie udało się pobrać specyfikacji OpenAPI.', 'error');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
            REST API v1
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Zewnętrzne API zabezpieczone kluczami z uprawnieniami (scopes) i limitem zapytań.
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={() => void handleDownloadOpenApi()}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-[#1D2E4E] bg-[#0B1323] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            OpenAPI JSON
          </button>
          <button
            type="button"
            onClick={() => {
              setFormError('');
              setCreateOpen(true);
            }}
            className="min-h-[40px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            Nowy klucz API
          </button>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#0B1323] border border-[#1D2E4E]">
        <button
          type="button"
          onClick={() => setSubTab('keys')}
          className={`min-h-[36px] px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
            subTab === 'keys' ? 'bg-[#1A2D52] text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Klucze API ({apiKeys.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('docs')}
          className={`min-h-[36px] px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
            subTab === 'docs' ? 'bg-[#1A2D52] text-white' : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          Dokumentacja endpointów
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {subTab === 'keys' ? (
        <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2].map((i) => (
                <div key={i} className="h-16 rounded-lg bg-[#101A2E] animate-pulse" />
              ))}
            </div>
          ) : apiKeys.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <div className="w-10 h-10 rounded-lg bg-[#101A2E] border border-[#1D2E4E] flex items-center justify-center mx-auto mb-3 text-[#60A5FA]">
                <KeyRound className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-semibold text-[#E6ECF5]">Brak utworzonych kluczy API</h3>
              <p className="text-xs text-slate-400 mt-1.5 max-w-md mx-auto">
                Wygeneruj klucz API, aby połączyć zewnętrzne skrypty, systemy płatności lub aplikacje z bazą kont Nuvio TV.
              </p>
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="mt-4 min-h-[40px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                Utwórz pierwszy klucz
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#1D2E4E]">
              {apiKeys.map((key) => {
                const statusLabel = key.isActive
                  ? { text: 'Aktywny', color: 'text-emerald-400' }
                  : key.isRevoked
                    ? { text: 'Unieważniony', color: 'text-red-400' }
                    : { text: 'Wygasł', color: 'text-amber-300' };

                return (
                  <div
                    key={key.id}
                    className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                        <span className="font-semibold text-[#E6ECF5]">{key.name}</span>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className={`text-xs font-semibold ${statusLabel.color}`}>
                          {statusLabel.text}
                        </span>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="font-mono text-xs text-slate-400">
                          {key.prefix}••••
                        </span>
                      </div>

                      <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span>Uprawnienia:</span>
                        <span className="font-mono text-slate-300">
                          {key.scopes.join(', ')}
                        </span>
                      </div>

                      <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums">
                        <span>Zapytań: {key.requestCount}</span>
                        <span>Ostatnie użycie: {formatDateTimePl(key.lastUsedAt)}</span>
                        <span>
                          Wygasa: {key.expiresAt ? formatDateTimePl(key.expiresAt) : 'Bezterminowo'}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {key.isActive && (
                        <button
                          type="button"
                          onClick={() => setRevokeTarget(key)}
                          className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-amber-950/30 text-xs font-medium text-amber-300 flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Ban className="w-3.5 h-3.5" />
                          Unieważnij
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(key)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg border border-red-900/60 hover:bg-red-950/40 text-xs font-medium text-red-400 flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Usuń
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 text-xs text-slate-300 space-y-2 leading-relaxed">
            <div className="text-sm font-semibold text-[#E6ECF5]">Uwierzytelnianie i limity</div>
            <p>
              Klucz API przekazuj w nagłówku <span className="font-mono text-[#93C5FD]">X-API-Key: nvp_...</span> lub <span className="font-mono text-[#93C5FD]">Authorization: Bearer nvp_...</span>.
              W bazie przechowywany jest wyłącznie skrót SHA-256 klucza. Limit wynosi <span className="font-mono text-[#E6ECF5]">120 zapytań / minutę</span> na jeden klucz.
            </p>
            <p className="text-slate-400">
              Bazowy adres tego serwera: <span className="font-mono text-[#E6ECF5]">{baseUrl}/api/v1</span>
            </p>
          </div>

          <div className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] divide-y divide-[#1D2E4E] overflow-hidden">
            {API_ENDPOINTS.map((ep) => {
              const id = `${ep.method}-${ep.path}`;
              const example = ep.curlExample(baseUrl);
              return (
                <div key={id} className="p-4 sm:p-5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
                      <span className={`font-mono text-xs font-semibold ${methodColor(ep.method)}`}>
                        {ep.method}
                      </span>
                      <span className="font-mono text-xs sm:text-sm text-[#E6ECF5]">
                        {ep.path}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-400">
                      {ep.scope}
                    </span>
                  </div>

                  <p className="text-xs text-slate-400">{ep.summary}</p>

                  <div className="relative rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3 pr-11 overflow-x-auto">
                    <pre className="font-mono text-[11px] sm:text-xs text-slate-300 leading-relaxed whitespace-pre">
                      {example}
                    </pre>
                    <button
                      type="button"
                      onClick={() => void handleCopy(example, id)}
                      aria-label={`Kopiuj przykład dla ${ep.path}`}
                      className="absolute right-2 top-2 w-8 h-8 rounded-md flex items-center justify-center text-slate-400 hover:text-white hover:bg-[#101A2E]"
                    >
                      {copiedId === id ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Create API Key Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-key-title"
        >
          <div className="w-full sm:max-w-lg bg-[#0B1323] border border-[#1D2E4E] sm:rounded-xl rounded-t-2xl max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#1D2E4E]">
              <h2 id="create-key-title" className="text-base font-semibold text-[#E6ECF5]">
                Nowy klucz API
              </h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                aria-label="Zamknij"
                className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateKey} className="p-5 space-y-4">
              <div>
                <label htmlFor="apikey-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Nazwa klucza
                </label>
                <input
                  id="apikey-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="np. System płatności / Bot Telegram"
                  className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-300 mb-2">
                  Uprawnienia klucza (scopes)
                </span>
                <div className="space-y-2">
                  {SCOPE_OPTIONS.map((scope) => {
                    const checked = selectedScopes.includes(scope.id);
                    return (
                      <label
                        key={scope.id}
                        className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                          checked
                            ? 'bg-[#101E38] border-[#2563EB]/70'
                            : 'bg-[#060A12] border-[#1D2E4E] hover:border-[#2B4677]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleScope(scope.id)}
                          className="mt-0.5 accent-[#2563EB]"
                        />
                        <div className="min-w-0">
                          <div className="font-mono text-xs font-semibold text-[#E6ECF5]">
                            {scope.label}
                          </div>
                          <div className="text-xs text-slate-400 mt-0.5">{scope.desc}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div>
                <label htmlFor="apikey-expiry" className="block text-xs font-medium text-slate-300 mb-1.5">
                  Ważność w dniach (opcjonalnie)
                </label>
                <input
                  id="apikey-expiry"
                  type="number"
                  min={1}
                  max={1825}
                  value={expiresInDays}
                  onChange={(e) => setExpiresInDays(e.target.value)}
                  placeholder="Puste = bezterminowy"
                  className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-sm font-mono tabular-nums text-[#E6ECF5] placeholder:text-slate-500 focus:border-[#3B82F6] focus:outline-none"
                />
              </div>

              {formError && (
                <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-3.5 py-2.5 text-xs text-red-200">
                  {formError}
                </div>
              )}

              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2 border-t border-[#1D2E4E]">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="min-h-[42px] px-4 py-2 rounded-lg border border-[#1D2E4E] text-sm font-medium text-slate-300 hover:bg-[#101A2E]"
                >
                  Anuluj
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-[42px] px-5 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-sm font-semibold text-white"
                >
                  {submitting ? 'Generowanie...' : 'Wygeneruj klucz'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* One-time reveal key modal */}
      {revealedKey && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reveal-key-title"
        >
          <div className="w-full max-w-lg bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4">
            <h3 id="reveal-key-title" className="text-base font-semibold text-[#E6ECF5]">
              Klucz API został utworzony
            </h3>
            <p className="text-xs text-amber-300 leading-relaxed">
              Zapisz ten klucz teraz — ze względów bezpieczeństwa pełna wartość klucza <span className="font-semibold">„{revealedKey.name}”</span> jest wyświetlana tylko jeden raz i nie będzie można jej później podejrzeć.
            </p>
            <div className="flex items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
              <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                {revealedKey.rawKey}
              </code>
              <button
                type="button"
                onClick={() => void handleCopy(revealedKey.rawKey, 'new-key')}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center gap-1.5 shrink-0"
              >
                {copiedId === 'new-key' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                Kopiuj
              </button>
            </div>
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setRevealedKey(null)}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-[#1D2E4E] text-sm font-medium text-slate-200 hover:bg-[#101A2E]"
              >
                Zapisałem klucz — zamknij
              </button>
            </div>
          </div>
        </div>
      )}

      {revokeTarget && (
        <ConfirmDialog
          title={`Unieważnić klucz „${revokeTarget.name}”?`}
          description="Wszystkie zewnętrzne systemy korzystające z tego klucza natychmiast stracą dostęp do API."
          confirmLabel="Unieważnij klucz"
          destructive
          busy={busyAction}
          onCancel={() => setRevokeTarget(null)}
          onConfirm={() => void handleConfirmRevoke()}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title={`Usunąć klucz „${deleteTarget.name}”?`}
          description="Wpis klucza zostanie trwale usunięty z bazy danych. Jeśli był aktywny, przestanie działać."
          confirmLabel="Usuń klucz"
          destructive
          busy={busyAction}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void handleConfirmDelete()}
        />
      )}
    </div>
  );
}
