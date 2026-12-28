import { useEffect, useState } from 'react';
import { AlertTriangle, Ban, Check, Copy, ExternalLink, FileJson, Plus, Puzzle, RefreshCw, Tv, X } from 'lucide-react';
import type { AddonLinkInfo } from '../../types';
import { api, ApiError } from '../../lib/api';
import { formatDateTimePl } from '../../lib/format';
import { StatusText } from '../StatusText';
import { ConfirmDialog } from '../ConfirmDialog';

interface AddonViewProps {
  onCreateAccount: () => void;
  onToast: (message: string, tone?: 'info' | 'error') => void;
}

export function AddonView({ onCreateAccount, onToast }: AddonViewProps) {
  const [links, setLinks] = useState<AddonLinkInfo[]>([]);
  const [effectiveBaseUrl, setEffectiveBaseUrl] = useState('');
  const [isPrivatePreviewHost, setIsPrivatePreviewHost] = useState(false);
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);

  const [generatedModal, setGeneratedModal] = useState<{
    login: string;
    accountId: string;
    manifestUrl: string;
    isPrivatePreviewHost: boolean;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const [previewModal, setPreviewModal] = useState<{
    login: string;
    json: string;
    tab: 'tv' | 'json';
    meta: {
      id: string;
      name: string;
      posterPath: string;
      bannerPath: string;
      descriptionLines: string[];
      releaseInfo?: string;
    };
  } | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<AddonLinkInfo | null>(null);
  const [revoking, setRevoking] = useState(false);

  async function loadLinks() {
    setLoading(true);
    setError('');
    try {
      const res = await api.getAddonLinks();
      setLinks(res.links);
      setEffectiveBaseUrl(res.effectiveBaseUrl);
      setIsPrivatePreviewHost(res.isPrivatePreviewHost);
      if (res.envPublicUrl && !customBaseUrl) {
        setCustomBaseUrl(res.envPublicUrl);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać listy linków dodatku.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadLinks();
  }, []);

  async function handleGenerate(item: AddonLinkInfo) {
    setBusyAccountId(item.accountRefId);
    setError('');
    try {
      const trimmedBase = customBaseUrl.trim() || undefined;
      const res = await api.generateAddonLink(item.accountRefId, trimmedBase);
      setGeneratedModal({
        login: res.accountLogin,
        accountId: res.accountId,
        manifestUrl: res.manifestUrl,
        isPrivatePreviewHost: res.isPrivatePreviewHost,
      });
      setCopied(false);
      void loadLinks();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się wygenerować linku dodatku.', 'error');
    } finally {
      setBusyAccountId(null);
    }
  }

  function toLocalAddonPath(rawUrl: string, fallback: string): string {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.pathname.startsWith('/addon/')) return parsed.pathname;
    } catch {
      if (rawUrl.startsWith('/addon/')) return rawUrl;
    }
    return fallback;
  }

  async function handlePreview(item: AddonLinkInfo) {
    setBusyAccountId(item.accountRefId);
    try {
      const trimmedBase = customBaseUrl.trim() || undefined;
      const res = await api.previewAddonManifest(item.accountRefId, trimmedBase);
      setPreviewModal({
        login: item.login,
        json: JSON.stringify(res.manifest, null, 2),
        tab: 'tv',
        meta: {
          id: res.meta.id,
          name: res.meta.name,
          posterPath: toLocalAddonPath(res.meta.poster, '/addon/poster-active.png'),
          bannerPath: toLocalAddonPath(res.meta.background, '/addon/banner.png'),
          descriptionLines: res.meta.description.split('\n').filter(Boolean),
          releaseInfo: res.meta.releaseInfo,
        },
      });
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się pobrać podglądu manifestu.', 'error');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handleConfirmRevoke() {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await api.revokeAddonLink(revokeTarget.accountRefId);
      onToast(`Unieważniono link dodatku dla konta ${revokeTarget.login}.`);
      setRevokeTarget(null);
      void loadLinks();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się unieważnić linku.', 'error');
    } finally {
      setRevoking(false);
    }
  }

  async function handleCopyUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      onToast('Skopiowano adres manifest.json do schowka.');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      onToast('Nie udało się skopiować automatycznie. Zaznacz link ręcznie.', 'error');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#E6ECF5]">
          Dodatek do aplikacji Nuvio
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Zainstaluj osobisty dodatek zgodny ze standardem Nuvio / Stremio (<span className="font-mono text-slate-300">manifest.json</span>), który wyświetla na żywo status abonamentu w aplikacji Nuvio.
        </p>
      </div>

      {/* Installation guide */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5">
        <h2 className="text-sm font-semibold text-[#E6ECF5] mb-3">
          Jak zainstalować dodatek w Nuvio (3 kroki)
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs leading-relaxed">
          <div className="p-3.5 rounded-lg bg-[#060A12] border border-[#1D2E4E]">
            <div className="font-mono text-[#60A5FA] font-semibold mb-1">01. Wygeneruj link</div>
            <p className="text-slate-300">
              Przy wybranym koncie kliknij <span className="text-[#E6ECF5] font-medium">Generuj link</span>. Każdy użytkownik otrzymuje unikalny, możliwy do unieważnienia adres dodatku.
            </p>
          </div>
          <div className="p-3.5 rounded-lg bg-[#060A12] border border-[#1D2E4E]">
            <div className="font-mono text-[#60A5FA] font-semibold mb-1">02. Skopiuj manifest.json</div>
            <p className="text-slate-300">
              Skopiuj pełny wygenerowany adres URL zakończony na <span className="font-mono text-[#93C5FD]">/manifest.json</span>.
            </p>
          </div>
          <div className="p-3.5 rounded-lg bg-[#060A12] border border-[#1D2E4E]">
            <div className="font-mono text-[#60A5FA] font-semibold mb-1">03. Dodaj w Nuvio</div>
            <p className="text-slate-300">
              W aplikacji Nuvio otwórz <span className="text-[#E6ECF5] font-medium">Ustawienia → Dodatki (Addons)</span>, wklej adres i zatwierdź instalację.
            </p>
          </div>
        </div>
        <p className="mt-3 text-[11px] text-slate-500">
          Grafiki dodatku są serwowane jako natywne pliki PNG (zgodne z aplikacjami Nuvio TV / Android). Katalog ze statusem abonamentu (<span className="font-mono">nmp-status</span>) odświeża się na żywo z bazy danych.
        </p>

        <div className="mt-4 pt-4 border-t border-[#1D2E4E] flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="flex-1 min-w-0">
            <label htmlFor="addon-public-url" className="block text-xs font-medium text-slate-300 mb-1">
              Publiczny adres serwera dla linków (opcjonalny)
            </label>
            <input
              id="addon-public-url"
              type="url"
              value={customBaseUrl}
              onChange={(e) => setCustomBaseUrl(e.target.value)}
              placeholder={effectiveBaseUrl || 'https://twoja-domena.pl'}
              className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
            />
          </div>
          {customBaseUrl && (
            <button
              type="button"
              onClick={() => setCustomBaseUrl('')}
              className="min-h-[38px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs text-slate-300 whitespace-nowrap"
            >
              Użyj domyślnego
            </button>
          )}
        </div>
      </section>

      {isPrivatePreviewHost && !customBaseUrl.trim() && (
        <section
          role="alert"
          className="rounded-xl bg-amber-950/35 border border-amber-700/60 p-4 flex items-start gap-3"
        >
          <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs leading-relaxed text-amber-100/90">
            <p className="font-semibold text-amber-300">
              Uwaga: obecny adres ({effectiveBaseUrl || 'podgląd deweloperski'}) jest prywatny i niedostępny dla Nuvio
            </p>
            <p>
              Podgląd deweloperski przekierowuje aplikacje zewnętrzne (takie jak Nuvio TV / Android) do logowania Google zamiast zwrócić plik <span className="font-mono">manifest.json</span>. Aby dodatek zadziałał w Nuvio, opublikuj aplikację lub wdróż ją na publicznym adresie HTTPS (np. Cloud Run / VPS / Cloudflare Tunnel), a następnie wygeneruj link z tego publicznego adresu.
            </p>
          </div>
        </section>
      )}

      {error && (
        <div role="alert" className="rounded-lg bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Accounts addon link table */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E]">
          <h2 className="text-sm font-semibold text-[#E6ECF5]">
            Linki instalacyjne dla kont ({links.length})
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Ze względów bezpieczeństwa w bazie zapisywany jest wyłącznie skrót tokenu — pełny link zobaczysz po wygenerowaniu.
          </p>
        </div>

        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-14 rounded-lg bg-[#101A2E] animate-pulse" />
            ))}
          </div>
        ) : links.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <div className="w-10 h-10 rounded-lg bg-[#101A2E] border border-[#1D2E4E] flex items-center justify-center mx-auto mb-3 text-[#60A5FA]">
              <Puzzle className="w-5 h-5" />
            </div>
            <h3 className="text-sm font-semibold text-[#E6ECF5]">Brak kont w bazie</h3>
            <p className="text-xs text-slate-400 mt-1.5 max-w-sm mx-auto">
              Dodaj pierwsze konto użytkownika, aby wygenerować dla niego osobisty dodatek do aplikacji Nuvio.
            </p>
            <button
              type="button"
              onClick={onCreateAccount}
              className="mt-4 min-h-[40px] px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Dodaj konto
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {links.map((item) => {
              const linkStatusText = item.isActive
                ? { label: 'Aktywny', color: 'text-emerald-400' }
                : item.isRevoked
                  ? { label: 'Unieważniony', color: 'text-red-400' }
                  : { label: 'Brak linku', color: 'text-slate-500' };

              return (
                <div
                  key={item.accountRefId}
                  className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                      <span className="font-semibold text-[#E6ECF5]">{item.login}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <span className="font-mono text-xs text-slate-400">{item.accountId}</span>
                      <span className="text-slate-600" aria-hidden="true">·</span>
                      <StatusText status={item.accountStatus} />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500 font-mono tabular-nums">
                      <span className={`font-sans font-medium ${linkStatusText.color}`}>
                        Link: {linkStatusText.label}
                      </span>
                      {item.tokenPrefix && <span>{item.tokenPrefix}••••</span>}
                      {item.hasToken && <span>Odpytań: {item.accessCount}</span>}
                      {item.lastAccessedAt && (
                        <span>Ostatnio: {formatDateTimePl(item.lastAccessedAt)}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busyAccountId === item.accountRefId}
                      onClick={() => void handlePreview(item)}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                    >
                      <Tv className="w-3.5 h-3.5" />
                      Podgląd Nuvio
                    </button>

                    <button
                      type="button"
                      disabled={busyAccountId === item.accountRefId}
                      onClick={() => void handleGenerate(item)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busyAccountId === item.accountRefId ? 'animate-spin' : ''}`} />
                      {item.hasToken ? 'Regeneruj link' : 'Generuj link'}
                    </button>

                    {item.isActive && (
                      <button
                        type="button"
                        onClick={() => setRevokeTarget(item)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg border border-red-900/60 hover:bg-red-950/40 text-xs font-medium text-red-400 flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        Unieważnij
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Render deployment quick guide */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#E6ECF5]">
              Gotowe wdrożenie na Render / Docker
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Projekt zawiera gotowe pliki <span className="font-mono text-slate-300">render.yaml</span> oraz <span className="font-mono text-slate-300">Dockerfile</span>.
            </p>
          </div>
          <a
            href="/addon"
            className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Strona dodatku (/addon)
          </a>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs text-slate-300">
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
            <div className="font-mono text-[#60A5FA] font-semibold mb-1">Health check</div>
            <div className="font-mono text-slate-200">/api/health</div>
            <div className="text-slate-500 mt-1">Status dodatku: /addon/info</div>
          </div>
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
            <div className="font-mono text-[#60A5FA] font-semibold mb-1">Zmienna publiczna</div>
            <div className="font-mono text-slate-200 break-all">ADDON_PUBLIC_URL</div>
            <div className="text-slate-500 mt-1">Ustaw swój adres HTTPS (np. z Render)</div>
          </div>
          <div className="rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
            <div className="font-mono text-[#60A5FA] font-semibold mb-1">Baza SQLite</div>
            <div className="font-mono text-slate-200">/app/data/nuvio.db</div>
            <div className="text-slate-500 mt-1">Trwały dysk dla płatnych planów Render</div>
          </div>
        </div>
      </section>

      {/* Generated Manifest URL modal */}
      {generatedModal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="addon-url-title"
        >
          <div className="w-full max-w-xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 id="addon-url-title" className="text-base font-semibold text-[#E6ECF5]">
                Link dodatku gotowy: {generatedModal.login}
              </h3>
              <button
                type="button"
                onClick={() => setGeneratedModal(null)}
                aria-label="Zamknij"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-amber-300 leading-relaxed">
              Skopiuj ten adres teraz — wklej go w aplikacji Nuvio w zakładce <span className="font-semibold">Ustawienia → Dodatki</span>. Ze względów bezpieczeństwa pełny token nie będzie już ponownie wyświetlany.
            </p>

            {generatedModal.isPrivatePreviewHost && (
              <div className="rounded-lg bg-amber-950/40 border border-amber-700/60 p-3 text-xs text-amber-200 leading-relaxed">
                Ten link wskazuje na prywatny adres podglądu lub <span className="font-mono">localhost</span>. Aplikacja Nuvio nie pobierze z niego <span className="font-mono">manifest.json</span> — po opublikowaniu lub wdrożeniu na publicznym HTTPS wygeneruj link ponownie z publicznego adresu.
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
              <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                {generatedModal.manifestUrl}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyUrl(generatedModal.manifestUrl)}
                className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center justify-center gap-1.5 shrink-0"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Skopiowano' : 'Kopiuj URL'}
              </button>
            </div>

            <div className="text-xs text-slate-400 leading-relaxed">
              Uwaga: jeśli wcześniej działał inny link dla tego konta, został on automatycznie unieważniony.
            </div>

            <div className="flex justify-end pt-2 border-t border-[#1D2E4E]">
              <button
                type="button"
                onClick={() => setGeneratedModal(null)}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-[#1D2E4E] text-sm font-medium text-slate-200 hover:bg-[#101A2E]"
              >
                Gotowe
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manifest + Nuvio TV live preview modal */}
      {previewModal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="addon-preview-title"
        >
          <div className="w-full max-w-2xl bg-[#0B1323] border border-[#1D2E4E] rounded-xl p-5 space-y-4 max-h-[88vh] flex flex-col">
            <div className="flex items-center justify-between gap-2">
              <h3 id="addon-preview-title" className="text-base font-semibold text-[#E6ECF5]">
                Podgląd dodatku Nuvio: {previewModal.login}
              </h3>
              <button
                type="button"
                onClick={() => setPreviewModal(null)}
                aria-label="Zamknij"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2 border-b border-[#1D2E4E] pb-3">
              <button
                type="button"
                onClick={() => setPreviewModal({ ...previewModal, tab: 'tv' })}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                  previewModal.tab === 'tv'
                    ? 'bg-[#2563EB] text-white'
                    : 'border border-[#1D2E4E] text-slate-300 hover:bg-[#101A2E]'
                }`}
              >
                <Tv className="w-3.5 h-3.5" />
                Ekran Nuvio TV
              </button>
              <button
                type="button"
                onClick={() => setPreviewModal({ ...previewModal, tab: 'json' })}
                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 ${
                  previewModal.tab === 'json'
                    ? 'bg-[#2563EB] text-white'
                    : 'border border-[#1D2E4E] text-slate-300 hover:bg-[#101A2E]'
                }`}
              >
                <FileJson className="w-3.5 h-3.5" />
                manifest.json
              </button>
            </div>

            {previewModal.tab === 'tv' ? (
              <div className="flex-1 overflow-auto space-y-4">
                <div className="relative rounded-xl overflow-hidden border border-[#1D2E4E] bg-[#060A12]">
                  <img
                    src={previewModal.meta.bannerPath}
                    alt="Tło dodatku Nuvio"
                    className="w-full h-36 sm:h-44 object-cover opacity-55"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#060A12] via-[#060A12]/65 to-transparent" />
                  <div className="relative -mt-20 p-4 sm:p-5 flex flex-col sm:flex-row gap-4 sm:items-end">
                    <img
                      src={previewModal.meta.posterPath}
                      alt={previewModal.meta.name}
                      className="w-24 sm:w-28 aspect-[2/3] rounded-lg border border-[#1D2E4E] bg-[#0B1323] object-cover shrink-0"
                    />
                    <div className="min-w-0 space-y-2 pb-1">
                      <div className="text-[11px] font-mono text-[#60A5FA] uppercase tracking-wider">
                        Katalog: Status abonamentu Nuvio
                      </div>
                      <h4 className="text-lg font-bold text-[#E6ECF5] leading-tight">
                        {previewModal.meta.name}
                      </h4>
                      <div className="space-y-1 text-xs text-slate-300 leading-relaxed">
                        {previewModal.meta.descriptionLines.map((line, idx) => (
                          <div key={idx}>{line}</div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
                <p className="text-[11px] text-slate-500">
                  To dokładny podgląd danych zwracanych przez Twój serwer dodatku (<span className="font-mono">nmp-status</span>) wraz z natywnymi grafikami PNG.
                </p>
              </div>
            ) : (
              <pre className="flex-1 overflow-auto rounded-lg bg-[#060A12] border border-[#1D2E4E] p-4 font-mono text-xs text-slate-300 leading-relaxed">
                {previewModal.json}
              </pre>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setPreviewModal(null)}
                className="min-h-[38px] px-4 py-1.5 rounded-lg border border-[#1D2E4E] text-xs font-medium text-slate-200 hover:bg-[#101A2E]"
              >
                Zamknij
              </button>
            </div>
          </div>
        </div>
      )}

      {revokeTarget && (
        <ConfirmDialog
          title={`Unieważnić link dodatku dla „${revokeTarget.login}”?`}
          description="Aplikacja Nuvio natychmiast straci możliwość pobierania statusu z tego adresu. Możesz w każdej chwili wygenerować nowy link."
          confirmLabel="Unieważnij link"
          destructive
          busy={revoking}
          onCancel={() => setRevokeTarget(null)}
          onConfirm={() => void handleConfirmRevoke()}
        />
      )}
    </div>
  );
}
