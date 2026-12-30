import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, Ban, Check, Copy, ExternalLink, FileJson, Plus, Power, Puzzle, RefreshCw, ShieldCheck, Trash2, Tv, X } from 'lucide-react';
import type { AddonLinkInfo, ProxiedAddon, ProxyAddonLink } from '../../types';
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
  const [savedPublicUrl, setSavedPublicUrl] = useState<string | null>(null);
  const [savingBaseUrl, setSavingBaseUrl] = useState(false);
  const [publicUrlCheck, setPublicUrlCheck] = useState<{
    configured: boolean;
    reachable: boolean;
    isCurrentVersion: boolean;
    httpStatus: number | null;
    message: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);

  const [generatedModal, setGeneratedModal] = useState<{
    login: string;
    accountId: string;
    allInOneManifestUrl?: string;
    manifestUrl: string;
    iptvManifestUrl?: string;
    iptvM3uUrl?: string;
    vodManifestUrl?: string;
    tmdbManifestUrl?: string;
    torboxManifestUrl?: string;
    debridlinkManifestUrl?: string;
    subtitlesManifestUrl?: string;
    traktManifestUrl?: string;
    proxyLinks: ProxyAddonLink[];
    isPrivatePreviewHost: boolean;
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const [proxies, setProxies] = useState<ProxiedAddon[]>([]);
  const [proxyName, setProxyName] = useState('');
  const [proxyUrl, setProxyUrl] = useState('');
  const [proxySubmitting, setProxySubmitting] = useState(false);
  const [proxyBusyId, setProxyBusyId] = useState<string | null>(null);
  const [proxyDeleteTarget, setProxyDeleteTarget] = useState<ProxiedAddon | null>(null);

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
      const [res, proxyRes] = await Promise.all([
        api.getAddonLinks(),
        api.getProxiedAddons(),
      ]);
      setLinks(res.links);
      setProxies(proxyRes.proxies);
      setEffectiveBaseUrl(res.effectiveBaseUrl);
      setIsPrivatePreviewHost(res.isPrivatePreviewHost);
      setSavedPublicUrl(res.savedPublicUrl ?? res.envPublicUrl ?? null);
      if ((res.savedPublicUrl || res.envPublicUrl) && !customBaseUrl) {
        setCustomBaseUrl(res.savedPublicUrl || res.envPublicUrl || '');
      }
      void api
        .checkAddonPublicUrl()
        .then((check) => setPublicUrlCheck(check))
        .catch(() => setPublicUrlCheck(null));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Nie udało się pobrać listy linków dodatku.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSavePublicUrl() {
    setSavingBaseUrl(true);
    try {
      const res = await api.saveAddonPublicUrl(customBaseUrl.trim());
      setSavedPublicUrl(res.savedPublicUrl);
      setEffectiveBaseUrl(res.effectiveBaseUrl);
      setIsPrivatePreviewHost(res.isPrivatePreviewHost);
      onToast(
        res.savedPublicUrl
          ? `Zapisano adres serwera: ${res.savedPublicUrl}`
          : 'Przywrócono domyślny adres serwera.',
      );
      void api
        .checkAddonPublicUrl()
        .then((check) => setPublicUrlCheck(check))
        .catch(() => setPublicUrlCheck(null));
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zapisać adresu serwera.', 'error');
    } finally {
      setSavingBaseUrl(false);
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
        allInOneManifestUrl:
          res.allInOneManifestUrl || res.manifestUrl.replace(/\/manifest\.json$/, '/all/manifest.json'),
        manifestUrl: res.manifestUrl,
        iptvManifestUrl: res.iptvManifestUrl,
        iptvM3uUrl: res.iptvM3uUrl,
        vodManifestUrl: res.vodManifestUrl,
        tmdbManifestUrl: res.tmdbManifestUrl,
        torboxManifestUrl: res.torboxManifestUrl,
        debridlinkManifestUrl: res.debridlinkManifestUrl,
        subtitlesManifestUrl: res.subtitlesManifestUrl,
        traktManifestUrl: res.traktManifestUrl,
        proxyLinks: res.proxyLinks || [],
        isPrivatePreviewHost: res.isPrivatePreviewHost,
      });
      setCopiedUrl(null);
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
      setCopiedUrl(url);
      onToast('Skopiowano adres manifest.json do schowka.');
      setTimeout(() => setCopiedUrl((prev) => (prev === url ? null : prev)), 2500);
    } catch {
      onToast('Nie udało się skopiować automatycznie. Zaznacz link ręcznie.', 'error');
    }
  }

  async function handleAddProxy(event: FormEvent) {
    event.preventDefault();
    setProxySubmitting(true);
    try {
      await api.createProxiedAddon({
        name: proxyName.trim(),
        upstreamManifestUrl: proxyUrl.trim(),
        isEnabled: true,
      });
      setProxyName('');
      setProxyUrl('');
      onToast('Dodano bramkę proxy dla dodatku.');
      void loadLinks();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się dodać bramki proxy.', 'error');
    } finally {
      setProxySubmitting(false);
    }
  }

  async function handleToggleProxy(proxy: ProxiedAddon) {
    setProxyBusyId(proxy.id);
    try {
      await api.updateProxiedAddon(proxy.id, { isEnabled: !proxy.isEnabled });
      onToast(proxy.isEnabled ? `Wyłączono bramkę „${proxy.name}”.` : `Włączono bramkę „${proxy.name}”.`);
      void loadLinks();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się zmienić stanu bramki.', 'error');
    } finally {
      setProxyBusyId(null);
    }
  }

  async function handleTestProxy(proxy: ProxiedAddon) {
    setProxyBusyId(proxy.id);
    try {
      const res = await api.testProxiedAddon(proxy.id);
      onToast(res.message, res.reachable ? 'info' : 'error');
      void loadLinks();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się przetestować bramki proxy.', 'error');
    } finally {
      setProxyBusyId(null);
    }
  }

  async function handleConfirmDeleteProxy() {
    if (!proxyDeleteTarget) return;
    setProxyBusyId(proxyDeleteTarget.id);
    try {
      await api.deleteProxiedAddon(proxyDeleteTarget.id);
      onToast(`Usunięto bramkę „${proxyDeleteTarget.name}”.`);
      setProxyDeleteTarget(null);
      void loadLinks();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : 'Nie udało się usunąć bramki.', 'error');
    } finally {
      setProxyBusyId(null);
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
              Publiczny adres serwera dla linków
              {savedPublicUrl && (
                <span className="ml-2 font-normal text-emerald-400">· Zapisany</span>
              )}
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
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={savingBaseUrl}
              onClick={() => void handleSavePublicUrl()}
              className="min-h-[38px] px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white whitespace-nowrap"
            >
              {savingBaseUrl ? 'Zapisywanie...' : 'Zapisz adres'}
            </button>
            {customBaseUrl && (
              <button
                type="button"
                disabled={savingBaseUrl}
                onClick={() => setCustomBaseUrl('')}
                className="min-h-[38px] px-3 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs text-slate-300 whitespace-nowrap"
              >
                Wyczyść
              </button>
            )}
          </div>
        </div>
      </section>

      {publicUrlCheck && publicUrlCheck.configured && !publicUrlCheck.isCurrentVersion && (
        <section
          role="alert"
          className="rounded-xl bg-red-950/40 border border-red-800/70 p-4 flex items-start gap-3"
        >
          <AlertTriangle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs leading-relaxed text-red-100/95">
            <p className="font-semibold text-red-300">
              Publiczny serwer wymaga aktualizacji wdrożenia
            </p>
            <p>{publicUrlCheck.message}</p>
          </div>
        </section>
      )}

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

      {/* Proxy gate for external addons */}
      <section className="rounded-xl bg-[#0B1323] border border-[#1D2E4E] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#1D2E4E] space-y-1">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#60A5FA]" />
            <h2 className="text-sm font-semibold text-[#E6ECF5]">
              Bramka (proxy) dla Twoich dodatków ({proxies.length})
            </h2>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Dodaj adres HTTPS zewnętrznego dodatku (<span className="font-mono text-slate-300">.../manifest.json</span>). Użytkownicy otrzymają link przez nasz serwer — po wygaśnięciu abonamentu dostęp do katalogu i strumieni jest natychmiast blokowany.
          </p>
        </div>

        <form onSubmit={handleAddProxy} className="p-5 border-b border-[#1D2E4E] grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-4">
            <label htmlFor="proxy-name" className="block text-xs font-medium text-slate-300 mb-1">
              Nazwa dodatku
            </label>
            <input
              id="proxy-name"
              type="text"
              required
              minLength={2}
              maxLength={80}
              value={proxyName}
              onChange={(e) => setProxyName(e.target.value)}
              placeholder="np. Filmy i Seriale HD"
              className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
            />
          </div>
          <div className="md:col-span-6">
            <label htmlFor="proxy-url" className="block text-xs font-medium text-slate-300 mb-1">
              Adres źródłowy manifest.json (HTTPS)
            </label>
            <input
              id="proxy-url"
              type="url"
              required
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="https://twoj-dodatek.pl/manifest.json"
              className="w-full min-h-[38px] px-3 rounded-lg bg-[#060A12] border border-[#1D2E4E] text-xs font-mono text-[#E6ECF5] placeholder:text-slate-600 focus:outline-none focus:border-[#2563EB]"
            />
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={proxySubmitting}
              className="w-full min-h-[38px] px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-xs font-semibold text-white flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {proxySubmitting ? 'Dodawanie...' : 'Dodaj'}
            </button>
          </div>
        </form>

        {proxies.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-500">
            Brak skonfigurowanych bramek proxy. Po dodaniu dodatku powyżej, przy generowaniu linku dla konta otrzymasz również gotowy adres proxy.
          </div>
        ) : (
          <div className="divide-y divide-[#1D2E4E]">
            {proxies.map((proxy) => (
              <div
                key={proxy.id}
                className="px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-[#E6ECF5]">{proxy.name}</span>
                    <span className={`text-[11px] font-medium ${proxy.isEnabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                      {proxy.isEnabled ? 'Aktywna' : 'Wyłączona'}
                    </span>
                    {proxy.lastStatus && (
                      <span className={`text-[11px] font-mono ${proxy.lastStatus === 'ok' ? 'text-[#60A5FA]' : 'text-red-400'}`}>
                        · {proxy.lastStatus === 'ok' ? 'Test OK' : 'Błąd połączenia'}
                      </span>
                    )}
                  </div>
                  <div className="text-xs font-mono text-slate-400 mt-1 break-all">
                    {proxy.upstreamManifestUrl}
                  </div>
                  {proxy.lastError && (
                    <div className="text-[11px] text-red-400 mt-1">{proxy.lastError}</div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={proxyBusyId === proxy.id}
                    onClick={() => void handleTestProxy(proxy)}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${proxyBusyId === proxy.id ? 'animate-spin' : ''}`} />
                    Testuj
                  </button>
                  <button
                    type="button"
                    disabled={proxyBusyId === proxy.id}
                    onClick={() => void handleToggleProxy(proxy)}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#1D2E4E] hover:bg-[#101A2E] text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                  >
                    <Power className="w-3.5 h-3.5" />
                    {proxy.isEnabled ? 'Wyłącz' : 'Włącz'}
                  </button>
                  <button
                    type="button"
                    disabled={proxyBusyId === proxy.id}
                    onClick={() => setProxyDeleteTarget(proxy)}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-red-900/60 hover:bg-red-950/40 text-xs font-medium text-red-400 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Usuń
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="px-5 py-3 bg-[#060A12] border-t border-[#1D2E4E] text-[11px] text-slate-400 leading-relaxed">
          Wskazówka: jeśli w zakładce <strong className="text-slate-300">Integracja Nuvio</strong> wyłączysz opcję „Automatycznie unieważniaj link dodatku”, wygasłe linki proxy nadal będą się zgłaszać w Nuvio z planszą <span className="font-mono text-slate-300">[WYGASŁO]</span> i odetną strumienie. Jeśli ją włączysz, wygasły link od razu zwróci błąd <span className="font-mono text-slate-300">HTTP 404</span>.
        </div>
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
            <div className="font-mono text-[#60A5FA] font-semibold mb-1">Trwały zapis</div>
            <div className="font-mono text-slate-200 break-all">
              {savedPublicUrl || 'Nie ustawiono adresu'}
            </div>
            <div className="text-slate-500 mt-1">Zapisany adres dla wszystkich linków</div>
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

            <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
              {generatedModal.allInOneManifestUrl && (
                <div className="rounded-xl bg-[#0D1A33] border border-[#2563EB]/70 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white">
                      1 link — wszystko w jednym (zalecane)
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    Wklej tylko ten jeden adres w Nuvio — zawiera jednocześnie status konta, IPTV (z ulubionymi), VOD, TMDB PL, TorBox PL, Debrid-Link PL, napisy PL i Trakt.
                  </p>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                    <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                      {generatedModal.allInOneManifestUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl(generatedModal.allInOneManifestUrl!)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-xs font-semibold text-white flex items-center justify-center gap-1.5 shrink-0"
                    >
                      {copiedUrl === generatedModal.allInOneManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedUrl === generatedModal.allInOneManifestUrl ? 'Skopiowano' : 'Kopiuj 1 link'}
                    </button>
                  </div>
                </div>
              )}

              <details className="rounded-lg border border-[#1D2E4E] bg-[#080F1D] p-3 space-y-3">
                <summary className="text-xs font-medium text-slate-300 cursor-pointer select-none hover:text-white">
                  Opcjonalnie: osobne linki dla poszczególnych modułów
                </summary>

                <div className="space-y-3 pt-2">
                  <div>
                    <div className="text-[11px] font-medium text-slate-400 mb-1.5">
                      Dodatek statusu abonamentu
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                      <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                        {generatedModal.manifestUrl}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyUrl(generatedModal.manifestUrl)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                      >
                        {copiedUrl === generatedModal.manifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedUrl === generatedModal.manifestUrl ? 'Skopiowano' : 'Kopiuj'}
                      </button>
                    </div>
                  </div>

                  {generatedModal.iptvManifestUrl && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-[#60A5FA] font-medium">Nuvio TV (manifest.json)</div>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                        <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                          {generatedModal.iptvManifestUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(generatedModal.iptvManifestUrl!)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                        >
                          {copiedUrl === generatedModal.iptvManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedUrl === generatedModal.iptvManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                        </button>
                      </div>
                    </div>
                  )}
                  {generatedModal.iptvM3uUrl && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-[#60A5FA] font-medium">Playlista M3U (VLC / TiviMate)</div>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                        <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                          {generatedModal.iptvM3uUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(generatedModal.iptvM3uUrl!)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                        >
                          {copiedUrl === generatedModal.iptvM3uUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedUrl === generatedModal.iptvM3uUrl ? 'Skopiowano' : 'Kopiuj'}
                        </button>
                      </div>
                    </div>
                  )}
                  {generatedModal.vodManifestUrl && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-[#60A5FA] font-medium">Filmy i Seriale VOD (manifest.json)</div>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                        <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                          {generatedModal.vodManifestUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(generatedModal.vodManifestUrl!)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                        >
                          {copiedUrl === generatedModal.vodManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedUrl === generatedModal.vodManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                        </button>
                      </div>
                    </div>
                  )}
                  {generatedModal.tmdbManifestUrl && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-[#60A5FA] font-medium">Katalog TMDB PL (manifest.json)</div>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                        <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                          {generatedModal.tmdbManifestUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(generatedModal.tmdbManifestUrl!)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                        >
                          {copiedUrl === generatedModal.tmdbManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedUrl === generatedModal.tmdbManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                        </button>
                      </div>
                    </div>
                  )}
                  {generatedModal.torboxManifestUrl && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-[#60A5FA] font-medium">TorBox PL — Chmura + wyszukiwanie (manifest.json)</div>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                        <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                          {generatedModal.torboxManifestUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(generatedModal.torboxManifestUrl!)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                        >
                          {copiedUrl === generatedModal.torboxManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedUrl === generatedModal.torboxManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                        </button>
                      </div>
                    </div>
                  )}
                  {generatedModal.debridlinkManifestUrl && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-[#60A5FA] font-medium">Debrid-Link PL — Chmura Seedbox (manifest.json)</div>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                        <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                          {generatedModal.debridlinkManifestUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(generatedModal.debridlinkManifestUrl!)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                        >
                          {copiedUrl === generatedModal.debridlinkManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedUrl === generatedModal.debridlinkManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                        </button>
                      </div>
                    </div>
                  )}
                  {generatedModal.subtitlesManifestUrl && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-[#60A5FA] font-medium">Napisy PL — OpenSubtitles (manifest.json)</div>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                        <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                          {generatedModal.subtitlesManifestUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(generatedModal.subtitlesManifestUrl!)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                        >
                          {copiedUrl === generatedModal.subtitlesManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedUrl === generatedModal.subtitlesManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                        </button>
                      </div>
                    </div>
                  )}
                  {generatedModal.traktManifestUrl && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-[#60A5FA] font-medium">Trakt — Watchlista i Historia (manifest.json)</div>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                        <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                          {generatedModal.traktManifestUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(generatedModal.traktManifestUrl!)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                        >
                          {copiedUrl === generatedModal.traktManifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedUrl === generatedModal.traktManifestUrl ? 'Skopiowano' : 'Kopiuj'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </details>

              {generatedModal.proxyLinks.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-[#1D2E4E]">
                  <div className="text-[11px] font-medium text-slate-300">
                    Linki przez bramkę proxy (odcinane po wygaśnięciu czasu)
                  </div>
                  {generatedModal.proxyLinks.map((pLink) => (
                    <div key={pLink.proxyId} className="space-y-1">
                      <div className="text-[11px] text-[#60A5FA] font-medium">{pLink.name}</div>
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 rounded-lg bg-[#060A12] border border-[#1D2E4E] p-3">
                        <code className="flex-1 min-w-0 font-mono text-xs text-[#93C5FD] break-all select-all">
                          {pLink.manifestUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl(pLink.manifestUrl)}
                          className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2563EB]/70 hover:bg-[#101E38] text-xs font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 shrink-0"
                        >
                          {copiedUrl === pLink.manifestUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                          {copiedUrl === pLink.manifestUrl ? 'Skopiowano' : 'Kopiuj'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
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
          description="Aplikacja Nuvio natychmiast straci możliwość pobierania statusu i treści z bramki proxy dla tego adresu. Możesz w każdej chwili wygenerować nowy link."
          confirmLabel="Unieważnij link"
          destructive
          busy={revoking}
          onCancel={() => setRevokeTarget(null)}
          onConfirm={() => void handleConfirmRevoke()}
        />
      )}

      {proxyDeleteTarget && (
        <ConfirmDialog
          title={`Usunąć bramkę proxy „${proxyDeleteTarget.name}”?`}
          description="Istniejące linki proxy wskazujące na ten dodatek przestaną działać. Zawsze możesz dodać go ponownie."
          confirmLabel="Usuń bramkę"
          destructive
          busy={proxyBusyId === proxyDeleteTarget.id}
          onCancel={() => setProxyDeleteTarget(null)}
          onConfirm={() => void handleConfirmDeleteProxy()}
        />
      )}
    </div>
  );
}
